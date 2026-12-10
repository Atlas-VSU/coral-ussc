import { PaymentType } from "@/constants/types";
import type { FineItem } from "../types";

export function isActiveFineItem(
  data: { isArchived?: unknown; metadata?: { isArchived?: unknown } } | null | undefined
): boolean {
  if (!data) return false;
  return data.isArchived !== true && data.metadata?.isArchived !== true;
}

export function isValidBlockingItem(
  item: unknown
): item is {
  type: PaymentType.FEES | PaymentType.FINES | "fees" | "fines";
  title: string;
  status?: string;
  balance?: number;
  isRequiredForClearance?: boolean;
  pendingReview?: boolean;
} {
  if (!item || typeof item !== "object") return false;
  const candidate = item as { type?: unknown; title?: unknown };
  if (candidate.type !== PaymentType.FEES && candidate.type !== PaymentType.FINES) {
    return false;
  }
  if (typeof candidate.title !== "string" || !candidate.title.trim()) {
    return false;
  }
  return true;
}

export function deriveClearanceStatusFromBlockingItems(
  blockingItems: Record<string, {
    type?: string;
    title?: string;
    status?: string;
    balance?: number;
    isRequiredForClearance?: boolean;
    pendingReview?: boolean;
  }> | null | undefined
): "cleared" | "pending" | "not_cleared" {
  const items = Object.values(blockingItems ?? {}).filter(isValidBlockingItem);
  const unpaidRequired = items.filter(
    (item) =>
      item.isRequiredForClearance &&
      (item.status === "unpaid" || Number(item.balance ?? 0) > 0)
  );
  if (unpaidRequired.length === 0) {
    return "cleared";
  }
  return unpaidRequired.some((item) => Boolean(item.pendingReview))
    ? "pending"
    : "not_cleared";
}

export function computeTotalPaid(record: FineItem[]) {
  let paidAmount = 0;
    record.forEach(r => {
      if (r.isPaid) {
          paidAmount += r.amount;
      }
    })
  return paidAmount;
}
