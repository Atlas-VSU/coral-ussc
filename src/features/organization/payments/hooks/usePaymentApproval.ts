import { rejectPaymentProof, verifyPaymentProof } from "@/firebase/payment/update/proofOfPayment"
import { FineItem, ProofOfPayment, StudentFines } from "../../fines/types"
import { generateReceiptId } from "../utils"
import { getPendingPaymentHistory } from "@/firebase/payment/read/paymentHistory"
import { getCurrentUserData, resolvePaymentOwner } from "@/firebase/users"
import { Member } from "../../members/types"
import { rejectPaymentHistory, verifyPaymentHistory } from "@/firebase/payment/update/paymentHistory"
import { markFineItemAsWaived, markFineItemsAsNotPending, markFineItemsAsPaid } from "@/firebase/fines/update/fineItemsStatus"
import { toast } from "sonner"
import { ReceiptData } from "@/components/organization/receipt/PaymentReceiptDialog"
import { Timestamp } from "firebase/firestore"
import { recalculateClearanceStatus } from "@/firebase"
import { recalculateFines } from "@/firebase/fines/update/recalculate"
import { recalculateFees } from "@/firebase/fees/update/recalculate"
import { cacheService, CACHE_KEYS } from "@/services/cacheService"
import { updateFeeStats, updateFineStats } from "@/firebase/stats/update/updateStats"
import { getActiveTerm } from "@/firebase/term"
import { useTermPeriod } from "../../term/hooks/useTermPeriod"
import { getOrgById } from "@/firebase/organization"
import { useAuth } from "@/hooks/useAuth"
import { assertOnline, isAlreadySettledError, isOfflinePaymentError } from "@/firebase/payment/balanceGuard"
import { HELPDESK_TOAST_ACTION } from "@/constants/links"


