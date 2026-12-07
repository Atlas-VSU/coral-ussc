"use client";

import { useState } from "react";
import { Check, Info, X } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { LoadingButton } from "@/components/ui/loading-button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { RecordUpdateRequestItem } from "../hooks/useRecordUpdateRequests";
import { RecordUpdateDiffList } from "./RecordUpdateDiffList";
import { CorAttachmentPreview } from "./CorAttachmentPreview";

interface RecordUpdateRequestDetailsModalProps {
  request: RecordUpdateRequestItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onApprove: (id: string) => void | Promise<void>;
  onReject: (id: string, reason?: string) => void | Promise<void>;
}

const formatSubmittedAt = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

export function RecordUpdateRequestDetailsModal({
  request,
  open,
  onOpenChange,
  onApprove,
  onReject,
}: RecordUpdateRequestDetailsModalProps) {
  const [pending, setPending] = useState<"approve" | "reject" | null>(null);
  const [showRejectInput, setShowRejectInput] = useState(false);
  const [rejectionReason, setRejectionReason] = useState("");

  if (!request) return null;

  const isOrgChange =
    request.currentData.programId !== request.requestedData.programId ||
    request.currentData.facultyId !== request.requestedData.facultyId;
  const emailChanged =
    request.currentData.email.trim().toLowerCase() !==
    request.requestedData.email.trim().toLowerCase();

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen) {
      setShowRejectInput(false);
      setRejectionReason("");
    }
    onOpenChange(nextOpen);
  };

  const handleApprove = async () => {
    if (pending) return;
    setPending("approve");
    try {
      await onApprove(request.id);
      handleClose(false);
    } finally {
      setPending(null);
    }
  };

  const handleReject = async () => {
    if (pending) return;
    if (!showRejectInput) {
      setShowRejectInput(true);
      return;
    }
    setPending("reject");
    try {
      await onReject(request.id, rejectionReason);
      handleClose(false);
    } finally {
      setPending(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto bg-white text-black border !border-[#2E7D32]/30">
        <DialogHeader className="border-b !border-[#2E7D32]/20 pb-3">
          <DialogTitle className="flex items-center gap-2 text-[#1B5E20]">
            {emailChanged ? "Record & Email Update Request" : "Student Record Update Request"}
            <Badge variant="secondary" className="bg-amber-100 text-amber-700">
              Pending
            </Badge>
          </DialogTitle>
          <DialogDescription className="text-[#2E7D32]/70">
            Student ID{" "}
            <span className="font-mono font-semibold text-black">{request.studentId}</span> ·
            Submitted {formatSubmittedAt(request.submittedAt)}
          </DialogDescription>
        </DialogHeader>

        <div className="py-1 space-y-3">
          <RecordUpdateDiffList
            currentData={request.currentData}
            requestedData={request.requestedData}
          />

          {isOrgChange && (
            <div className="flex items-start gap-2 rounded-md border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900">
              <Info className="h-4 w-4 shrink-0 text-blue-600 mt-0.5" />
              <span>
                Approving this request will also sync <strong>current-term</strong> payables:
                unpaid current-term fees/fines in the old organization will be archived (past
                terms and paid records preserved), and current-term fees plus attendance-aware
                fines will be assigned in the new organization.
              </span>
            </div>
          )}

          <CorAttachmentPreview
            corSignedUrl={request.corSignedUrl}
            corContentType={request.corContentType}
          />

          {showRejectInput && (
            <div className="space-y-1.5 rounded-md border border-red-200 bg-red-50/50 p-3">
              <Label htmlFor="rejection-reason" className="text-xs font-semibold text-red-900">
                Rejection Reason (optional — included in email to student)
              </Label>
              <Textarea
                id="rejection-reason"
                rows={2}
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                placeholder="e.g. Uploaded COR is blurry or does not match the student ID."
                className="bg-white text-sm"
                disabled={pending !== null}
              />
            </div>
          )}
        </div>

        <DialogFooter className="gap-2">
          <LoadingButton
            variant="destructive"
            type="button"
            onClick={handleReject}
            isLoading={pending === "reject"}
            loadingText="Rejecting…"
            disabled={pending !== null}
            className="sm:mr-auto"
          >
            <X className="h-4 w-4" />
            {showRejectInput ? "Confirm Reject" : "Reject"}
          </LoadingButton>
          <Button
            variant="outline"
            type="button"
            onClick={() => handleClose(false)}
            disabled={pending !== null}
          >
            Close
          </Button>
          <LoadingButton
            variant="success"
            type="button"
            onClick={handleApprove}
            isLoading={pending === "approve"}
            loadingText="Approving…"
            disabled={pending !== null}
          >
            <Check className="h-4 w-4" />
            Approve
          </LoadingButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
