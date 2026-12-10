import { useEffect, useState, useCallback } from "react";
import { ProofOfPayment } from "../../fines/types";
import { ClearanceStatus } from "../types";
import {
    getPendingProofOfPaymentsByUserId,
    getVerifiedProofOfPaymentsByUserId,
} from "@/firebase/payment/read/proofOfPayment";

export function useOnlinePaymentReview(
    clearance: ClearanceStatus,
    term?: { AY: string; semester: string } | null
) {
    const [pendingPayments, setPendingPayments] = useState<ProofOfPayment[]>([]);
    const [verifiedPayments, setVerifiedPayments] = useState<ProofOfPayment[]>([]);
    const [loading, setLoading] = useState(true);

    const hasPaidItems = Object.values(clearance.blockingItems || {}).some(
        (i) => i.status === "paid"
    );
    const resolvedTerm =
        term ||
        (clearance.academicYear && clearance.semester
            ? { AY: clearance.academicYear, semester: clearance.semester }
            : null);

    const getPayments = useCallback(async () => {
        setLoading(true);
        try {
            const [pending, verified] = await Promise.all([
                getPendingProofOfPaymentsByUserId(
                    clearance.userId,
                    clearance.orgId,
                    resolvedTerm
                ),
                hasPaidItems
                    ? getVerifiedProofOfPaymentsByUserId(
                          clearance.userId,
                          clearance.orgId,
                          resolvedTerm
                      )
                    : Promise.resolve([]),
            ]);
            setPendingPayments(pending ? pending : []);
            setVerifiedPayments(verified || []);
        } catch (error) {
            console.error("Failed to fetch payment proofs:", error);
            setPendingPayments([]);
            setVerifiedPayments([]);
        } finally {
            setLoading(false);
        }
    }, [
        clearance.userId,
        clearance.orgId,
        hasPaidItems,
        resolvedTerm?.AY,
        resolvedTerm?.semester,
    ]);

    useEffect(() => {
        getPayments();
    }, [getPayments]);

    return {
        pendingPayments,
        verifiedPayments,
        getPendingPayments: getPayments,
        loading,
    };
}
