import { db } from "@/firebase/firebase.config";
import { doc, getDoc, runTransaction, Timestamp, updateDoc } from "firebase/firestore";
import { recalculateFines } from "@/firebase/fines/update/recalculate";
import { recalculateFees } from "@/firebase/fees/update/recalculate";
import {
    buildClearanceId,
    invalidatePaymentAndClearanceCaches,
} from "@/firebase/clearance";
import { getActiveTerm } from "@/firebase/term";
import { Member } from "@/features/organization/members/types";
import { PaymentStatus } from "@/constants/status";
import {
    BlockingItemMutation,
    buildAtomicClearancePatch,
    resolveAuthoritativeTerm,
} from "@/firebase/payment/clearanceSyncUtils";

const applyClearanceItemsAtomically = async (
    userId: string,
    orgId: string | undefined | null,
    accessLevel: number,
    docTerm: { academicYear?: string | null; semester?: string | null } | null | undefined,
    fallbackTerm: { AY?: string | null; semester?: string | null } | null | undefined,
    itemMutations: Record<string, BlockingItemMutation>
): Promise<string | null> => {
    const activeTerm = resolveAuthoritativeTerm(docTerm, fallbackTerm ?? (await getActiveTerm()));
    if (!activeTerm || !userId) return null;

    const clearanceId = buildClearanceId(userId, orgId, accessLevel, activeTerm);
    const clearanceRef = doc(db, "clearanceStatus", clearanceId);

    await runTransaction(db, async (tx) => {
        const clearanceSnap = await tx.get(clearanceRef);
        if (!clearanceSnap.exists()) return;
        const patch = buildAtomicClearancePatch(
            clearanceSnap.data(),
            itemMutations,
            Timestamp.now()
        );
        if (patch) {
            tx.update(clearanceRef, patch);
        }
    });

    return clearanceId;
};

export const verifyPaymentHistory = async (
    paymentHistoryId: string,
    verifier: Member,
    type: string,
    refId: string,
    amount: number,
    note?: string | null,
    itemIds?: string[],
    term?: any,
    additionalHistoryIds?: string[]
) => {
    const historyIdsToVerify = Array.from(
        new Set([paymentHistoryId, ...(additionalHistoryIds ?? [])].filter(Boolean))
    );
    const now = Timestamp.now();
    const verifierId = verifier.id || (verifier as any).uid || "";
    const verifierName = `${verifier.firstName || ""} ${verifier.lastName || ""}`.trim();

    try {
        await Promise.all(
            historyIdsToVerify.map((histId) =>
                updateDoc(doc(db, type, refId, "paymentHistory", histId), {
                    verifiedBy: verifierId,
                    verifiedByName: verifierName,
                    verifiedAt: now,
                    notes: note ? note : "Payment Verified",
                    status: PaymentStatus.VERIFIED,
                    "metadata.updatedAt": now,
                })
            )
        );

        if (type === "fines") {
            await recalculateFines(refId, null, amount);

            const fineRef = doc(db, "fines", refId);
            const fineSnap = await getDoc(fineRef);
            if (fineSnap.exists()) {
                const fineData = fineSnap.data();
                const orgId = fineData.orgId || verifier.orgId;
                const itemMutations: Record<string, BlockingItemMutation> = {};
                for (const itemId of itemIds ?? []) {
                    if (!itemId) continue;
                    itemMutations[itemId] = {
                        balance: 0,
                        status: "paid",
                        pendingReview: false,
                    };
                }

                const clearanceId = await applyClearanceItemsAtomically(
                    fineData.userId,
                    orgId,
                    Number(verifier.accessLevel ?? 0),
                    fineData,
                    term,
                    itemMutations
                );

                invalidatePaymentAndClearanceCaches({
                    orgId,
                    userId: fineData.userId,
                    clearanceId,
                    fineIds: [refId],
                });
            }
        }

        if (type === "fees") {
            const result = await recalculateFees(refId, amount);
            if ((result.success || result.alreadyPaid) && result.userId) {
                const orgId = result.orgId || verifier.orgId;
                const settledBalance = Number(result.balance ?? 0);
                const clearanceId = await applyClearanceItemsAtomically(
                    result.userId,
                    orgId,
                    Number(verifier.accessLevel ?? 0),
                    {
                        academicYear: result.academicYear,
                        semester: result.semester,
                    },
                    term,
                    {
                        [refId]: {
                            balance: settledBalance,
                            status: result.status === "paid" || settledBalance <= 0 ? "paid" : "unpaid",
                            pendingReview: false,
                        },
                    }
                );

                invalidatePaymentAndClearanceCaches({
                    orgId,
                    userId: result.userId,
                    clearanceId,
                    feeIds: [refId],
                });
            }
        }
    } catch (error) {
        console.error("Error verifying payment history:", error);
        throw new Error("Failed to verify payment history. Please try again.");
    }
};

