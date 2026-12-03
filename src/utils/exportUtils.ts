import { ClearanceStatus } from "@/features/organization/clearance/types";
import { PaymentType } from "@/constants/types";
import { collection, query, where, documentId, getDocs, DocumentData } from "firebase/firestore";
import { db } from "@/firebase/firebase.config";
import { batchGetPrograms } from "@/firebase/programBatch";
import { getFaculties } from "@/firebase/faculties";
import { Program, Faculty } from "@/features/organization/members/types";

/** Wraps a cell value in double quotes, escaping any existing quotes. */
function csvCell(value: string | number | boolean): string {
  const str = String(value ?? "").replace(/"/g, '""');
  return `"${str}"`;
}

/**
 * Batch-fetches documents from `collectionName` by their IDs (chunked to 30 per query).
 * Returns a map of id → document data.
 */
async function batchFetchByIds(
  collectionName: string,
  ids: string[]
): Promise<Map<string, DocumentData>> {
  const result = new Map<string, DocumentData>();
  if (ids.length === 0) return result;

  const CHUNK = 30;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    try {
      const snap = await getDocs(
        query(collection(db, collectionName), where(documentId(), "in", chunk))
      );
      snap.docs.forEach((d) => result.set(d.id, d.data()));
    } catch (err) {
      console.error(`Error fetching ${collectionName} for export:`, err);
    }
  }
  return result;
}

/**
 * Converts an array of ClearanceStatus records to a RFC 4180-compliant CSV string
 * with refined formatting and requested columns:
 *   STUDENT ID | NAME | PROGRAM | FACULTY | MEM. FEE | FINE | STATUS
 *
 * MEM. FEE: total original fee amount charged to the student (always > 0 if fees exist),
 *   regardless of whether the student has already paid.
 * FINE: total fine amount charged (0 if no fines assigned).
 *
 * Amounts are sourced from the actual `fees`/`fineItems` Firestore documents, which
 * always retain the original `amount` field even after `balance` is zeroed out on payment.
 *
 * Triggers a browser download.
 */
