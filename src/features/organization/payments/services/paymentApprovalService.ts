/**
 * paymentApprovalService.ts
 *
 * Pure async service functions for approving and rejecting proof-of-payment
 * submissions. Zero React dependencies — safe to call from any Firebase
 * service module, server action, or React hook.
 *
 * The corresponding React hook (usePaymentApproval) should delegate to these
 * functions rather than own the business logic itself.
 */

import { rejectPaymentProof, verifyPaymentProof } from "@/firebase/payment/update/proofOfPayment";
import { FineItem, ProofOfPayment, StudentFines } from "../../fines/types";
import { generateReceiptId } from "../utils";
import { getPaymentHistoriesByProofId } from "@/firebase/payment/read/paymentHistory";
import { getCurrentUserData, resolvePaymentOwner } from "@/firebase/users";
import { Member } from "../../members/types";
import { rejectPaymentHistory, verifyPaymentHistory } from "@/firebase/payment/update/paymentHistory";
import { markFineItemAsWaived, markFineItemsAsNotPending, markFineItemsAsPaid } from "@/firebase/fines/update/fineItemsStatus";
import { ReceiptData } from "@/components/organization/receipt/PaymentReceiptDialog";
import { Timestamp } from "firebase/firestore";
import { invalidatePaymentAndClearanceCaches } from "@/firebase/clearance";
import { recalculateFines } from "@/firebase/fines/update/recalculate";
import { recalculateFees } from "@/firebase/fees/update/recalculate";
import { updateFeeStats, updateFineStats } from "@/firebase/stats/update/updateStats";
import { getActiveTerm } from "@/firebase/term";
import { getOrgById } from "@/firebase/organization";
import { Term } from "@/constants/types";
import { assertOnline } from "@/firebase/payment/balanceGuard";
import { resolveAuthoritativeTerm } from "@/firebase/payment/clearanceSyncUtils";

interface FineApprovalGroup {
    parentFineId: string;
    fineItemIds: string[];
    historyIds: Set<string>;
    totalAmount: number;
    term: { AY: string; semester: string } | null;
}

const resolveFeeHistoryIds = async (
    feeId: string,
    proofId?: string,
    itemHistoryId?: string
): Promise<string[]> => {
    const historyIds = new Set<string>();
    if (itemHistoryId) historyIds.add(itemHistoryId);
    if (proofId) {
        const matchingHistories = await getPaymentHistoriesByProofId(feeId, "fees", proofId);
        for (const hist of matchingHistories) {
            if (hist.id) historyIds.add(hist.id);
        }
    }
    return Array.from(historyIds);
};

const groupFineItemsByParent = (
    items: NonNullable<ProofOfPayment["metadata"]["items"]>,
    fallbackTerm: { AY: string; semester: string } | null
): FineApprovalGroup[] => {
    const groups = new Map<string, FineApprovalGroup>();
    for (const item of items) {
        if (item.paymentType !== "fines" || !item.parentFineId) continue;
        const existing = groups.get(item.parentFineId) ?? {
            parentFineId: item.parentFineId,
            fineItemIds: [],
            historyIds: new Set<string>(),
            totalAmount: 0,
            term: resolveAuthoritativeTerm(item, fallbackTerm),
        };
        if (item.refId) existing.fineItemIds.push(item.refId);
        if (item.historyId) existing.historyIds.add(item.historyId);
        existing.totalAmount += Number(item.amount) || 0;
        groups.set(item.parentFineId, existing);
    }
    return Array.from(groups.values());
};

/**
 * Approves a pending proof-of-payment submission.
 */
export const approvePaymentService = async (
    payment: ProofOfPayment,
    term?: Term | null,
    orgId?: string | null,
): Promise<{ success: boolean; receipt: ReceiptData } | undefined> => {
    assertOnline();
    const fallbackActiveTerm = await getActiveTerm();
    const resolvedTerm = resolveAuthoritativeTerm(payment, term || fallbackActiveTerm);
    const verifier = await getCurrentUserData() as unknown as Member;

    const paymentOwner = await resolvePaymentOwner(payment.studentId, payment.userId);
    if (!paymentOwner) {
        throw new Error("Payment owner not found, cannot verify payment.");
    }

    const resolvedOrgId = orgId || payment.orgId || verifier.orgId;
    const org = await getOrgById(resolvedOrgId!);
    if (!org) {
        throw new Error("Organisation not found.");
    }

    const receipt = generateReceiptId(org.shortName);
    await verifyPaymentProof(payment, verifier, receipt);

    if (!payment.metadata.items?.length) {
        invalidatePaymentAndClearanceCaches({
            orgId: resolvedOrgId,
            userId: paymentOwner.id,
        });
        return undefined;
    }

    const items = payment.metadata.items;
    const processedFeeIds: string[] = [];
    const processedFineIds: string[] = [];

    for (const item of items) {
        if (item.paymentType === "fees") {
            const itemTerm = resolveAuthoritativeTerm(item, resolvedTerm);
            const feeHistories = await resolveFeeHistoryIds(item.refId, payment.id, item.historyId);
            await verifyPaymentHistory(
                feeHistories[0] ?? "",
                verifier,
                "fees",
                item.refId,
                item.amount,
                null,
                undefined,
                itemTerm,
                feeHistories.slice(1)
            );
            if (itemTerm) {
                await updateFeeStats(`${itemTerm.AY}-${itemTerm.semester}-${resolvedOrgId}`, 0, item.amount);
            }
            processedFeeIds.push(item.refId);
        }
        if (item.paymentType === "fines" && item.parentFineId && item.refId) {
            await markFineItemsAsPaid(item.parentFineId, item.refId);
        }
    }

    const fineGroups = groupFineItemsByParent(items, resolvedTerm);
    for (const group of fineGroups) {
        const matchingHistories = await getPaymentHistoriesByProofId(
            group.parentFineId,
            "fines",
            payment.id!
        );
        for (const hist of matchingHistories) {
            if (hist.id) group.historyIds.add(hist.id);
        }
        const allHistoryIds = Array.from(group.historyIds);
        await verifyPaymentHistory(
            allHistoryIds[0] ?? "",
            verifier,
            "fines",
            group.parentFineId,
            group.totalAmount,
            null,
            group.fineItemIds,
            group.term || resolvedTerm,
            allHistoryIds.slice(1)
        );
        const statTerm = group.term || resolvedTerm;
        if (statTerm && group.totalAmount > 0) {
            await updateFineStats(`${statTerm.AY}-${statTerm.semester}-${resolvedOrgId}`, 0, group.totalAmount);
        }
        processedFineIds.push(group.parentFineId);
    }

    invalidatePaymentAndClearanceCaches({
        orgId: resolvedOrgId,
        userId: paymentOwner.id,
        feeIds: processedFeeIds,
        fineIds: processedFineIds,
    });

    const newReceiptData: ReceiptData = {
        receiptId: receipt,
        studentName: payment.userName,
        studentId: payment.studentId,
        items: items.map(d => ({ name: d.title, type: d.paymentType as "fees" | "fines", amount: d.amount })),
        total: payment.amount,
        date: Timestamp.now().toDate().toLocaleString(),
        verifiedByName: `${verifier.firstName} ${verifier.lastName}`,
        paymentMethod: payment.paymentMethod,
        AY: resolvedTerm?.AY ?? "",
        semester: resolvedTerm?.semester ?? "",
        proofImageUrl: payment.imageUrl || undefined,
        referenceNo: payment.referenceNumber || undefined,
    };

    return { success: true, receipt: newReceiptData };
};

