import { FieldValue, Firestore, Timestamp } from "firebase-admin/firestore";
import { ActiveTerm, OrgRecord, OrgTransferSyncParams } from "./types";
import { computeEventFineDecision } from "./helpers";

export interface OnboardFinesResult {
  addedFineAmount: number;
  assignedFineItemsCount: number;
  skippedAttendedEventsCount: number;
}

/**
 * Attendance-aware active-term fine backfill for a newly joined organization.
 * Checks `eventAttendees` so students who were already marked `present`
 * (e.g. with a "registered in different faculty" remark) are never fined.
 */
export async function backfillOrgFinesAttendanceAware(
  adminDb: Firestore,
  params: OrgTransferSyncParams,
  newOrg: OrgRecord,
  term: ActiveTerm,
  semesterVariants: string[],
  now: Timestamp,
  clearanceRef: FirebaseFirestore.DocumentReference,
  currentBlockingItems: Record<string, Record<string, unknown>>
): Promise<OnboardFinesResult> {
  const result: OnboardFinesResult = {
    addedFineAmount: 0,
    assignedFineItemsCount: 0,
    skippedAttendedEventsCount: 0,
  };

  const eventsSnap = await adminDb
    .collection("events")
    .where("finesGenerated", "==", true)
    .where("isDeleted", "==", false)
    .where("orgId", "==", newOrg.id)
    .where("academicYear", "==", term.AY)
    .where("semester", "==", term.semester)
    .get();

  if (eventsSnap.empty) return result;

  const existingFinesSnap = await adminDb
    .collection("fines")
    .where("userId", "==", params.userId)
    .where("orgId", "==", newOrg.id)
    .where("academicYear", "==", term.AY)
    .where("semester", "in", semesterVariants)
    .get();

  const existingFineDoc =
    existingFinesSnap.docs.find(
      (d) => d.data().isArchived !== true && d.data().metadata?.isArchived !== true
    ) ??
    existingFinesSnap.docs[0] ??
    null;

  const alreadyFinedEventIds = new Set<string>();
  if (existingFineDoc) {
    const existingItemsSnap = await existingFineDoc.ref.collection("fineItems").get();
    for (const itemDoc of existingItemsSnap.docs) {
      const itemData = itemDoc.data();
      if (itemData.isArchived === true || itemData.metadata?.isArchived === true) continue;
      if (itemData.eventId) {
        alreadyFinedEventIds.add(String(itemData.eventId));
      }
    }
  }

  const fineTypeCache = new Map<
    string,
    { id: string; name: string; defaultAmount: number; requiresTimeOut: boolean } | null
  >();

  const pendingFineItems: Array<{
    eventId: string;
    eventName: string;
    eventDate: Timestamp;
    fineTypeId: string;
    fineTypeName: string;
    amount: number;
    reason: string;
  }> = [];

  for (const eventDoc of eventsSnap.docs) {
    if (alreadyFinedEventIds.has(eventDoc.id)) continue;
    const event = eventDoc.data();
    const eventName = String(event.name ?? "Unknown Event");
    const fineTypeId = String(event.fineTypeId ?? "");
    if (!fineTypeId) continue;

    if (!fineTypeCache.has(fineTypeId)) {
      const ftSnap = await adminDb.collection("fineTypes").doc(fineTypeId).get();
      if (ftSnap.exists) {
        const ft = ftSnap.data()!;
        fineTypeCache.set(fineTypeId, {
          id: ftSnap.id,
          name: String(ft.name ?? "Event Fine"),
          defaultAmount: Number(ft.defaultAmount ?? 0),
          requiresTimeOut: Boolean(ft.requiresTimeOut),
        });
      } else {
        fineTypeCache.set(fineTypeId, null);
      }
    }

    const fineType = fineTypeCache.get(fineTypeId);
    if (!fineType) continue;

    const attSnap = await adminDb
      .collection("eventAttendees")
      .where("eventId", "==", eventDoc.id)
      .where("userId", "==", params.studentId)
      .limit(1)
      .get();

    const attendanceStatus = attSnap.empty
      ? null
      : String(attSnap.docs[0].data().status ?? "");

    const decision = computeEventFineDecision(attendanceStatus, fineType, eventName);
    if (!decision) {
      result.skippedAttendedEventsCount++;
      continue;
    }

    const eventDate =
      event.date && typeof event.date.toDate === "function" ? event.date : now;

    pendingFineItems.push({
      eventId: eventDoc.id,
      eventName,
      eventDate,
      fineTypeId: fineType.id,
      fineTypeName: fineType.name,
      amount: decision.amount,
      reason: decision.reason,
    });
  }

  if (pendingFineItems.length === 0) return result;

  const userName = `${params.firstName} ${params.lastName}`.trim();
  let fineDocRef = existingFineDoc?.ref;
  let nextItemNumber = 1;
  let needsFirstIssuedAt = true;

  if (!fineDocRef) {
    fineDocRef = adminDb.collection("fines").doc();
    await fineDocRef.set({
      id: fineDocRef.id,
      orgId: newOrg.id,
      userId: params.userId,
      studentId: params.studentId,
      userName,
      academicYear: term.AY,
      semester: term.semester,
      accumulatedAmount: 0,
      paidAmount: 0,
      balance: 0,
      status: "unpaid",
      fineItemsCount: 0,
      firstFineIssuedAt: null,
      lastFineIssuedAt: null,
      dueDate: null,
      waivedAmount: null,
      waivedBy: null,
      waivedReason: null,
      waivedAt: null,
      remarks: null,
      reason: "",
      metadata: { createdAt: now, updatedAt: now, isArchived: false },
    });
  } else {
    const existingFineData = existingFineDoc!.data();
    nextItemNumber = Number(existingFineData.fineItemsCount ?? 0) + 1;
    needsFirstIssuedAt = !existingFineData.firstFineIssuedAt;
    if (existingFineData.isArchived === true || existingFineData.metadata?.isArchived === true) {
      await fineDocRef.update({
        isArchived: false,
        "metadata.isArchived": false,
        "metadata.updatedAt": now,
        archivedReason: FieldValue.delete(),
        userName,
      });
    }
  }

  const parentFineId = fineDocRef.id;
  const issuerName = params.issuerName ?? "System (Org Transfer)";
  const batch = adminDb.batch();
  const newFineBlockingItems: Record<string, Record<string, unknown>> = {};

  for (const item of pendingFineItems) {
    const fineItemRef = fineDocRef.collection("fineItems").doc();
    batch.set(fineItemRef, {
      itemNumber: nextItemNumber,
      fineTypeId: item.fineTypeId,
      fineTypeName: item.fineTypeName,
      eventId: item.eventId,
      eventName: item.eventName,
      eventDate: item.eventDate,
      amount: item.amount,
      reason: item.reason,
      issuedBy: issuerName,
      issuedAt: now,
      isWaived: false,
      waivedBy: null,
      waivedReason: null,
      waivedAt: null,
      appealNotes: null,
      appealedAt: null,
      appealStatus: null,
      appealResolvedAt: null,
      appealResolvedBy: null,
      metadata: { createdAt: now, updatedAt: now, isArchived: false },
      isPaid: false,
      isArchived: false,
      isPending: false,
      academicYear: term.AY,
      semester: term.semester,
      parentFineId,
      userId: params.userId,
      studentId: params.studentId,
      userName,
      orgId: newOrg.id,
    });

    const blockingEntry = {
      type: "fines",
      referenceId: fineItemRef.id,
      parentFineId,
      title: item.eventName,
      balance: item.amount,
      status: "unpaid",
      pendingReview: false,
      isRequiredForClearance: true,
    };
    newFineBlockingItems[fineItemRef.id] = blockingEntry;
    currentBlockingItems[fineItemRef.id] = blockingEntry;

    result.addedFineAmount += item.amount;
    nextItemNumber++;
    result.assignedFineItemsCount++;
  }

  const parentFineUpdate: Record<string, unknown> = {
    accumulatedAmount: FieldValue.increment(result.addedFineAmount),
    balance: FieldValue.increment(result.addedFineAmount),
    fineItemsCount: FieldValue.increment(pendingFineItems.length),
    status: "unpaid",
    lastFineIssuedAt: now,
    "metadata.updatedAt": now,
  };
  if (needsFirstIssuedAt) {
    parentFineUpdate.firstFineIssuedAt = now;
  }
  batch.update(fineDocRef, parentFineUpdate);
  batch.set(
    clearanceRef,
    { blockingItems: newFineBlockingItems, updatedAt: now },
    { merge: true }
  );
  await batch.commit();

  return result;
}
