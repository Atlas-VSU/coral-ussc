import { FieldValue, Firestore, Timestamp } from "firebase-admin/firestore";
import { ActiveTerm, OrgRecord } from "./types";
import {
  adjustOrgStats,
  buildClearanceId,
  computeClearanceStatusFromBlockingItems,
} from "./helpers";

export interface ArchiveOrgCounts {
  archivedFeesCount: number;
  preservedFeesCount: number;
  archivedFineItemsCount: number;
  preservedFineItemsCount: number;
}

/**
 * Soft-archives unpaid, non-pending current-term fees, fines, and clearance
 * for a departed organization. Past terms and paid/pending records are never modified.
 */
export async function archiveRemovedOrgPayables(
  adminDb: Firestore,
  userId: string,
  oldOrg: OrgRecord,
  term: ActiveTerm,
  semesterVariants: string[],
  now: Timestamp
): Promise<ArchiveOrgCounts> {
  const counts: ArchiveOrgCounts = {
    archivedFeesCount: 0,
    preservedFeesCount: 0,
    archivedFineItemsCount: 0,
    preservedFineItemsCount: 0,
  };

  const clearanceId = buildClearanceId(userId, oldOrg.id, term);
  const clearanceRef = adminDb.collection("clearanceStatus").doc(clearanceId);
  const clearanceSnap = await clearanceRef.get();
  const existingBlockingItems: Record<string, Record<string, unknown>> = clearanceSnap.exists
    ? { ...(clearanceSnap.data()?.blockingItems ?? {}) }
    : {};

  // Collect fee/fine IDs referenced by ANY pending payment proof for this user & org
  // (intentionally not filtered by term so multi-term bulk proofs whose top-level term
  // reflects an earlier semester are still detected).
  const pendingProofsSnap = await adminDb
    .collection("proofOfPayments")
    .where("userId", "==", userId)
    .where("orgId", "==", oldOrg.id)
    .where("status", "==", "pending")
    .get();

  const pendingRefIds = new Set<string>();
  for (const proofDoc of pendingProofsSnap.docs) {
    const pData = proofDoc.data();
    if (pData.referenceId) pendingRefIds.add(String(pData.referenceId));
    const metaItems = pData.metadata?.items;
    if (Array.isArray(metaItems)) {
      for (const item of metaItems) {
        if (item?.refId) pendingRefIds.add(String(item.refId));
      }
    }
  }

  let removedFeeAmount = 0;
  let removedFineAmount = 0;
  let remainingActiveItems = 0;
  const removedBlockingKeys: string[] = [];

  // 1. Archive purely unpaid current-term fees
  const oldFeesSnap = await adminDb
    .collection("fees")
    .where("userId", "==", userId)
    .where("orgId", "==", oldOrg.id)
    .where("academicYear", "==", term.AY)
    .where("semester", "==", term.semester)
    .where("isArchived", "==", false)
    .get();

  if (!oldFeesSnap.empty) {
    const batch = adminDb.batch();
    let batchOps = 0;
    const feeItemDecrements = new Map<string, number>();

    for (const feeDoc of oldFeesSnap.docs) {
      const fee = feeDoc.data();
      const isUnpaid = fee.status === "unpaid" && Number(fee.paidAmount ?? 0) === 0;

      let hasPendingHistory = false;
      if (isUnpaid && !pendingRefIds.has(feeDoc.id) && !existingBlockingItems[feeDoc.id]?.pendingReview) {
        const pendingHistSnap = await feeDoc.ref
          .collection("paymentHistory")
          .where("status", "==", "pending")
          .limit(1)
          .get();
        hasPendingHistory = !pendingHistSnap.empty;
      }

      const isPendingReview =
        pendingRefIds.has(feeDoc.id) ||
        Boolean(existingBlockingItems[feeDoc.id]?.pendingReview) ||
        hasPendingHistory;

      if (isUnpaid && !isPendingReview) {
        batch.update(feeDoc.ref, {
          isArchived: true,
          archivedReason: "org_transfer",
          updatedAt: now,
        });
        batchOps++;
        removedFeeAmount += Number(fee.balance ?? fee.amount ?? 0);
        removedBlockingKeys.push(feeDoc.id);
        counts.archivedFeesCount++;

        if (fee.feeItemId) {
          const fid = String(fee.feeItemId);
          feeItemDecrements.set(fid, (feeItemDecrements.get(fid) ?? 0) + 1);
        }
      } else {
        remainingActiveItems++;
        counts.preservedFeesCount++;
      }
    }

    for (const [feeItemId, count] of feeItemDecrements) {
      const feeItemRef = adminDb.collection("feeItems").doc(feeItemId);
      const feeItemSnap = await feeItemRef.get();
      if (feeItemSnap.exists) {
        batch.update(feeItemRef, {
          totalStudents: FieldValue.increment(-count),
          updatedAt: now,
        });
        batchOps++;
      }
    }

    if (batchOps > 0) {
      await batch.commit();
    }
  }

  // 2. Archive purely unpaid current-term fines & fineItems
  const oldFinesSnap = await adminDb
    .collection("fines")
    .where("userId", "==", userId)
    .where("orgId", "==", oldOrg.id)
    .where("academicYear", "==", term.AY)
    .where("semester", "in", semesterVariants)
    .get();

  for (const fineDoc of oldFinesSnap.docs) {
    const fineData = fineDoc.data();
    if (fineData.isArchived === true || fineData.metadata?.isArchived === true) continue;

    // Fetch all fineItems and filter in memory (matches student-dues/route.ts) so
    // legacy fineItems without a top-level `isArchived` field are not silently skipped.
    const fineItemsSnap = await fineDoc.ref.collection("fineItems").get();

    const batch = adminDb.batch();
    let fineDocRemovedAmount = 0;
    let fineDocRemovedCount = 0;
    let fineDocPreservedCount = 0;

    for (const itemDoc of fineItemsSnap.docs) {
      const item = itemDoc.data();
      if (item.isArchived === true || item.metadata?.isArchived === true) continue;

      const isArchivable =
        !item.isPaid &&
        !item.isPending &&
        !item.isWaived &&
        !pendingRefIds.has(itemDoc.id) &&
        !Boolean(existingBlockingItems[itemDoc.id]?.pendingReview);

      if (isArchivable) {
        batch.update(itemDoc.ref, {
          isArchived: true,
          archivedReason: "org_transfer",
          "metadata.isArchived": true,
          "metadata.updatedAt": now,
        });
        fineDocRemovedAmount += Number(item.amount ?? 0);
        fineDocRemovedCount++;
        removedBlockingKeys.push(itemDoc.id);
        counts.archivedFineItemsCount++;
      } else {
        fineDocPreservedCount++;
        remainingActiveItems++;
        counts.preservedFineItemsCount++;
      }
    }

    const paidAmount = Number(fineData.paidAmount ?? 0);
    const newBalance = Math.max(0, Number(fineData.balance ?? 0) - fineDocRemovedAmount);
    const newAccumulated = Math.max(
      0,
      Number(fineData.accumulatedAmount ?? 0) - fineDocRemovedAmount
    );
    const newCount = Math.max(0, Number(fineData.fineItemsCount ?? 0) - fineDocRemovedCount);

    if (fineDocPreservedCount === 0 && paidAmount === 0) {
      batch.update(fineDoc.ref, {
        accumulatedAmount: newAccumulated,
        balance: newBalance,
        fineItemsCount: newCount,
        isArchived: true,
        "metadata.isArchived": true,
        "metadata.updatedAt": now,
        archivedReason: "org_transfer",
      });
    } else if (fineDocRemovedCount > 0) {
      batch.update(fineDoc.ref, {
        accumulatedAmount: newAccumulated,
        balance: newBalance,
        fineItemsCount: newCount,
        status: newBalance <= 0 && paidAmount > 0 ? "paid" : "unpaid",
        "metadata.updatedAt": now,
      });
    }

    if (fineDocRemovedCount > 0 || (fineDocPreservedCount === 0 && paidAmount === 0)) {
      await batch.commit();
    }
    removedFineAmount += fineDocRemovedAmount;
  }

  // 3. Archive or recalculate current-term clearanceStatus & stats
  let decrementStudentCount = 0;
  if (clearanceSnap.exists && clearanceSnap.data()?.isArchived !== true) {
    if (remainingActiveItems === 0) {
      await clearanceRef.update({
        isArchived: true,
        archivedReason: "org_transfer",
        updatedAt: now,
      });
      decrementStudentCount = -1;
    } else {
      const updatedBlocking = { ...existingBlockingItems };
      const clearanceUpdates: Record<string, unknown> = { updatedAt: now };
      for (const key of removedBlockingKeys) {
        delete updatedBlocking[key];
        clearanceUpdates[`blockingItems.${key}`] = FieldValue.delete();
      }
      const nextStatus = computeClearanceStatusFromBlockingItems(updatedBlocking);
      clearanceUpdates.status = nextStatus;
      clearanceUpdates.clearanceDate = nextStatus === "cleared" ? now : null;
      await clearanceRef.update(clearanceUpdates);
    }
  }

  await adjustOrgStats(
    adminDb,
    term,
    oldOrg.id,
    {
      totalStudents: decrementStudentCount,
      totalFees: -removedFeeAmount,
      totalUnpaidFees: -removedFeeAmount,
      totalFines: -removedFineAmount,
      totalUnpaidFines: -removedFineAmount,
    },
    false
  );

  return counts;
}