export const usePaymentApproval = () => {
    const { selected } = useTermPeriod();
    const user = useAuth();
    const _approvePayment = async (payment: ProofOfPayment) => {
        try {
            assertOnline();
            const proofTerm =
                payment.academicYear && payment.semester
                    ? { AY: payment.academicYear, semester: payment.semester }
                    : null;
            const term = proofTerm || selected || await getActiveTerm();
            const verifier = await getCurrentUserData() as unknown as Member;
            const paymentOwner = await resolvePaymentOwner(payment.studentId, payment.userId);
            if (paymentOwner === null) {
                toast.error("Payment owner not found, cannot verify payment.")
                return;
            };
            const org = await getOrgById(user?.user?.orgId!)
            if (!org) {
                throw new Error("Organization not found");
            }
            const receipt = generateReceiptId(org.shortName);
            // Transactionally claim this proof as VERIFIED first so duplicate approvals abort immediately
            await verifyPaymentProof(payment, verifier, receipt);
            if (payment.metadata.items?.length) {

                const items = payment.metadata.items;
                let parentFine = "";
                let fineItemIds: string[] = [];
                let totalFine = 0;

                for (const item of items) {
                    if (item.paymentType === "fees") {
                        await verifyPaymentHistory(item.historyId!, verifier, "fees", item.refId, item.amount, null, undefined, term);
                        await updateFeeStats(`${term!.AY}-${term!.semester}-${verifier.orgId}`, 0, item.amount);
                    }
                    if (item.paymentType === "fines") {
                        parentFine = item.parentFineId;
                        fineItemIds.push(item.refId);
                        totalFine += item.amount;
                        await markFineItemsAsPaid(item.parentFineId, item.refId);
                    }
                }
                if (parentFine !== "") {
                    const paymentHistory = await getPendingPaymentHistory(parentFine, "fines", payment.id!);
                    await verifyPaymentHistory(paymentHistory!.id, verifier, "fines", parentFine, totalFine, null, fineItemIds, term);
                    await updateFineStats(`${term!.AY}-${term!.semester}-${verifier.orgId}`, 0, totalFine);
                }
                await recalculateClearanceStatus(paymentOwner.id!, term);
                
                // Invalidate proof-of-payment caches for the owner
                cacheService.invalidate(CACHE_KEYS.proofOfPaymentByUser(paymentOwner.id!, payment.orgId));
                cacheService.invalidateByPrefix(`payments:proof:verified:user:${paymentOwner.id!}`);

                const newReceiptData: ReceiptData = {

                    receiptId: receipt,
                    studentName: payment.userName,
                    studentId: payment.studentId,
                    items: items.map(d => ({ name: d.title, type: d.paymentType as "fees" | "fines", amount: d.amount })),
                    total: payment.amount,
                    date: Timestamp.now().toDate().toLocaleString(),
                    verifiedByName: verifier.firstName + " " + verifier.lastName,
                    paymentMethod: payment.paymentMethod,
                    AY: term!.AY,
                    semester: term!.semester,
                    proofImageUrl: payment.imageUrl || undefined,
                    referenceNo: payment.referenceNumber || undefined,
                };

                return {
                    success: true,
                    receipt: newReceiptData,
                }
            }
        } catch (error) {
            if (isAlreadySettledError(error) || isOfflinePaymentError(error)) {
                throw error;
            }
            console.error("Failed payment approval.", error)
            toast.error("Failed payment approval, please contact the developer", {
                action: HELPDESK_TOAST_ACTION,
            })
            
        }
    }

    const _rejectPayment = async (payment: ProofOfPayment, reason: string) => {
        try {
            const proofTerm =
                payment.academicYear && payment.semester
                    ? { AY: payment.academicYear, semester: payment.semester }
                    : null;
            const term = proofTerm || selected || await getActiveTerm();
            const verifier = await getCurrentUserData() as unknown as Member;
            const paymentOwner = await resolvePaymentOwner(payment.studentId, payment.userId);
            if (paymentOwner === null) {
                toast.error("Payment owner not found, cannot verify payment.")
                return;
            };
            rejectPaymentProof(payment, verifier, reason);
            if (payment.metadata.items?.length) {

                const items = payment.metadata.items;
                let parentFine = "";
                let fineItemIds: string[] = [];

                for (const item of items) {
                    if (item.paymentType === "fees") {
                        await rejectPaymentHistory(item.historyId!, verifier, "fees", item.refId, [], reason, term);
                        await recalculateFees(item.refId,0);
                    }

                    if (item.paymentType === "fines") {
                        parentFine = item.parentFineId;
                        fineItemIds.push(item.refId);                   
                    }
                }
                if (parentFine !== "") {
                    const paymentHistory = await getPendingPaymentHistory(parentFine, "fines",payment.id!);
                    await rejectPaymentHistory(paymentHistory!.id, verifier, "fines", parentFine, fineItemIds, reason, term);
                    await markFineItemsAsNotPending(parentFine, fineItemIds);
                    await recalculateFines(parentFine,0);
                }
                await recalculateClearanceStatus(paymentOwner.id!, term);
                
                // Invalidate proof-of-payment cache for the owner
                cacheService.invalidate(CACHE_KEYS.proofOfPaymentByUser(paymentOwner.id!, payment.orgId));

                return {

                    success: true,
                    message: "Payment was rejected"
                }
            }

        } catch (error) {
            console.error("Error rejecting payment.")
            toast.error("Failed payment rejection, please contact the developer", {
                action: HELPDESK_TOAST_ACTION,
            })
            
        }
    }


    const _waiveFinePayment = async (fines: StudentFines, item: FineItem) => {
        try {
            const fineTerm =
                fines.academicYear && fines.semester
                    ? { AY: fines.academicYear, semester: fines.semester }
                    : null;
            const term = fineTerm || selected || await getActiveTerm();
            const paymentOwner = await resolvePaymentOwner(fines.studentId, fines.userId);
            if (paymentOwner === null) {
                toast.error("Payment owner not found, cannot verify payment.")
                return;
            };

            //recalculation of clearance is still necessary I think because waiving a fine might change the clearance status of the student, especially if the waived fine was the only remaining blocking item. 
            await markFineItemAsWaived(fines.id!, item, undefined, term);
            await recalculateClearanceStatus(paymentOwner.id!, term);
            await updateFineStats(`${term!.AY}-${term!.semester}-${fines.orgId}`, 0, 0, item.amount);
                
        } catch (error) {
            if (isAlreadySettledError(error) || isOfflinePaymentError(error)) {
                throw error;
            }
            console.error("Failed payment approval.", error)
            toast.error("Failed payment approval, please contact the developer", {
                action: HELPDESK_TOAST_ACTION,
            })
            
        }
    }


    return {
        _approvePayment,
        _rejectPayment,
        _waiveFinePayment
    }
}