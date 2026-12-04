"use client";

import { useEffect, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface ExportPastClearancesOptions {
  sinceDate: Date | null;
  nonEnrolledOnly: boolean;
}

interface ExportPastClearancesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultSinceDate?: string;
  isExporting?: boolean;
  onExport: (options: ExportPastClearancesOptions) => Promise<void>;
}

export function ExportPastClearancesDialog({
  open,
  onOpenChange,
  defaultSinceDate = "",
  isExporting = false,
  onExport,
}: ExportPastClearancesDialogProps) {
  const [sinceDateStr, setSinceDateStr] = useState(defaultSinceDate);
  const [nonEnrolledOnly, setNonEnrolledOnly] = useState(true);

  useEffect(() => {
    if (open) {
      setSinceDateStr(defaultSinceDate);
      setNonEnrolledOnly(true);
    }
  }, [open, defaultSinceDate]);

  const handleSubmit = async () => {
    let sinceDate: Date | null = null;
    if (sinceDateStr) {
      const [year, month, day] = sinceDateStr.split("-").map(Number);
      if (year && month && day) {
        sinceDate = new Date(year, month - 1, day, 0, 0, 0, 0);
      }
    }

    await onExport({ sinceDate, nonEnrolledOnly });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Export Past-Term Cleared (Late Settlements)</DialogTitle>
          <DialogDescription>
            Generate a supplementary CSV of students whose past-semester clearance
            deficiencies are now cleared, without modifying the current semester&apos;s
            enrolled roster.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="past-cleared-since">Cleared since</Label>
              {sinceDateStr && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-auto px-2 py-0.5 text-xs text-muted-foreground"
                  onClick={() => setSinceDateStr("")}
                  disabled={isExporting}
                >
                  Clear date (all time)
                </Button>
              )}
            </div>
            <Input
              id="past-cleared-since"
              type="date"
              value={sinceDateStr}
              onChange={(e) => setSinceDateStr(e.target.value)}
              disabled={isExporting}
            />
            <p className="text-xs text-muted-foreground">
              Defaults to the start of the current active term. Leave blank to include
              all past-term cleared records.
            </p>
          </div>

          <div className="flex items-start space-x-2.5 rounded-md border p-3">
            <Checkbox
              id="past-non-enrolled-only"
              checked={nonEnrolledOnly}
              onCheckedChange={(checked) => setNonEnrolledOnly(checked === true)}
              disabled={isExporting}
              className="mt-0.5"
            />
            <div className="space-y-1 leading-none">
              <Label
                htmlFor="past-non-enrolled-only"
                className="text-sm font-medium cursor-pointer"
              >
                Only students not enrolled in the current term
              </Label>
              <p className="text-xs text-muted-foreground">
                Uncheck to also include currently enrolled students who settled a
                past-term deficiency.
              </p>
            </div>
          </div>
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isExporting}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={handleSubmit}
            disabled={isExporting}
          >
            {isExporting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Exporting…
              </>
            ) : (
              <>
                <Download className="mr-2 h-4 w-4" />
                Export CSV
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