export async function exportClearanceToCSV(
  records: ClearanceStatus[],
  filename = "clearance-export.csv"
): Promise<void> {
  const headers = [
    "STUDENT ID",
    "NAME",
    "PROGRAM",
    "FACULTY",
    "MEM. FEE",
    "FINE",
    "STATUS",
  ];

  // 1. Fetch user data for all records to resolve programId and facultyId
  const userIds = Array.from(new Set(records.map((r) => r.userId).filter(Boolean)));
  const userMap = await batchFetchByIds("users", userIds);

  // 2. Collect unique program IDs and fetch programs/faculties
  const programIds = new Set<string>();
  userMap.forEach((u) => { if (u.programId) programIds.add(u.programId); });

  let programsMap: Record<string, Program> = {};
  if (programIds.size > 0) {
    try {
      programsMap = await batchGetPrograms(Array.from(programIds));
    } catch (err) {
      console.error("Error fetching programs for clearance export:", err);
    }
  }

  const facultyMap = new Map<string, Faculty>();
  try {
    const faculties = await getFaculties();
    if (faculties) {
      (faculties as Faculty[]).forEach((fac) => facultyMap.set(fac.id, fac));
    }
  } catch (err) {
    console.error("Error fetching faculties for clearance export:", err);
  }

  // 3. Collect all blocking item referenceIds, split by type.
  //    The `fees` collection documents preserve the original `amount` even after payment.
  //    The `fines` collection documents (`StudentFines`) store `accumulatedAmount` for the semester.
  const feeRefIds = new Set<string>();
  const parentFineIds = new Set<string>();

  records.forEach((c) => {
    Object.values(c.blockingItems ?? {}).forEach((item) => {
      if (item.type === PaymentType.FEES) {
        if (item.referenceId) feeRefIds.add(item.referenceId);
      } else if (item.type === PaymentType.FINES) {
        if (item.parentFineId) parentFineIds.add(item.parentFineId);
        if (item.referenceId) parentFineIds.add(item.referenceId);
      }
    });
  });

  // Batch-fetch source documents that have authoritative fee/fine totals
  const [feesDocMap, finesDocMap] = await Promise.all([
    batchFetchByIds("fees", Array.from(feeRefIds)),
    batchFetchByIds("fines", Array.from(parentFineIds)),
  ]);

  // Create a fallback map of userId -> accumulatedAmount from fetched fines docs
  const finesByUserIdMap = new Map<string, number>();
  finesDocMap.forEach((docData) => {
    if (docData.userId && typeof docData.accumulatedAmount === "number") {
      finesByUserIdMap.set(docData.userId, docData.accumulatedAmount);
    }
  });

  // 4. Map records to rows
  const rows = records.map((c) => {
    const user = userMap.get(c.userId);
    const programId = user?.programId;
    const program = programId ? programsMap[programId] : undefined;

    const facultyId = user?.facultyId || program?.facultyId;
    const faculty = facultyId ? facultyMap.get(facultyId) : undefined;

    const studentId = c.studentId || user?.studentId || "N/A";
    const name =
      c.userName ||
      (user ? `${user.firstName || ""} ${user.lastName || ""}`.trim() : "N/A");
    const programName =
      program?.acronym || program?.shortName || program?.code || program?.name || "N/A";
    const facultyName =
      faculty?.acronym || faculty?.code || faculty?.name || "N/A";

    const items = Object.values(c.blockingItems ?? {});

    const memFeeTotal = items
      .filter((item) => item.type === PaymentType.FEES)
      .reduce((sum, item) => {
        const sourceDoc = feesDocMap.get(item.referenceId);
        return sum + (sourceDoc?.amount ?? item.balance ?? 0);
      }, 0);

    const fineItems = items.filter((item) => item.type === PaymentType.FINES);
    let fineTotal = 0;

    if (fineItems.length > 0) {
      let fineDoc: DocumentData | undefined;
      for (const item of fineItems) {
        if (item.parentFineId && finesDocMap.has(item.parentFineId)) {
          fineDoc = finesDocMap.get(item.parentFineId);
          break;
        }
        if (item.referenceId && finesDocMap.has(item.referenceId)) {
          fineDoc = finesDocMap.get(item.referenceId);
          break;
        }
      }

      if (fineDoc && typeof fineDoc.accumulatedAmount === "number") {
        fineTotal = fineDoc.accumulatedAmount;
      } else if (finesByUserIdMap.has(c.userId)) {
        fineTotal = finesByUserIdMap.get(c.userId)!;
      } else {
        fineTotal = fineItems.reduce((sum, item) => sum + (item.balance ?? 0), 0);
      }
    } else if (finesByUserIdMap.has(c.userId)) {
      fineTotal = finesByUserIdMap.get(c.userId)!;
    }

    // Plain numeric values — no peso sign
    const formattedMemFee = memFeeTotal > 0 ? memFeeTotal.toLocaleString() : "0";
    const formattedFine = fineTotal > 0 ? fineTotal.toLocaleString() : "0";

    const statusDisplay =
      c.status === "cleared" || c.status === "pending"
        ? "Cleared"
        : "Uncleared";

    return [
      csvCell(studentId),
      csvCell(name),
      csvCell(programName),
      csvCell(facultyName),
      csvCell(formattedMemFee),
      csvCell(formattedFine),
      csvCell(statusDisplay),
    ].join(",");
  });

  const csvContent = [headers.map(csvCell).join(","), ...rows].join("\r\n");
  triggerCsvDownload(csvContent, filename);
}

