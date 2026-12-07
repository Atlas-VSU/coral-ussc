"use client";

import { useState } from "react";
import { ArrowRight, Eye, Inbox, RefreshCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  RecordUpdateRequestItem,
  UpdateRequestProcessing,
} from "../hooks/useRecordUpdateRequests";
import { RecordUpdateRequestDetailsModal } from "./RecordUpdateRequestDetailsModal";

interface RecordUpdateRequestsTabProps {
  requests: RecordUpdateRequestItem[];
  isLoading: boolean;
  processing: UpdateRequestProcessing;
  onRefresh: () => void;
  onApprove: (id: string) => void | Promise<void>;
  onReject: (id: string, reason?: string) => void | Promise<void>;
}

const formatSubmittedAt = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

export function RecordUpdateRequestsTab({
  requests,
  isLoading,
  processing,
  onRefresh,
  onApprove,
  onReject,
}: RecordUpdateRequestsTabProps) {
  const [selected, setSelected] = useState<RecordUpdateRequestItem | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);

  const isRowBusy = (id: string) => processing?.id === id;

  const handleView = (req: RecordUpdateRequestItem) => {
    setSelected(req);
    setIsModalOpen(true);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Review student email recovery and profile update requests verified with a Certificate of
          Registration (COR).
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={onRefresh}
          disabled={isLoading || processing !== null}
        >
          <RefreshCcw className={`mr-2 h-4 w-4 ${isLoading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      {isLoading ? (
        <div className="rounded-lg border border-[#2E7D32]/20 bg-white p-10 text-center text-sm text-muted-foreground">
          Loading pending update requests…
        </div>
      ) : requests.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-[#2E7D32]/25 bg-white/70 px-6 py-14 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-[#8BC34A]/15 text-[#1B5E20]">
            <Inbox className="h-6 w-6" />
          </div>
          <h3 className="text-base font-semibold text-[#1B5E20]">
            No Pending Update Requests
          </h3>
          <p className="mt-1 max-w-sm text-sm text-muted-foreground">
            When students request an email recovery or COR-verified record update affecting your
            organization, their requests will appear here.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-[#2E7D32]/20 bg-white">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Student</TableHead>
                <TableHead>Email</TableHead>
                <TableHead>Program / Faculty</TableHead>
                <TableHead>Submitted</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {requests.map((req) => {
                const programChanged =
                  req.currentData.programId !== req.requestedData.programId;
                const emailChanged =
                  req.currentData.email.trim().toLowerCase() !==
                  req.requestedData.email.trim().toLowerCase();
                const fullName =
                  `${req.requestedData.firstName} ${req.requestedData.lastName}`.trim();

                return (
                  <TableRow key={req.id}>
                    <TableCell>
                      <div className="font-semibold text-foreground">{fullName}</div>
                      <div className="font-mono text-xs text-muted-foreground">
                        {req.studentId}
                      </div>
                    </TableCell>
                    <TableCell>
                      {emailChanged ? (
                        <div className="flex flex-col gap-0.5 text-xs">
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="line-through text-muted-foreground max-w-[180px] truncate">
                              {req.currentData.email || "(no email)"}
                            </span>
                            <ArrowRight className="h-3 w-3 text-[#2E7D32] shrink-0" />
                            <span className="font-medium text-[#1B5E20] max-w-[200px] truncate">
                              {req.requestedData.email}
                            </span>
                          </div>
                          <Badge
                            variant="secondary"
                            className="w-fit bg-amber-100 text-amber-800 text-[10px] px-1.5 py-0 mt-0.5"
                          >
                            Email Change
                          </Badge>
                        </div>
                      ) : (
                        <span className="text-xs text-foreground max-w-[220px] truncate block">
                          {req.requestedData.email}
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="text-xs">
                        {programChanged ? (
                          <div className="flex flex-col gap-0.5">
                            <span className="line-through text-muted-foreground">
                              {req.currentData.programName || req.currentData.programId}
                            </span>
                            <span className="font-medium text-[#1B5E20]">
                              {req.requestedData.programName || req.requestedData.programId}
                            </span>
                            <Badge
                              variant="secondary"
                              className="w-fit bg-blue-100 text-blue-800 text-[10px] px-1.5 py-0 mt-0.5"
                            >
                              Program Transfer
                            </Badge>
                          </div>
                        ) : (
                          <span>
                            {req.requestedData.programName || req.requestedData.programId}
                          </span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                      {formatSubmittedAt(req.submittedAt)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleView(req)}
                        disabled={isRowBusy(req.id) || processing !== null}
                      >
                        <Eye className="h-3.5 w-3.5 mr-1.5" />
                        Review &amp; Decide
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <RecordUpdateRequestDetailsModal
        request={selected}
        open={isModalOpen}
        onOpenChange={setIsModalOpen}
        onApprove={onApprove}
        onReject={onReject}
      />
    </div>
  );
}
