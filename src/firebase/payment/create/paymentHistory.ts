import { db } from "@/firebase/firebase.config";
import { addDoc, collection, doc, getCountFromServer, runTransaction, Timestamp, updateDoc } from "firebase/firestore";
import { getCurrentUserData } from "@/firebase/users";
import { Member } from "@/features/organization/members/types";
import { recalculateFines } from "@/firebase/fines/update/recalculate";
import { markFineItemsAsPaid } from "@/firebase/fines/update/fineItemsStatus";
import { PaymentMethod } from "@/features/organization/fees/types";
import { StudentFines } from "@/features/organization/fines/types";
import { PaymentFormData } from "@/lib/validators";
import { FineStatus, PaymentStatus } from "@/constants/status";
import { PaymentType, Term } from "@/constants/types";
import {
    buildClearanceId,
    invalidatePaymentAndClearanceCaches,
} from "@/firebase/clearance";
import { recalculateFees } from "@/firebase/fees/update/recalculate";
import { getFineItemsByFineId } from "@/firebase/fines/read/fines";
import { BlockingItem } from "@/features/organization/clearance/types";
import { getActiveTerm } from "@/firebase/term";
import { getOrgById } from "@/firebase/organization";
import { generateReceiptId } from "@/features/organization/payments/utils";
import { updateFineStats } from "@/firebase/stats/update/updateStats";
import { isActiveFineItem } from "@/features/organization/fines/utils/fineComputations";
import {
    assertOnline,
    computeSettledBalance,
    isAlreadySettledError,
    isOfflinePaymentError,
    PaymentAlreadySettledError,
} from "@/firebase/payment/balanceGuard";
import {
    BlockingItemMutation,
    buildAtomicClearancePatch,
    resolveAuthoritativeTerm,
} from "@/firebase/payment/clearanceSyncUtils";

export interface OfflineFinesPaymentResult {
    proofId: string;
    receiptCode: string;
    userName: string;
    studentId: string;
    amount: number;
    submittedAt: Timestamp;
    verifiedByName: string;
    paymentMethod: PaymentMethod;
    items: Array<{
        refId: string;
        title: string;
        amount: number;
        paymentType: string;
        parentFineId: string;
        academicYear: string;
        semester: string;
    }>;
}