/** Triggers a UTF-8 BOM browser download for a CSV string. */
function triggerCsvDownload(csvContent: string, filename: string): void {
  const blob = new Blob(["\uFEFF" + csvContent], {
    type: "text/csv;charset=utf-8;",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", filename);
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function formatClearanceDate(record: ClearanceStatus): string {
  const ts = record.clearanceDate ?? record.updatedAt;
  if (!ts) return "N/A";
  const date = typeof ts.toDate === "function" ? ts.toDate() : new Date(String(ts));
  if (Number.isNaN(date.getTime())) return "N/A";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Exports a supplementary CSV of past-term clearance records that have been
 * cleared (late settlements / lifted deficiencies). Includes the settled term,
 * current enrollment status, and cleared date so registrars can lift holds
 * without mixing non-enrolled students into the active semester's roster.
 */
export async function exportPastTermClearanceToCSV(
  records: ClearanceStatus[],
  filename = "past-term-clearances-cleared.csv"
): Promise<void> {
  const headers = [
    "STUDENT ID",
    "NAME",
    "PROGRAM",
    "FACULTY",
    "TERM SETTLED",
    "ENROLLMENT STATUS",
    "MEM. FEE",
    "FINE",
    "STATUS",
    "CLEARED DATE",
  ];

  const userIds = Array.from(new Set(records.map((r) => r.userId).filter(Boolean)));
  const userMap = await batchFetchByIds("users", userIds);

  const programIds = new Set<string>();
  userMap.forEach((u) => { if (u.programId) programIds.add(u.programId); });

  let programsMap: Record<string, Program> = {};
  if (programIds.size > 0) {
    try {
      programsMap = await batchGetPrograms(Array.from(programIds));
    } catch (err) {
      console.error("Error fetching programs for past-term clearance export:", err);
    }
  }

  const facultyMap = new Map<string, Faculty>();
  try {
    const faculties = await getFaculties();
    if (faculties) {
      (faculties as Faculty[]).forEach((fac) => facultyMap.set(fac.id, fac));
    }
  } catch (err) {
    console.error("Error fetching faculties for past-term clearance export:", err);
  }

  const feeRefIds = new Set<string>();
  const parentFineIds = new Set<string>();

  records.forEach((c) => {
    Object.values(c.blockingItems ?? {}).forEach((item) => {
      if (item.type === PaymentType.FEES) {
        if (item.referenceId) feeRefIds.add(item.referenceId);
      } else if (item.type === PaymentType.FINES) {
        if (item.parentFineId) parentFineIds.add(item.parentFineId);
        if (item.referenceId) parentFineIds.add(item.referenceId);
      }
    });
  });

  const [feesDocMap, finesDocMap] = await Promise.all([
    batchFetchByIds("fees", Array.from(feeRefIds)),
    batchFetchByIds("fines", Array.from(parentFineIds)),
  ]);

  const rows = records.map((c) => {
    const user = userMap.get(c.userId);
    const programId = user?.programId;
    const program = programId ? programsMap[programId] : undefined;

    const facultyId = user?.facultyId || program?.facultyId;
    const faculty = facultyId ? facultyMap.get(facultyId) : undefined;

    const studentId = c.studentId || user?.studentId || "N/A";
    const name =
      c.userName ||
      (user ? `${user.firstName || ""} ${user.lastName || ""}`.trim() : "N/A");
    const programName =
      program?.acronym || program?.shortName || program?.code || program?.name || "N/A";
    const facultyName =
      faculty?.acronym || faculty?.code || faculty?.name || "N/A";
    const termSettled = `${c.semester} Semester · A.Y. ${c.academicYear}`;
    const enrollmentStatus = user?.isDeleted === true ? "Not Enrolled" : "Enrolled";

    const items = Object.values(c.blockingItems ?? {});

    const memFeeTotal = items
      .filter((item) => item.type === PaymentType.FEES)
      .reduce((sum, item) => {
        const sourceDoc = feesDocMap.get(item.referenceId);
        return sum + (sourceDoc?.amount ?? item.balance ?? 0);
      }, 0);

    const fineItems = items.filter((item) => item.type === PaymentType.FINES);
    let fineTotal = 0;

    if (fineItems.length > 0) {
      let fineDoc: DocumentData | undefined;
      for (const item of fineItems) {
        if (item.parentFineId && finesDocMap.has(item.parentFineId)) {
          fineDoc = finesDocMap.get(item.parentFineId);
          break;
        }
        if (item.referenceId && finesDocMap.has(item.referenceId)) {
          fineDoc = finesDocMap.get(item.referenceId);
          break;
        }
      }

      if (fineDoc && typeof fineDoc.accumulatedAmount === "number") {
        fineTotal = fineDoc.accumulatedAmount;
      } else {
        fineTotal = fineItems.reduce((sum, item) => sum + (item.balance ?? 0), 0);
      }
    }

    const formattedMemFee = memFeeTotal > 0 ? memFeeTotal.toLocaleString() : "0";
    const formattedFine = fineTotal > 0 ? fineTotal.toLocaleString() : "0";

    return [
      csvCell(studentId),
      csvCell(name),
      csvCell(programName),
      csvCell(facultyName),
      csvCell(termSettled),
      csvCell(enrollmentStatus),
      csvCell(formattedMemFee),
      csvCell(formattedFine),
      csvCell("Cleared"),
      csvCell(formatClearanceDate(c)),
    ].join(",");
  });

  const csvContent = [headers.map(csvCell).join(","), ...rows].join("\r\n");
  triggerCsvDownload(csvContent, filename);
}

