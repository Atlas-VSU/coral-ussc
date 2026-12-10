import { PenLine } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { LoadingButton } from "@/components/ui/loading-button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Separator } from "@/components/ui/separator"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog, DialogContent, DialogDescription,
  DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import { Member, Program } from "../../members/types"
import { BlockingItem, ClearanceStatus } from "../../clearance/types"
import { getValidBlockingItems } from "@/firebase/payment/clearanceSyncUtils"

interface LogPaymentDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  record: ClearanceStatus | null
  checkedDues: Set<string>
  selectedDues: BlockingItem[]
  selectedTotal: number
  paymentDate: string
  onPaymentDateChange: (date: string) => void
  onToggleDue: (id: string) => void
  onToggleAll: () => void
  onLogPayment: () => void
  student: Member | null
  studentProgram: Program | null
  isLoading: boolean
  isSubmitting: boolean
}

const DUE_TYPES = ["fees", "fines"] as const

export function LogPaymentDialog({
  open, onOpenChange, record,
  checkedDues, selectedDues, selectedTotal,
  paymentDate, onPaymentDateChange,
  onToggleDue, onToggleAll, onLogPayment, student, studentProgram, isLoading, isSubmitting
}: LogPaymentDialogProps) {

  const unpaidDues = record
    ? getValidBlockingItems(record.blockingItems).filter(
        (due) => due.status === "unpaid" && due.balance > 0
      )
    : []

  const selectableDues = unpaidDues.filter((due) => !due.pendingReview)
  const hasPendingReview = unpaidDues.some((due) => due.pendingReview)
  const allSelectableChecked =
    selectableDues.length > 0 &&
    selectableDues.every((due) => checkedDues.has(due.referenceId))
  const totalUnpaidBalance = unpaidDues.reduce((sum, due) => sum + due.balance, 0)
  const remainingBalance = Math.max(0, totalUnpaidBalance - selectedTotal)

  const handleToggleType = (type: (typeof DUE_TYPES)[number]) => {
    const selectableOfType = selectableDues.filter((due) => due.type === type)
    if (selectableOfType.length === 0) return

    const allChecked = selectableOfType.every((due) => checkedDues.has(due.referenceId))
    selectableOfType.forEach((due) => {
      const isChecked = checkedDues.has(due.referenceId)
      if (allChecked && isChecked) onToggleDue(due.referenceId)
      if (!allChecked && !isChecked) onToggleDue(due.referenceId)
    })
  }

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!isSubmitting) onOpenChange(nextOpen) }}>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Unsettled Dues — {record?.userName}</DialogTitle>
          <DialogDescription>
            {record?.studentId}
            {studentProgram?.shortName ? ` · ${studentProgram.shortName}` : ""}
            {student?.yearLevel != null ? ` · Year ${student.yearLevel}` : ""}
          </DialogDescription>
        </DialogHeader>

        {record && (
          <div className="flex flex-col gap-4">

            {/* ── Student info ── */}
            <div className="rounded-md border border-border bg-muted/30 px-4 py-3">
              <div className="grid grid-cols-2 gap-3 text-xs">
                {[
                  ["Student Name", record.userName],
                  ["Student ID",   record.studentId],
                  ["Program",      studentProgram?.shortName || "N/A"],
                  ["Year Level",   student?.yearLevel != null ? String(student.yearLevel) : "N/A"],
                ].map(([label, value]) => (
                  <div key={label}>
                    <p className="text-muted-foreground">{label}</p>
                    <p className="text-sm font-medium text-foreground">{value}</p>
                  </div>
                ))}
              </div>
            </div>

            <Separator />

            {/* ── Payable items ── */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-bold uppercase tracking-wider text-foreground">Payable Items</p>
                {selectableDues.length > 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isSubmitting}
                    onClick={onToggleAll}
                    className="h-7 px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
                  >
                    {allSelectableChecked ? "Deselect All" : "Select All"}
                  </Button>
                )}
              </div>

              <div className="flex flex-col gap-3">
                {DUE_TYPES.map((type) => {
                  const duesOfType = unpaidDues.filter((due) => due.type === type)
                  if (duesOfType.length === 0) return null

                  const selectableOfType = duesOfType.filter((due) => !due.pendingReview)
                  const checkedCount = selectableOfType.filter((due) => checkedDues.has(due.referenceId)).length
                  const allChecked = selectableOfType.length > 0 && checkedCount === selectableOfType.length
                  const someChecked = checkedCount > 0 && !allChecked
                  const totalBalance = duesOfType.reduce((sum, due) => sum + due.balance, 0)
                  const selectedTypeBalance = selectableOfType
                    .filter((due) => checkedDues.has(due.referenceId))
                    .reduce((sum, due) => sum + due.balance, 0)

                  return (
                    <div
                      key={type}
                      className={`flex flex-col overflow-hidden rounded-lg border transition-colors ${
                        allChecked
                          ? "border-primary/40 bg-primary/[0.03]"
                          : someChecked
                          ? "border-primary/25"
                          : "border-border"
                      }`}
                    >
                      <label
                        className={`flex items-center gap-3 px-4 py-3 transition-colors ${
                          selectableOfType.length === 0 || isSubmitting
                            ? "cursor-not-allowed opacity-70"
                            : "cursor-pointer hover:bg-muted/40"
                        }`}
                      >
                        <Checkbox
                          checked={allChecked}
                          disabled={selectableOfType.length === 0 || isSubmitting}
                          onCheckedChange={() => handleToggleType(type)}
                        />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold text-foreground capitalize">{type}</p>
                          <p className="text-xs text-muted-foreground">
                            {checkedCount > 0
                              ? `${checkedCount} of ${duesOfType.length} selected`
                              : `${duesOfType.length} item${duesOfType.length !== 1 ? "s" : ""}`}
                          </p>
                        </div>
                        <span className="text-sm font-bold text-foreground shrink-0 tabular-nums">
                          {someChecked ? (
                            <>
                              ₱{selectedTypeBalance.toLocaleString()}
                              <span className="text-xs font-normal text-muted-foreground">
                                {" "}/ ₱{totalBalance.toLocaleString()}
                              </span>
                            </>
                          ) : (
                            <>₱{totalBalance.toLocaleString()}</>
                          )}
                        </span>
                      </label>

                      {/* Individual selectable payables */}
                      <div className="flex flex-col border-t border-border">
                        {duesOfType.map((due, i) => {
                          const isPendingReview = Boolean(due.pendingReview)
                          const isChecked = !isPendingReview && checkedDues.has(due.referenceId)

                          return (
                            <label
                              key={due.referenceId}
                              className={`flex items-center gap-3 px-4 py-2.5 transition-colors ${
                                i !== duesOfType.length - 1 ? "border-b border-border/50" : ""
                              } ${
                                isPendingReview
                                  ? "cursor-not-allowed bg-muted/20 opacity-60"
                                  : isChecked
                                  ? "cursor-pointer bg-primary/5"
                                  : "cursor-pointer hover:bg-muted/40"
                              }`}
                            >
                              <Checkbox
                                checked={isChecked}
                                disabled={isPendingReview || isSubmitting}
                                onCheckedChange={() => onToggleDue(due.referenceId)}
                              />
                              <div className="flex-1 min-w-0 flex items-center gap-2">
                                <span
                                  className={`truncate text-xs sm:text-sm ${
                                    isChecked ? "font-medium text-foreground" : "text-foreground/90"
                                  }`}
                                >
                                  {due.title}
                                </span>
                                {isPendingReview && (
                                  <Badge
                                    variant="outline"
                                    className="shrink-0 text-[10px] border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300"
                                  >
                                    Pending Review
                                  </Badge>
                                )}
                              </div>
                              <span
                                className={`text-xs sm:text-sm shrink-0 tabular-nums ${
                                  isChecked ? "font-semibold text-foreground" : "text-muted-foreground"
                                }`}
                              >
                                ₱{due.balance.toLocaleString()}
                              </span>
                            </label>
                          )
                        })}
                      </div>
                    </div>
                  )
                })}
              </div>

              {hasPendingReview && (
                <p className="text-xs text-muted-foreground">
                  Items marked Pending Review have an active online payment awaiting verification.
                </p>
              )}
            </div>

            {/* ── Selected total ── */}
            {selectedDues.length > 0 && (
              <>
                <Separator />
                <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-4 py-3">
                  <div className="flex flex-col">
                    <span className="text-sm font-medium text-muted-foreground">
                      Selected ({selectedDues.length} of {unpaidDues.length} item{unpaidDues.length !== 1 ? "s" : ""})
                    </span>
                    {remainingBalance > 0 && (
                      <span className="text-xs text-muted-foreground">
                        Remaining balance: ₱{remainingBalance.toLocaleString()}
                      </span>
                    )}
                  </div>
                  <span className="text-base font-bold text-foreground tabular-nums">₱{selectedTotal.toLocaleString()}</span>
                </div>
              </>
            )}

            {/* ── Payment date ── */}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="paymentDate">
                Date of Payment <span className="text-destructive">*</span>
              </Label>
              <Input
                id="paymentDate"
                type="date"
                value={paymentDate}
                onChange={e => onPaymentDateChange(e.target.value)}
              />
            </div>

          </div>
        )}

        <DialogFooter>
          <LoadingButton variant="outline" disabled={isSubmitting} onClick={() => onOpenChange(false)}>Cancel</LoadingButton>
          <LoadingButton
            disabled={selectedDues.length === 0}
            className="gap-1.5 bg-[#1B5E20] text-white hover:bg-[#2E7D32] dark:bg-green-700 dark:hover:bg-green-600"
            onClick={onLogPayment}
            isLoading={isLoading || isSubmitting}
            loadingText="Logging Payment..."
          >
            <PenLine className="size-3.5" />
            Log Payment
          </LoadingButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}