import { useRef, useState } from "react";
import { PaymentLog } from "../../fees/types";
import { approvePaymentTransaction, archiveFeeDocuments, fetchFee, recordManualPaymentAndUpdateClearance, rejectPaymentTransaction } from "@/firebase/fees";
import { useAuth } from "@/hooks/useAuth";
import { toast } from "sonner";
import { collection, doc, getDoc, query, where, getDocs } from "firebase/firestore";
import { db } from "@/firebase/firebase.config";
import { verifyPaymentHistory, rejectPaymentHistory } from "@/firebase/payment/update/paymentHistory";
import { ProofOfPayment } from "@/features/organization/fines/types";
import { PaymentStatus } from "@/constants/status";
import { ReceiptData } from "@/components/organization/receipt/PaymentReceiptDialog";
import { generateReceiptId } from "../../payments/utils";
import { getUserById } from "@/firebase";
import { usePaymentApproval } from "../../payments/hooks/usePaymentApproval";
import { getProofOfPaymentById } from "@/firebase/payment/read/proofOfPayment";
import { useTermPeriod } from "../../term/hooks/useTermPeriod";
import { getOrgById } from "@/firebase/organization";
import { isAlreadySettledError, isOfflinePaymentError } from "@/firebase/payment/balanceGuard";
import { HELPDESK_TOAST_ACTION } from "@/constants/links";

export const useFeeAction = (onSuccess?: (feeId: string) => void) => {
    const [isSubmitting, setIsSubmitting] = useState(false);
    const isSubmittingRef = useRef(false);
    const [error, setError] = useState<string | null>(null);
    const [success, setSuccess] = useState(false);
    const [receiptOpen, setReceiptOpen] = useState(false)
    const [receiptData, setReceiptData] = useState<ReceiptData | null>(null)

    const { _approvePayment, _rejectPayment } = usePaymentApproval();
    const { selected } = useTermPeriod();

    const { user } = useAuth();
    const userId = user?.uid;

    const addManualPayment = async (feeId: string, amount: string, method: "gcash" | "cash" | "bank_transfer" | "waiver", ref?: string, senderNumber?: string) => {
        if (isSubmittingRef.current) return;
        if (typeof navigator !== "undefined" && !navigator.onLine) {
            toast.error("You appear to be offline. Please check your internet connection and try again.");
            return;
        }
        isSubmittingRef.current = true;
        setIsSubmitting(true);
        setError(null);
        setSuccess(false);

        try {
            const feeData = await fetchFee(feeId);
            if (!feeData) {
                throw new Error("Fee not found");
            }
            const org = await getOrgById(user?.orgId!)
            if (!org) {
                throw new Error("Organization not found");
            }
            const receipt = generateReceiptId(org.shortName);
            await recordManualPaymentAndUpdateClearance(feeId, amount, method, userId || "", feeData.userId, user?.firstName + " " + user?.lastName || "", ref, receipt, senderNumber, selected);
            setSuccess(true);
            toast.success("Payment recorded successfully!");
            try {
                const fee = await fetchFee(feeId);
                if (fee) {
                    const studentUser = await getUserById(fee.userId || "");
                    const currentUser = await getUserById(userId || "");
                    setReceiptData({
                        receiptId: receipt,
                        studentName: `${studentUser?.firstName || ""} ${studentUser?.lastName || ""}`.trim(),
                        studentId: studentUser?.studentId || "",
                        items: [{
                            name: fee.title,
                            type: "fees",
                            amount: fee.amount,
                        }],
                        total: parseFloat(amount),
                        date: new Date().toLocaleString(),
                        verifiedByName: `${currentUser?.firstName || ""} ${currentUser?.lastName || ""}`.trim(),
                        paymentMethod: method,
                        AY: selected!.AY,
                        semester: selected!.semester,
                    });
                    setReceiptOpen(true);
                }
            } catch (receiptErr) {
                console.error("Fee payment committed, but receipt fetch failed:", receiptErr);
            }

            onSuccess?.(feeId);
        } catch (err) {
            if (isAlreadySettledError(err)) {
                toast.info("This payment has already been logged.");
                onSuccess?.(feeId);
            } else if (isOfflinePaymentError(err)) {
                toast.error((err as Error).message);
            } else {
                setError("Failed to perform action");
                toast.error("Failed to record payment");
            }
        } finally {
            isSubmittingRef.current = false;
            setIsSubmitting(false);
        }
    };

    const approvePayment = async (proofId: string) => {
        setIsSubmitting(true);
        setError(null);
        setSuccess(false);

        try {
            const proof = await getProofOfPaymentById(proofId);
            if (proof) {
                const result = await _approvePayment(proof);
                setSuccess(true);
                toast.success("Payment approved successfully!");
                setReceiptData(result?.receipt! as ReceiptData);
                setReceiptOpen(true);
                onSuccess?.(proof.referenceId);
            }else{
                toast.error("Proof of payment not found, please try again or contact the developer", {
                    action: HELPDESK_TOAST_ACTION,
                });
                throw new Error("Proof of payment not found");
            }

        } catch (err) {
            if (isAlreadySettledError(err)) {
                toast.info("This payment has already been logged.");
                onSuccess?.(proofId);
            } else if (isOfflinePaymentError(err)) {
                toast.error((err as Error).message);
            } else {
                console.error(err);
                setError("Failed to perform action");
                toast.error("Failed to approve payment");
            }
        } finally {
            setIsSubmitting(false);
        }
    };

    const rejectPayment = async (proofId:string, reason: string) => {
        setIsSubmitting(true);
        setError(null);
        setSuccess(false);

        try {
            const proof = await getProofOfPaymentById(proofId);
            if (proof) {
                await _rejectPayment(proof, reason);
                setSuccess(true);
                toast.success("Payment rejected successfully!");
                onSuccess?.(proof.referenceId);
            } else {
                toast.error("Proof of payment not found, please try again or contact the developer", {
                    action: HELPDESK_TOAST_ACTION,
                });
                throw new Error("Proof of payment not found");
            }
        } catch (err) {
            console.error(err);
            setError("Failed to perform action");
            toast.error("Failed to reject payment");
        } finally {
            setIsSubmitting(false);
        }
    };

    const archiveFee = async (feeItemId: string) => {
        setIsSubmitting(true);
        setError(null);
        setSuccess(false);

        try {
            await archiveFeeDocuments(feeItemId);
            setSuccess(true);
            toast.success("Fee archived successfully!");
            onSuccess?.(feeItemId);
        } catch (err) {
            setError("Failed to perform action");
            toast.error("Failed to archive fee");
        } finally {
            setIsSubmitting(false);
        }
    };

    return {
        isSubmitting,
        error,
        success,
        addManualPayment,
        approvePayment,
        rejectPayment,
        archiveFee,
        setReceiptOpen,
        receiptData,
        receiptOpen,
    };
}
