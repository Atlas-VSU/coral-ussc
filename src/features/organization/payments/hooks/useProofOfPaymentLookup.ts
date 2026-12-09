import { useCallback, useRef, useState } from "react";
import { ProofOfPayment } from "@/features/organization/fines/types";
import { getProofOfPaymentById } from "@/firebase/payment/read/proofOfPayment";

export function useProofOfPaymentLookup() {
  const [isLoadingProof, setIsLoadingProof] = useState(false);
  const requestIdRef = useRef(0);

  const cancelProofLoad = useCallback(() => {
    requestIdRef.current += 1;
    setIsLoadingProof(false);
  }, []);

  const loadProof = useCallback(
    async (proofId: string): Promise<ProofOfPayment | null> => {
      const reqId = ++requestIdRef.current;
      setIsLoadingProof(true);
      try {
        const proof = await getProofOfPaymentById(proofId);
        return requestIdRef.current === reqId ? proof : null;
      } catch (error) {
        console.error("Failed to fetch proof of payment:", error);
        return null;
      } finally {
        if (requestIdRef.current === reqId) {
          setIsLoadingProof(false);
        }
      }
    },
    []
  );

  return { isLoadingProof, loadProof, cancelProofLoad };
}