export const addOfflineFinesPayment = async (
    fines: StudentFines,
    type: string,
    method: PaymentMethod,
    payRef?: string,
    senderNumber?: string,
    term?: Term
): Promise<OfflineFinesPaymentResult> => {
    assertOnline();
    const currentUser = await getCurrentUserData() as unknown as Member;
    const fallbackTerm = term || await getActiveTerm();
    const activeTerm = resolveAuthoritativeTerm(fines, fallbackTerm);
    if (!activeTerm) {
        throw new Error("Active term not found.");
    }

    try {
        const resolvedOrgId = fines.orgId || currentUser.orgId!;
        const org = await getOrgById(resolvedOrgId);
        const receiptCode = generateReceiptId(org?.shortName || "USSC");
        const verifierId = currentUser.id || (currentUser as any).uid || "";
        const verifierName = `${currentUser.firstName || ""} ${currentUser.lastName || ""}`.trim();
        const fineItems = await getFineItemsByFineId(fines.id!);

        const fineRef = doc(db, "fines", fines.id!);
        const proofRef = doc(collection(db, "proofOfPayments"));
        const historyRef = doc(collection(db, type, fines.id!, "paymentHistory"));
        const clearanceId = buildClearanceId(fines.userId, resolvedOrgId, currentUser.accessLevel as number, activeTerm);
        const clearanceRef = doc(db, "clearanceStatus", clearanceId);

        const committed = await runTransaction(db, async (transaction) => {
            // 1. Reads before writes
            const fineSnap = await transaction.get(fineRef);
            if (!fineSnap.exists()) {
                throw new Error("Fine record not found.");
            }
            const fineData = fineSnap.data();

            const clearanceSnap = type === PaymentType.FINES
                ? await transaction.get(clearanceRef)
                : null;

            const itemSnaps = await Promise.all(
                fineItems.map(async (item) => {
                    const itemRef = doc(db, "fines", fines.id!, "fineItems", item.id);
                    const snap = await transaction.get(itemRef);
                    return { item, itemRef, snap };
                })
            );

            // 2. Validate fresh server state to prevent duplicate/negative-balance writes
            const unpaidItems = itemSnaps.filter(
                ({ snap }) => snap.exists() && isActiveFineItem(snap.data()) && !snap.data().isPaid && !snap.data().isWaived
            );

            const accumulatedAmount = Number(fineData.accumulatedAmount) || 0;
            const waivedAmount = Number(fineData.waivedAmount) || 0;
            const currentPaid = Number(fineData.paidAmount) || 0;
            const collectibleTotal = Math.max(0, accumulatedAmount - waivedAmount);
            const authoritativeDue = Math.max(0, collectibleTotal - currentPaid);
            const settlement = computeSettledBalance(collectibleTotal, currentPaid, authoritativeDue);

            if (
                fineData.status === FineStatus.PAID ||
                settlement.alreadySettled ||
                (fineItems.length > 0 && unpaidItems.length === 0)
            ) {
                throw new PaymentAlreadySettledError();
            }

            const now = Timestamp.now();
            const receiptItems = unpaidItems.map(({ item, snap }) => ({
                refId: item.id,
                title: snap.data()?.eventName || item.eventName,
                amount: Number(snap.data()?.amount ?? item.amount) || 0,
                paymentType: type,
                parentFineId: fines.id!,
                academicYear: activeTerm.AY,
                semester: activeTerm.semester,
            }));

            // 3. Atomic writes
            transaction.set(proofRef, {
                userName: fineData.userName || fines.userName,
                studentId: fineData.studentId || fines.studentId,
                amount: settlement.appliedAmount,
                paymentMethod: method,
                referenceNumber: payRef || "",
                senderNumber: senderNumber || "",
                imageUrl: "",
                rejectionReason: "",
                notes: "",
                orgId: fineData.orgId || fines.orgId || currentUser.orgId!,
                userId: fineData.userId || fines.userId,
                referenceId: fines.id!,
                paymentHistoryId: historyRef.id,
                paymentType: type,
                status: PaymentStatus.VERIFIED,
                submittedAt: now,
                academicYear: activeTerm.AY,
                semester: activeTerm.semester,
                metadata: { items: receiptItems },
                itemKeys: receiptItems.map((i) => i.refId),
                verifiedBy: verifierId,
                verifiedByName: verifierName,
                verifiedAt: now,
                receiptCode,
                isArchived: false,
                updatedAt: now,
            });

            transaction.set(historyRef, {
                paymentNumber: Date.now(),
                amount: settlement.appliedAmount,
                paymentMethod: method,
                paymentProofId: proofRef.id,
                gcashReference: payRef || null,
                status: PaymentStatus.VERIFIED,
                paidAt: now,
                verifiedBy: verifierId || verifierName,
                verifiedByName: verifierName,
                verifiedAt: now,
                rejectionReason: null,
                notes: `Offline payment of ${settlement.appliedAmount} recorded for ${type}`,
                metadata: {},
                createdAt: now,
            });

            if (type === PaymentType.FINES) {
                const newStatus = settlement.newBalance <= 0 ? FineStatus.PAID : FineStatus.PARTIAL;
                transaction.update(fineRef, {
                    paidAmount: settlement.newPaidAmount,
                    balance: settlement.newBalance,
                    status: newStatus,
                    "metadata.updatedAt": now,
                });

                for (const { itemRef } of unpaidItems) {
                    transaction.update(itemRef, {
                        isPaid: true,
                        isPending: false,
                    });
                }

                if (clearanceSnap?.exists() && unpaidItems.length > 0) {
                    const itemMutations: Record<string, BlockingItemMutation> = {};
                    for (const { item } of unpaidItems) {
                        itemMutations[item.id] = {
                            balance: 0,
                            status: "paid",
                            pendingReview: false,
                        };
                    }
                    const atomicPatch = buildAtomicClearancePatch(
                        clearanceSnap.data(),
                        itemMutations,
                        now
                    );
                    if (atomicPatch) {
                        transaction.update(clearanceRef, atomicPatch);
                    }
                }
            }

            return {
                proofId: proofRef.id,
                receiptCode,
                userName: fineData.userName || fines.userName,
                studentId: fineData.studentId || fines.studentId,
                amount: settlement.appliedAmount,
                submittedAt: now,
                verifiedByName: verifierName,
                paymentMethod: method,
                items: receiptItems,
            };
        });

        // Invalidate every affected cache slice across Fines, Payments, and Clearance
        if (type === PaymentType.FINES && committed.amount > 0) {
            invalidatePaymentAndClearanceCaches({
                orgId: resolvedOrgId,
                userId: fines.userId,
                clearanceId,
                fineIds: [fines.id!],
            });
            try {
                await updateFineStats(`${activeTerm.AY}-${activeTerm.semester}-${resolvedOrgId}`, 0, committed.amount);
            } catch (postError) {
                console.error("Payment committed, but post-commit stats sync failed:", postError);
            }
        }

        return committed;
    } catch (error) {
        if (isAlreadySettledError(error) || isOfflinePaymentError(error)) {
            throw error;
        }
        console.error("Error adding offline payment history:", error);
        throw new Error("Failed to add offline payment history. Please try again.");
    }
};

