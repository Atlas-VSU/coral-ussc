import { Firestore, Timestamp } from "firebase-admin/firestore";
import {
  ActiveTerm,
  OrgRecord,
  OrgTransferSyncParams,
  OrgTransferSyncResult,
} from "./types";
import { computeOrgTransferDiff } from "./helpers";
import { archiveRemovedOrgPayables } from "./archive-old-org";
import { onboardAddedOrgPayables } from "./onboard-new-org";

export * from "./types";
export {
  buildClearanceId,
  resolveClearanceDueDate,
  orgMatchesStudent,
  computeOrgTransferDiff,
  computeEventFineDecision,
} from "./helpers";

/**
 * Synchronizes current-term payables (fees, fines, clearanceStatus, stats)
 * when a student transfers across programs/faculties.
 *
 * Strictly scoped to the active term/semester — past terms are never touched.
 */
export async function syncStudentOrgTransfer(
  adminDb: Firestore,
  params: OrgTransferSyncParams
): Promise<OrgTransferSyncResult> {
  const result: OrgTransferSyncResult = {
    synced: false,
    activeTerm: null,
    removedOrgIds: [],
    addedOrgIds: [],
    archivedFeesCount: 0,
    preservedFeesCount: 0,
    archivedFineItemsCount: 0,
    preservedFineItemsCount: 0,
    assignedFeesCount: 0,
    assignedFineItemsCount: 0,
    skippedAttendedEventsCount: 0,
  };

  if (
    params.oldProgramId === params.newProgramId &&
    params.oldFacultyId === params.newFacultyId
  ) {
    return { ...result, reason: "no_program_or_faculty_change" };
  }

  const termSnap = await adminDb
    .collection("terms")
    .where("isActive", "==", true)
    .where("isDeleted", "==", false)
    .limit(1)
    .get();

  if (termSnap.empty) {
    console.warn("[syncStudentOrgTransfer] No active term found — skipping payables sync.");
    return { ...result, reason: "no_active_term" };
  }

  const termData = termSnap.docs[0].data();
  const term: ActiveTerm = {
    AY: String(termData.AY ?? ""),
    semester: String(termData.semester ?? ""),
  };
  result.activeTerm = term;

  if (!term.AY || !term.semester) {
    return { ...result, reason: "invalid_active_term" };
  }

  const orgsSnap = await adminDb
    .collection("organizations")
    .where("isArchived", "==", false)
    .get();

  const orgs: OrgRecord[] = orgsSnap.docs.map((d) => ({
    id: d.id,
    name: d.data().name,
    shortName: d.data().shortName,
    accessLevel: Number(d.data().accessLevel ?? 0),
    programId: d.data().programId ?? null,
    facultyId: d.data().facultyId ?? null,
    subscribed: Boolean(d.data().subscribed),
    isArchived: Boolean(d.data().isArchived),
  }));

  const { removedOrgs, addedOrgs } = computeOrgTransferDiff(
    orgs,
    params.oldProgramId,
    params.oldFacultyId,
    params.newProgramId,
    params.newFacultyId
  );

  result.removedOrgIds = removedOrgs.map((o) => o.id);
  result.addedOrgIds = addedOrgs.map((o) => o.id);

  if (removedOrgs.length === 0 && addedOrgs.length === 0) {
    return { ...result, synced: true, reason: "same_organizations" };
  }

  const now = Timestamp.now();
  const semesterVariants = Array.from(
    new Set([term.semester, `${term.semester} Semester`])
  );

  for (const oldOrg of removedOrgs) {
    const counts = await archiveRemovedOrgPayables(
      adminDb,
      params.userId,
      oldOrg,
      term,
      semesterVariants,
      now
    );
    result.archivedFeesCount += counts.archivedFeesCount;
    result.preservedFeesCount += counts.preservedFeesCount;
    result.archivedFineItemsCount += counts.archivedFineItemsCount;
    result.preservedFineItemsCount += counts.preservedFineItemsCount;
  }

  for (const newOrg of addedOrgs) {
    const counts = await onboardAddedOrgPayables(
      adminDb,
      params,
      newOrg,
      term,
      semesterVariants,
      now
    );
    result.assignedFeesCount += counts.assignedFeesCount;
    result.assignedFineItemsCount += counts.assignedFineItemsCount;
    result.skippedAttendedEventsCount += counts.skippedAttendedEventsCount;
  }

  return { ...result, synced: true };
}