export const rejectPaymentHistory = async (
    paymentHistoryId: string,
    verifier: Member,
    type: string,
    refId: string,
    itemRefId?: string[],
    reason?: string,
    term?: any,
    additionalHistoryIds?: string[]
) => {
    const historyIdsToReject = Array.from(
        new Set([paymentHistoryId, ...(additionalHistoryIds ?? [])].filter(Boolean))
    );
    const now = Timestamp.now();
    const verifierId = verifier.id || (verifier as any).uid || "";
    const verifierName = `${verifier.firstName || ""} ${verifier.lastName || ""}`.trim();

    try {
        await Promise.all(
            historyIdsToReject.map((histId) =>
                updateDoc(doc(db, type, refId, "paymentHistory", histId), {
                    verifiedBy: verifierId,
                    verifiedByName: verifierName,
                    verifiedAt: now,
                    rejectionReason: reason
                        ? reason
                        : "Payment Rejected, please contact the organization for more details.",
                    status: PaymentStatus.REJECTED,
                    "metadata.updatedAt": now,
                })
            )
        );

        if (type === "fines") {
            const fineRef = doc(db, "fines", refId);
            const fineSnap = await getDoc(fineRef);
            if (fineSnap.exists()) {
                const fineData = fineSnap.data();
                if (fineData.balance > 0 && fineData.paidAmount > 0) {
                    await updateDoc(fineRef, { status: "partial" });
                } else if (fineData.balance > 0) {
                    await updateDoc(fineRef, { status: "unpaid" });
                }

                const orgId = fineData.orgId || verifier.orgId;
                const itemMutations: Record<string, BlockingItemMutation> = {};
                for (const itemId of itemRefId ?? []) {
                    if (!itemId) continue;
                    itemMutations[itemId] = { pendingReview: false };
                }

                const clearanceId = await applyClearanceItemsAtomically(
                    fineData.userId,
                    orgId,
                    Number(verifier.accessLevel ?? 0),
                    fineData,
                    term,
                    itemMutations
                );

                invalidatePaymentAndClearanceCaches({
                    orgId,
                    userId: fineData.userId,
                    clearanceId,
                    fineIds: [refId],
                });
            }
        }

        if (type === "fees") {
            const feeRef = doc(db, "fees", refId);
            const feeSnap = await getDoc(feeRef);
            if (feeSnap.exists()) {
                const feeData = feeSnap.data();
                if (feeData.balance > 0 && feeData.paidAmount > 0) {
                    await updateDoc(feeRef, { status: "partial" });
                } else if (feeData.balance > 0) {
                    await updateDoc(feeRef, { status: "unpaid" });
                }

                const orgId = feeData.orgId || verifier.orgId;
                const clearanceId = await applyClearanceItemsAtomically(
                    feeData.userId,
                    orgId,
                    Number(verifier.accessLevel ?? 0),
                    feeData,
                    term,
                    {
                        [refId]: { pendingReview: false },
                    }
                );

                invalidatePaymentAndClearanceCaches({
                    orgId,
                    userId: feeData.userId,
                    clearanceId,
                    feeIds: [refId],
                });
            }
        }
    } catch (error) {
        console.error("Error rejecting payment history:", error);
        throw new Error("Failed to reject payment history. Please try again.");
    }
};
