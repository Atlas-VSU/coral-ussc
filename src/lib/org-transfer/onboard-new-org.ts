import { FieldValue, Firestore, Timestamp } from "firebase-admin/firestore";
import { ActiveTerm, OrgRecord, OrgTransferSyncParams } from "./types";
import {
  adjustOrgStats,
  buildClearanceId,
  computeClearanceStatusFromBlockingItems,
  resolveClearanceDueDate,
} from "./helpers";
import { backfillOrgFinesAttendanceAware } from "./onboard-fines";

export interface OnboardOrgCounts {
  assignedFeesCount: number;
  assignedFineItemsCount: number;
  skippedAttendedEventsCount: number;
}

/**
 * Onboards a student into a newly matched organization for the active term:
 * creates/reactivates clearanceStatus, backfills active feeItems idempotently,
 * and delegates attendance-aware fine backfill to `backfillOrgFinesAttendanceAware`.
 */
export async function onboardAddedOrgPayables(
  adminDb: Firestore,
  params: OrgTransferSyncParams,
  newOrg: OrgRecord,
  term: ActiveTerm,
  semesterVariants: string[],
  now: Timestamp
): Promise<OnboardOrgCounts> {
  const counts: OnboardOrgCounts = {
    assignedFeesCount: 0,
    assignedFineItemsCount: 0,
    skippedAttendedEventsCount: 0,
  };

  const userName = `${params.firstName} ${params.lastName}`.trim();
  const clearanceId = buildClearanceId(params.userId, newOrg.id, term);
  const clearanceRef = adminDb.collection("clearanceStatus").doc(clearanceId);
  const clearanceSnap = await clearanceRef.get();

  let incrementStudentCount = 0;
  let currentBlockingItems: Record<string, Record<string, unknown>> = {};

  if (!clearanceSnap.exists) {
    await clearanceRef.set({
      id: clearanceId,
      orgId: newOrg.id,
      userId: params.userId,
      userName,
      studentId: params.studentId || "N/A",
      academicYear: term.AY,
      semester: term.semester,
      status: "cleared",
      visibility: "public",
      blockingItems: {},
      clearanceDate: null,
      lastCalculatedAt: now,
      startDate: now,
      dueDate: resolveClearanceDueDate(),
      createdAt: now,
      updatedAt: now,
      isArchived: false,
    });
    incrementStudentCount = 1;
  } else {
    const existingData = clearanceSnap.data()!;
    currentBlockingItems = { ...(existingData.blockingItems ?? {}) };
    if (existingData.isArchived === true) {
      await clearanceRef.update({
        isArchived: false,
        archivedReason: FieldValue.delete(),
        userName,
        updatedAt: now,
      });
      incrementStudentCount = 1;
    } else if (existingData.userName !== userName) {
      await clearanceRef.update({ userName, updatedAt: now });
    }
  }

  // 1. Idempotent active-term fee backfill
  const [feeItemsSnap, existingFeesSnap] = await Promise.all([
    adminDb
      .collection("feeItems")
      .where("orgId", "==", newOrg.id)
      .where("isArchived", "==", false)
      .where("academicYear", "==", term.AY)
      .where("semester", "==", term.semester)
      .get(),
    adminDb
      .collection("fees")
      .where("userId", "==", params.userId)
      .where("orgId", "==", newOrg.id)
      .where("academicYear", "==", term.AY)
      .where("semester", "==", term.semester)
      .where("isArchived", "==", false)
      .get(),
  ]);

  const existingFeeItemIds = new Set(
    existingFeesSnap.docs.map((d) => String(d.data().feeItemId ?? "")).filter(Boolean)
  );

  let addedFeeAmount = 0;
  const newFeeBlockingItems: Record<string, Record<string, unknown>> = {};
  const missingFeeItems = feeItemsSnap.docs.filter((d) => !existingFeeItemIds.has(d.id));

  if (missingFeeItems.length > 0) {
    const batch = adminDb.batch();
    for (const feeItemDoc of missingFeeItems) {
      const feeItem = feeItemDoc.data();
      const amount = Number(feeItem.amount ?? 0);
      const feeDocRef = adminDb.collection("fees").doc();

      batch.set(feeDocRef, {
        orgId: newOrg.id,
        userId: params.userId,
        userName,
        studentId: params.studentId,
        feeItemId: feeItemDoc.id,
        feeType: feeItem.feeType,
        title: feeItem.title,
        amount,
        paidAmount: 0,
        balance: amount,
        status: "unpaid",
        academicYear: feeItem.academicYear ?? term.AY,
        semester: feeItem.semester ?? term.semester,
        description: feeItem.description ?? "",
        eventId: feeItem.eventId ?? null,
        dueDate: feeItem.dueDate ?? null,
        isRequiredForClearance: Boolean(feeItem.isRequiredForClearance),
        createdBy: newOrg.id,
        createdAt: now,
        updatedAt: now,
        isArchived: false,
      });

      batch.update(feeItemDoc.ref, {
        totalStudents: FieldValue.increment(1),
        updatedAt: now,
      });

      if (feeItem.isRequiredForClearance) {
        const blockingEntry = {
          type: "fees",
          referenceId: feeDocRef.id,
          title: feeItem.title,
          balance: amount,
          status: "unpaid",
          paymentHistory: [],
          pendingReview: false,
          isRequiredForClearance: Boolean(feeItem.isRequiredForClearance),
          academicYear: feeItem.academicYear ?? term.AY,
          semester: feeItem.semester ?? term.semester,
        };
        newFeeBlockingItems[feeDocRef.id] = blockingEntry;
        currentBlockingItems[feeDocRef.id] = blockingEntry;
      }

      addedFeeAmount += amount;
      counts.assignedFeesCount++;
    }

    if (Object.keys(newFeeBlockingItems).length > 0) {
      batch.set(
        clearanceRef,
        { blockingItems: newFeeBlockingItems, updatedAt: now },
        { merge: true }
      );
    }

    await batch.commit();
  }

  // 2. Attendance-aware active-term fine backfill
  const finesResult = await backfillOrgFinesAttendanceAware(
    adminDb,
    params,
    newOrg,
    term,
    semesterVariants,
    now,
    clearanceRef,
    currentBlockingItems
  );
  counts.assignedFineItemsCount += finesResult.assignedFineItemsCount;
  counts.skippedAttendedEventsCount += finesResult.skippedAttendedEventsCount;

  // 3. Recalculate clearanceStatus & update stats
  const finalStatus = computeClearanceStatusFromBlockingItems(currentBlockingItems);
  await clearanceRef.update({
    status: finalStatus,
    clearanceDate: finalStatus === "cleared" ? now : null,
    lastCalculatedAt: now,
    updatedAt: now,
  });

  await adjustOrgStats(
    adminDb,
    term,
    newOrg.id,
    {
      totalStudents: incrementStudentCount,
      totalFees: addedFeeAmount,
      totalUnpaidFees: addedFeeAmount,
      totalFines: finesResult.addedFineAmount,
      totalUnpaidFines: finesResult.addedFineAmount,
    },
    true
  );

  return counts;
}