/**
 * Rejects a pending proof-of-payment submission.
 */
export const rejectPaymentService = async (
    payment: ProofOfPayment,
    reason: string,
    term?: Term | null,
): Promise<{ success: boolean; message: string } | undefined> => {
    const fallbackActiveTerm = await getActiveTerm();
    const resolvedTerm = resolveAuthoritativeTerm(payment, term || fallbackActiveTerm);
    const verifier = await getCurrentUserData() as unknown as Member;

    const paymentOwner = await resolvePaymentOwner(payment.studentId, payment.userId);
    if (!paymentOwner) {
        throw new Error("Payment owner not found, cannot reject payment.");
    }

    const resolvedOrgId = payment.orgId || verifier.orgId;
    await rejectPaymentProof(payment, verifier, reason);

    if (!payment.metadata.items?.length) {
        invalidatePaymentAndClearanceCaches({
            orgId: resolvedOrgId,
            userId: paymentOwner.id,
        });
        return undefined;
    }

    const items = payment.metadata.items;
    const processedFeeIds: string[] = [];
    const processedFineIds: string[] = [];

    for (const item of items) {
        if (item.paymentType === "fees") {
            const itemTerm = resolveAuthoritativeTerm(item, resolvedTerm);
            const feeHistories = await resolveFeeHistoryIds(item.refId, payment.id, item.historyId);
            await rejectPaymentHistory(
                feeHistories[0] ?? "",
                verifier,
                "fees",
                item.refId,
                [],
                reason,
                itemTerm,
                feeHistories.slice(1)
            );
            await recalculateFees(item.refId, 0);
            processedFeeIds.push(item.refId);
        }
    }

    const fineGroups = groupFineItemsByParent(items, resolvedTerm);
    for (const group of fineGroups) {
        const matchingHistories = await getPaymentHistoriesByProofId(
            group.parentFineId,
            "fines",
            payment.id!
        );
        for (const hist of matchingHistories) {
            if (hist.id) group.historyIds.add(hist.id);
        }
        const allHistoryIds = Array.from(group.historyIds);
        await rejectPaymentHistory(
            allHistoryIds[0] ?? "",
            verifier,
            "fines",
            group.parentFineId,
            group.fineItemIds,
            reason,
            group.term || resolvedTerm,
            allHistoryIds.slice(1)
        );
        await markFineItemsAsNotPending(group.parentFineId, group.fineItemIds);
        await recalculateFines(group.parentFineId, 0);
        processedFineIds.push(group.parentFineId);
    }

    invalidatePaymentAndClearanceCaches({
        orgId: resolvedOrgId,
        userId: paymentOwner.id,
        feeIds: processedFeeIds,
        fineIds: processedFineIds,
    });

    return { success: true, message: "Payment was rejected" };
};

/**
 * Waives a single fine item on behalf of a student.
 */
export const waiveFinePaymentService = async (
    fines: StudentFines,
    item: FineItem,
    term?: Term | null,
): Promise<void> => {
    const fallbackActiveTerm = await getActiveTerm();
    const resolvedTerm = resolveAuthoritativeTerm(fines, term || fallbackActiveTerm);

    const paymentOwner = await resolvePaymentOwner(fines.studentId, fines.userId);
    if (!paymentOwner) {
        throw new Error("Payment owner not found, cannot waive fine.");
    }

    await markFineItemAsWaived(fines.id!, item, undefined, resolvedTerm);
    if (resolvedTerm) {
        await updateFineStats(`${resolvedTerm.AY}-${resolvedTerm.semester}-${fines.orgId}`, 0, 0, item.amount);
    }
};