export const createFinesPaymentHistory = async (
    proof: PaymentFormData,
    referenceId: string,
    proofId: string, 
    userId: string,
    paid?: BlockingItem,
    term?: Term) => {
    try {
        const current = await getCurrentUserData() as unknown as Member;
        const subColRef = collection(db, paid?.type? paid.type : proof.type! , referenceId , "paymentHistory");
        const querySnapshot = await getCountFromServer(subColRef);

        let sequenceNumber = 0;
        querySnapshot.data().count ? sequenceNumber = querySnapshot.data().count + 1 : sequenceNumber = 1;
         const paymentHist = await addDoc(subColRef, {
            paymentNumber: sequenceNumber,
            amount: proof.amount,
            paymentMethod: proof.paymentMethod,
            paymentProofId: proofId,
            paymentType: proof.type!,
            gcashReference: proof.referenceNumber || null,
            status:PaymentStatus.VERIFIED,
            paidAt: Timestamp.now(), 
            verifiedBy: current.id!,
            verifiedByName: current.firstName + " " + current.lastName,
            verifiedAt: Timestamp.now(),
            rejectionReason: null,
            notes: proof.notes || `Offline payment of ${proof.amount} recorded for ${paid?.type? paid.type : proof.type!}`,
            metadata: {},
            createdAt: Timestamp.now(),
         });
        
        let reference = referenceId;
        
        if ((paid?.type? paid.type : proof.type!) === "fines") {
            try {
                await recalculateFines(referenceId, null, paid?.balance);
                await markFineItemsAsPaid(referenceId, paid?.referenceId);
                reference = paid?.referenceId!;
            } catch (error) {
                console.error("Error updating fines after payment:", error);
                throw new Error("Payment recorded, but failed to update fines. Please check the fines record.");
            }
        }
        if ((paid?.type? paid.type : proof.type!) === "fees")
        {
            try {
                await recalculateFees(referenceId, paid?.balance);
            } catch (error) {
                console.error("Error updating fees after payment:", error);
                throw new Error("Payment recorded, but failed to update fees. Please check the fees record.");
            }
        }
        try {
            const id = buildClearanceId(userId, current.orgId, current.accessLevel as number, term!);
            const clearanceRef = doc(db, 'clearanceStatus', id);
            await updateDoc(clearanceRef, {
                [`blockingItems.${reference}.balance`]: 0,
                [`blockingItems.${reference}.status`]: "paid",
                [`blockingItems.${reference}.pendingReview`]: false,
            });

        }catch(error){
            console.error("Error updating clearance status after payment:", error);
            throw new Error("Payment recorded, but failed to update clearance status. Please check the clearance record.");
        }

        const orgId = current.orgId || '';
        // cacheService.invalidate(CACHE_KEYS.feesForOrg(orgId));
        // cacheService.invalidate(CACHE_KEYS.feesUnpaid(orgId));
        // cacheService.invalidate(CACHE_KEYS.clearanceAll(orgId));


        return paymentHist.id;
    }catch(error){
        console.error("Error creating fines payment history:", error);
        throw new Error("Failed to create fines payment history. Please try again.");
    }
}






export const createOnlinePaymentHistory = async (
    proof: PaymentFormData,
    referenceId: string,
    proofId: string,
    userId: string,
    paid?: {refId:string, title:string, amount:number, paymentType: string, parentFineId:string}) => {
    try {
        const subColRef = collection(db, paid?.paymentType? paid.paymentType : proof.type! , referenceId , "paymentHistory");
        const querySnapshot = await getCountFromServer(subColRef);

        let sequenceNumber = 0;
        querySnapshot.data().count ? sequenceNumber = querySnapshot.data().count + 1 : sequenceNumber = 1;
         const paymentHist = await addDoc(subColRef, {
            paymentNumber: sequenceNumber,
            amount: proof.amount,
            paymentMethod: proof.paymentMethod,
            paymentProofId: proofId,
            paymentType: proof.type!,
            gcashReference: proof.referenceNumber || null,
            status:PaymentStatus.PENDING,
            paidAt: Timestamp.now(), 
            verifiedBy: "",
            verifiedByName: "",
            verifiedAt: Timestamp.now(),
            rejectionReason: null,
            notes: proof.notes || `Offline payment of ${proof.amount} recorded for ${paid?.paymentType? paid.paymentType : proof.type!}`,
            metadata: {},
            createdAt: Timestamp.now(),
         });
            if ((paid?.paymentType ? paid.paymentType : proof.type!) === "fines") { 
                try {
                     await updateDoc(doc(db, "fines", referenceId), {status: "pending"})
                }catch(error){
                    console.error("Error updating fines after payment:", error);
                    throw new Error("Payment recorded, but failed to update fines. Please check the fines record.");
                }
            }
        
        const user = await getCurrentUserData();
        const orgId = user?.uid || '';
        // cacheService.invalidate(CACHE_KEYS.feesForOrg(orgId));
        // cacheService.invalidate(CACHE_KEYS.feesUnpaid(orgId));
        // cacheService.invalidate(CACHE_KEYS.clearanceAll(orgId));


        return paymentHist.id;
    }catch(error){
        console.error("Error creating fines payment history:", error);
        throw new Error("Failed to create fines payment history. Please try again.");
    }
}
