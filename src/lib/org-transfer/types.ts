export interface OrgRecord {
  id: string;
  name?: string;
  shortName?: string;
  accessLevel: number;
  programId?: string | null;
  facultyId?: string | null;
  subscribed?: boolean;
  isArchived?: boolean;
}

export interface OrgTransferSyncParams {
  userId: string;
  studentId: string;
  firstName: string;
  lastName: string;
  oldProgramId: string;
  oldFacultyId: string;
  newProgramId: string;
  newFacultyId: string;
  issuerName?: string;
}

export interface OrgTransferSyncResult {
  synced: boolean;
  reason?: string;
  activeTerm: { AY: string; semester: string } | null;
  removedOrgIds: string[];
  addedOrgIds: string[];
  archivedFeesCount: number;
  preservedFeesCount: number;
  archivedFineItemsCount: number;
  preservedFineItemsCount: number;
  assignedFeesCount: number;
  assignedFineItemsCount: number;
  skippedAttendedEventsCount: number;
}

export interface ActiveTerm {
  AY: string;
  semester: string;
}
