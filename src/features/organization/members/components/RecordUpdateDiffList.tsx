"use client";

import { ArrowRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { RecordUpdateDataSnapshot } from "../hooks/useRecordUpdateRequests";

const formatYearLevel = (year: number) => {
  const suffix =
    year === 1 ? "st" : year === 2 ? "nd" : year === 3 ? "rd" : "th";
  return `${year}${suffix} Year`;
};

function DiffRow({
  label,
  before,
  after,
}: {
  label: string;
  before: string;
  after: string;
}) {
  const changed = before.trim() !== after.trim();
  return (
    <div className="flex flex-col gap-1 border-b !border-[#2E7D32]/10 py-2.5 last:border-b-0">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold uppercase tracking-wide text-[#2E7D32]/70">
          {label}
        </span>
        {changed && (
          <Badge
            variant="secondary"
            className="bg-amber-100 text-amber-800 text-[10px] px-1.5 py-0"
          >
            Changed
          </Badge>
        )}
      </div>
      {changed ? (
        <div className="flex flex-wrap items-center gap-1.5 text-sm">
          <span className="line-through text-muted-foreground break-all">
            {before || "(none)"}
          </span>
          <ArrowRight className="h-3.5 w-3.5 text-[#2E7D32] shrink-0" />
          <span className="font-semibold text-[#1B5E20] break-all">
            {after || "(none)"}
          </span>
        </div>
      ) : (
        <span className="text-sm font-medium text-black break-all">
          {after || "(none)"}
        </span>
      )}
    </div>
  );
}

interface RecordUpdateDiffListProps {
  currentData: RecordUpdateDataSnapshot;
  requestedData: RecordUpdateDataSnapshot;
}

export function RecordUpdateDiffList({
  currentData,
  requestedData,
}: RecordUpdateDiffListProps) {
  const emailChanged =
    currentData.email.trim().toLowerCase() !== requestedData.email.trim().toLowerCase();

  return (
    <div>
      <DiffRow
        label="Full Name"
        before={`${currentData.firstName} ${currentData.lastName}`.trim()}
        after={`${requestedData.firstName} ${requestedData.lastName}`.trim()}
      />
      <DiffRow
        label={emailChanged ? "Email (New Email Verified)" : "Email (Verified)"}
        before={currentData.email}
        after={requestedData.email}
      />
      <DiffRow
        label="Program"
        before={currentData.programName || currentData.programId}
        after={requestedData.programName || requestedData.programId}
      />
      <DiffRow
        label="Faculty"
        before={currentData.facultyName || currentData.facultyId}
        after={requestedData.facultyName || requestedData.facultyId}
      />
      <DiffRow
        label="Year Level"
        before={formatYearLevel(currentData.yearLevel)}
        after={formatYearLevel(requestedData.yearLevel)}
      />
    </div>
  );
}
