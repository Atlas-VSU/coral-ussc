"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

export interface RecordUpdateDataSnapshot {
  firstName: string;
  lastName: string;
  email: string;
  programId: string;
  programName: string;
  facultyId: string;
  facultyName: string;
  yearLevel: number;
}

export interface RecordUpdateRequestItem {
  id: string;
  userId: string;
  studentId: string;
  status: string;
  submittedAt: string;
  corSignedUrl: string | null;
  corContentType: string;
  emailVerified: boolean;
  currentData: RecordUpdateDataSnapshot;
  requestedData: RecordUpdateDataSnapshot;
}

export type UpdateRequestDecision = "approved" | "rejected";

export type UpdateRequestProcessing = {
  id: string;
  action: UpdateRequestDecision;
} | null;

export function useRecordUpdateRequests(options?: { onApproved?: () => void }) {
  const [requests, setRequests] = useState<RecordUpdateRequestItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [processing, setProcessing] = useState<UpdateRequestProcessing>(null);

  const processingRef = useRef(processing);
  processingRef.current = processing;

  const requestsRef = useRef(requests);
  requestsRef.current = requests;

  const onApprovedRef = useRef(options?.onApproved);
  onApprovedRef.current = options?.onApproved;

  const fetchRequests = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await fetch("/api/org/record-update-requests", {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to load update requests.");
      }
      setRequests(Array.isArray(data.requests) ? data.requests : []);
    } catch (err) {
      console.error("[useRecordUpdateRequests]", err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchRequests();
  }, [fetchRequests]);

  const decide = useCallback(
    async (id: string, decision: UpdateRequestDecision, rejectionReason?: string) => {
      if (processingRef.current) return;
      const target = requestsRef.current.find((r) => r.id === id);
      setProcessing({ id, action: decision });

      try {
        const res = await fetch(`/api/org/record-update-requests/${id}/decision`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            decision,
            ...(rejectionReason?.trim() ? { rejectionReason: rejectionReason.trim() } : {}),
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || "Failed to process decision.");
        }

        setRequests((prev) => prev.filter((r) => r.id !== id));

        const studentName = target
          ? `${target.requestedData.firstName} ${target.requestedData.lastName}`.trim()
          : "Student";

        if (decision === "approved") {
          const sync = data.syncSummary;
          if (sync?.synced && (sync.addedOrgIds?.length || sync.removedOrgIds?.length)) {
            toast.success(
              `${studentName}'s update approved and current-term payables synced.`
            );
          } else {
            toast.success(`${studentName}'s record & email update approved.`);
          }
          onApprovedRef.current?.();
        } else {
          toast.info(`${studentName}'s update request was rejected.`);
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Failed to process update request.";
        toast.error(msg);
        throw err;
      } finally {
        setProcessing(null);
      }
    },
    []
  );

  const approve = useCallback((id: string) => decide(id, "approved"), [decide]);
  const reject = useCallback(
    (id: string, reason?: string) => decide(id, "rejected", reason),
    [decide]
  );

  return {
    requests,
    pendingCount: requests.length,
    isLoading,
    processing,
    refresh: fetchRequests,
    approve,
    reject,
  };
}
