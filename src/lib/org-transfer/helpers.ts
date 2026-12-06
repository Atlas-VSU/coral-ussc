import { FieldValue, Firestore, Timestamp } from "firebase-admin/firestore";
import type { ActiveTerm, OrgRecord } from "./types";

const CLEARANCE_DEFAULT_DUE_DATE = new Date("2026-12-30");
const CLEARANCE_FALLBACK_WINDOW_DAYS = 120;

export function buildClearanceId(
  userId: string,
  orgId: string,
  term: ActiveTerm
): string {
  const termSuffix = `:${term.AY}-${term.semester}`.replace(/\s/g, "_");
  return `${userId}${orgId}${termSuffix}`;
}

export function resolveClearanceDueDate(): Timestamp {
  if (CLEARANCE_DEFAULT_DUE_DATE.getTime() > Date.now()) {
    return Timestamp.fromDate(CLEARANCE_DEFAULT_DUE_DATE);
  }
  return Timestamp.fromDate(
    new Date(Date.now() + CLEARANCE_FALLBACK_WINDOW_DAYS * 24 * 60 * 60 * 1000)
  );
}

export function orgMatchesStudent(
  org: OrgRecord,
  programId: string,
  facultyId: string
): boolean {
  if (!org.subscribed || org.isArchived) return false;
  if (org.accessLevel === 1) {
    return Boolean(org.programId && programId && org.programId === programId);
  }
  if (org.accessLevel === 2) {
    return Boolean(org.facultyId && facultyId && org.facultyId === facultyId);
  }
  if (org.accessLevel === 3) {
    return true;
  }
  return false;
}

export function computeOrgTransferDiff(
  orgs: OrgRecord[],
  oldProgramId: string,
  oldFacultyId: string,
  newProgramId: string,
  newFacultyId: string
): { removedOrgs: OrgRecord[]; addedOrgs: OrgRecord[] } {
  const removedOrgs: OrgRecord[] = [];
  const addedOrgs: OrgRecord[] = [];

  for (const org of orgs) {
    const matchedOld = orgMatchesStudent(org, oldProgramId, oldFacultyId);
    const matchedNew = orgMatchesStudent(org, newProgramId, newFacultyId);
    if (matchedOld && !matchedNew) {
      removedOrgs.push(org);
    } else if (!matchedOld && matchedNew) {
      addedOrgs.push(org);
    }
  }

  return { removedOrgs, addedOrgs };
}

export function computeEventFineDecision(
  attendanceStatus: string | null | undefined,
  fineType: { defaultAmount: number; requiresTimeOut?: boolean },
  eventName: string
): { amount: number; reason: string } | null {
  const normalizedStatus = (attendanceStatus ?? "").trim().toLowerCase();
  const baseAmount = Number(fineType.defaultAmount ?? 0);
  if (baseAmount <= 0) return null;

  if (normalizedStatus === "present") {
    return null;
  }

  if (normalizedStatus === "partially present") {
    if (fineType.requiresTimeOut) {
      return {
        amount: baseAmount,
        reason: `Fine for incomplete attendance in event ${eventName}`,
      };
    }
    return null;
  }

  const fullAmount = fineType.requiresTimeOut ? baseAmount * 2 : baseAmount;
  return {
    amount: fullAmount,
    reason: `Fine for being absent in event ${eventName}`,
  };
}

export function computeClearanceStatusFromBlockingItems(
  blockingItems: Record<string, Record<string, unknown>>
): "cleared" | "pending" | "not_cleared" {
  const items = Object.values(blockingItems || {});
  const hasUnpaidRequired = items.some(
    (item) =>
      (item.status === "unpaid" || Number(item.balance ?? 0) > 0) &&
      Boolean(item.isRequiredForClearance)
  );

  if (!hasUnpaidRequired) return "cleared";

  const hasPendingReview = items.some(
    (item) =>
      (item.status === "unpaid" || Number(item.balance ?? 0) > 0) &&
      Boolean(item.isRequiredForClearance) &&
      Boolean(item.pendingReview)
  );

  return hasPendingReview ? "pending" : "not_cleared";
}

export async function adjustOrgStats(
  adminDb: Firestore,
  term: ActiveTerm,
  orgId: string,
  deltas: {
    totalStudents?: number;
    totalFees?: number;
    totalUnpaidFees?: number;
    totalFines?: number;
    totalUnpaidFines?: number;
  },
  createIfMissing: boolean
): Promise<void> {
  const hasAnyDelta = Object.values(deltas).some((v) => typeof v === "number" && v !== 0);
  if (!hasAnyDelta) return;

  const statsId = `${term.AY}-${term.semester}-${orgId}`;
  const statsRef = adminDb.collection("stats").doc(statsId);
  const snap = await statsRef.get();

  if (!snap.exists) {
    if (!createIfMissing) return;
    await statsRef.set({
      id: statsId,
      orgId,
      totalStudents: Math.max(0, deltas.totalStudents ?? 0),
      totalFines: Math.max(0, deltas.totalFines ?? 0),
      totalFees: Math.max(0, deltas.totalFees ?? 0),
      totalCollectedFines: 0,
      totalCollectedFees: 0,
      totalUnpaidFines: Math.max(0, deltas.totalUnpaidFines ?? 0),
      totalUnpaidFees: Math.max(0, deltas.totalUnpaidFees ?? 0),
    });
    return;
  }

  const updatePayload: Record<string, unknown> = {};
  if (deltas.totalStudents) updatePayload.totalStudents = FieldValue.increment(deltas.totalStudents);
  if (deltas.totalFees) updatePayload.totalFees = FieldValue.increment(deltas.totalFees);
  if (deltas.totalUnpaidFees) updatePayload.totalUnpaidFees = FieldValue.increment(deltas.totalUnpaidFees);
  if (deltas.totalFines) updatePayload.totalFines = FieldValue.increment(deltas.totalFines);
  if (deltas.totalUnpaidFines) updatePayload.totalUnpaidFines = FieldValue.increment(deltas.totalUnpaidFines);

  if (Object.keys(updatePayload).length > 0) {
    await statsRef.update(updatePayload);
  }
}
