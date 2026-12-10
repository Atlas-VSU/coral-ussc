import type { Timestamp } from "firebase/firestore";
import type { BlockingItem } from "@/features/organization/clearance/types";
import {
  deriveClearanceStatusFromBlockingItems,
  isValidBlockingItem,
} from "@/features/organization/fines/utils/fineComputations";

export interface TermKey {
  AY: string;
  semester: string;
}

export interface BlockingItemMutation {
  balance?: number;
  status?: "paid" | "unpaid";
  pendingReview?: boolean;
}

export interface NormalizedBlockingItem extends BlockingItem {
  key: string;
}

/**
 * Returns only well-formed `fees` or `fines` blocking items with a normalized
 * `referenceId` (falling back to the map key when absent). Ignores malformed
 * cross-term stubs or untyped entries lacking `type` or `title` so Payments
 * tables, LogPaymentDialog, and Clearance breakdowns always show the exact
 * same set of payables.
 */
export function getValidBlockingItems(
  blockingItems?: Record<string, BlockingItem> | null
): NormalizedBlockingItem[] {
  if (!blockingItems) return [];
  const valid: NormalizedBlockingItem[] = [];
  for (const [key, item] of Object.entries(blockingItems)) {
    if (!isValidBlockingItem(item)) continue;
    valid.push({
      ...item,
      key,
      referenceId: item.referenceId || key,
    });
  }
  return valid;
}

/**
 * Strips a trailing "Semester" suffix so `"1st Semester"` and `"1st"` produce
 * the same canonical term suffix used by `buildClearanceId`.
 */
export function normalizeSemester(semester: string): string {
  return String(semester ?? "")
    .trim()
    .replace(/\s+semester$/i, "")
    .trim();
}

/**
 * Resolves the authoritative `{ AY, semester }` term for a fee, fine, or
 * clearance document. Always prefers the document's own `academicYear` and
 * `semester` over a caller-supplied UI/active term to prevent cross-term
 * clearance misrouting.
 */
export function resolveAuthoritativeTerm(
  docTerm?: {
    academicYear?: string | null;
    semester?: string | null;
    AY?: string | null;
  } | null,
  fallbackTerm?: { AY?: string | null; semester?: string | null } | null
): TermKey | null {
  const docAY = String(docTerm?.academicYear ?? docTerm?.AY ?? "").trim();
  const docSem = normalizeSemester(String(docTerm?.semester ?? ""));
  if (docAY && docSem) {
    return { AY: docAY, semester: docSem };
  }

  const fallbackAY = String(fallbackTerm?.AY ?? "").trim();
  const fallbackSem = normalizeSemester(String(fallbackTerm?.semester ?? ""));
  if (fallbackAY && fallbackSem) {
    return { AY: fallbackAY, semester: fallbackSem };
  }

  return null;
}

/**
 * Derives the expected `clearanceStatus.blockingItems.<fineItemId>` fields
 * directly from an authoritative `fines/{fineId}/fineItems/{fineItemId}` doc
 * — matching the student portal's settlement rules.
 */
export function computeExpectedBlockingStateFromFineItem(fineItem: {
  amount?: unknown;
  isPaid?: unknown;
  isWaived?: unknown;
  isPending?: unknown;
}): Required<BlockingItemMutation> {
  const settled = fineItem.isPaid === true || fineItem.isWaived === true;
  if (settled) {
    return { balance: 0, status: "paid", pendingReview: false };
  }

  const amount =
    typeof fineItem.amount === "number" && Number.isFinite(fineItem.amount)
      ? Math.max(0, fineItem.amount)
      : 0;

  return {
    balance: amount,
    status: "unpaid",
    pendingReview: fineItem.isPending === true,
  };
}

/**
 * Builds an atomic Firestore update payload for a `clearanceStatus` document:
 * - Only mutates `blockingItems.<itemId>` keys that ALREADY exist on the
 *   document (preventing malformed stub entries when an ID doesn't belong to
 *   this clearance doc).
 * - Re-derives top-level `status`, `clearanceDate`, and `updatedAt` in the
 *   exact same payload so `storedStatus === derivedStatus` is guaranteed
 *   atomically inside a transaction or single `updateDoc`.
 *
 * Returns `null` if `clearanceData` is missing or no existing keys matched and
 * the stored status already matches the derived status.
 */
export function buildAtomicClearancePatch(
  clearanceData: Record<string, any> | null | undefined,
  itemMutations: Record<string, BlockingItemMutation>,
  now: Timestamp | Date
): Record<string, unknown> | null {
  if (!clearanceData) return null;

  const existingBlocking: Record<string, any> = clearanceData.blockingItems ?? {};
  const mergedBlocking: Record<string, any> = { ...existingBlocking };
  const patch: Record<string, unknown> = {};
  let touchedAnyItem = false;

  for (const [itemId, mutation] of Object.entries(itemMutations)) {
    const existingItem = existingBlocking[itemId];
    // Never create a stub blockingItem entry for a key that does not exist
    // on this clearance document (e.g., cross-term or archived item).
    if (!existingItem || typeof existingItem !== "object") continue;

    const updatedItem = { ...existingItem };

    if (mutation.balance !== undefined) {
      updatedItem.balance = mutation.balance;
      patch[`blockingItems.${itemId}.balance`] = mutation.balance;
      touchedAnyItem = true;
    }
    if (mutation.status !== undefined) {
      updatedItem.status = mutation.status;
      patch[`blockingItems.${itemId}.status`] = mutation.status;
      touchedAnyItem = true;
    }
    if (mutation.pendingReview !== undefined) {
      updatedItem.pendingReview = mutation.pendingReview;
      patch[`blockingItems.${itemId}.pendingReview`] = mutation.pendingReview;
      touchedAnyItem = true;
    }

    mergedBlocking[itemId] = updatedItem;
  }

  const nextStatus = deriveClearanceStatusFromBlockingItems(mergedBlocking);
  const statusChanged = clearanceData.status !== nextStatus;

  if (!touchedAnyItem && !statusChanged) {
    return null;
  }

  patch.status = nextStatus;
  patch.updatedAt = now;
  patch.clearanceDate =
    nextStatus === "cleared"
      ? clearanceData.clearanceDate ?? now
      : null;

  return patch;
}
