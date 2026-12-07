import { cookies } from "next/headers";
import { adminAuth, adminDb, adminStorage } from "@/firebase/firebase-admin.config";
import { normalizeEmail } from "@/lib/email-validation";

export interface AuthenticatedAdminContext {
  uid: string;
  role: string;
  accessLevel: number;
  orgId: string | null;
  orgProgramId: string | null;
  orgFacultyId: string | null;
  reviewerName: string;
}

export async function getAuthenticatedAdmin(): Promise<
  { ok: true; ctx: AuthenticatedAdminContext } | { ok: false; status: number; error: string }
> {
  const cookieStore = await cookies();
  const sessionCookie = cookieStore.get("session")?.value;

  if (!sessionCookie) {
    return { ok: false, status: 401, error: "Authentication required." };
  }

  let decodedUid: string;
  try {
    const decoded = await adminAuth.verifySessionCookie(sessionCookie, true);
    decodedUid = decoded.uid;
  } catch {
    return { ok: false, status: 401, error: "Invalid or expired session." };
  }

  const userSnap = await adminDb.collection("users").doc(decodedUid).get();
  if (!userSnap.exists) {
    return { ok: false, status: 403, error: "Account not found." };
  }

  const userData = userSnap.data()!;
  const role = String(userData.role ?? "");
  if (role !== "admin" && role !== "super-admin") {
    return { ok: false, status: 403, error: "Insufficient permissions." };
  }

  const accessLevel = role === "super-admin" ? 3 : Number(userData.accessLevel ?? 0);
  const orgId = userData.orgId ? String(userData.orgId) : null;
  let orgProgramId: string | null = null;
  let orgFacultyId: string | null = null;

  if (orgId) {
    const orgSnap = await adminDb.collection("organizations").doc(orgId).get();
    if (orgSnap.exists) {
      const orgData = orgSnap.data()!;
      orgProgramId = orgData.programId ? String(orgData.programId) : null;
      orgFacultyId = orgData.facultyId ? String(orgData.facultyId) : null;
    }
  }

  const reviewerName =
    `${userData.firstName ?? ""} ${userData.lastName ?? ""}`.trim() ||
    String(userData.email ?? decodedUid);

  return {
    ok: true,
    ctx: {
      uid: decodedUid,
      role,
      accessLevel,
      orgId,
      orgProgramId,
      orgFacultyId,
      reviewerName,
    },
  };
}

export function canAdminReviewRequest(
  ctx: AuthenticatedAdminContext,
  affectedProgramIds: string[],
  affectedFacultyIds: string[]
): boolean {
  if (ctx.accessLevel >= 3) return true;
  if (ctx.accessLevel === 1) {
    return Boolean(ctx.orgProgramId && affectedProgramIds.includes(ctx.orgProgramId));
  }
  if (ctx.accessLevel === 2) {
    return Boolean(ctx.orgFacultyId && affectedFacultyIds.includes(ctx.orgFacultyId));
  }
  return false;
}

export async function getSignedCorUrl(
  storagePath: string | null | undefined
): Promise<string | null> {
  if (!storagePath) return null;
  const bucketName = process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET;
  if (!bucketName) return null;

  try {
    const bucket = adminStorage.bucket(bucketName);
    const [url] = await bucket.file(storagePath).getSignedUrl({
      action: "read",
      expires: Date.now() + 15 * 60 * 1000,
    });
    return url;
  } catch (err) {
    console.warn("[getSignedCorUrl] Signed URL error:", err);
    return null;
  }
}

export async function isEmailTakenByAnotherActiveUser(
  email: string,
  excludeUserId: string
): Promise<boolean> {
  const normalized = normalizeEmail(email);
  const candidates = Array.from(new Set([normalized, email.trim()].filter(Boolean)));
  const snaps = await Promise.all(
    candidates.map((candidate) =>
      adminDb
        .collection("users")
        .where("email", "==", candidate)
        .where("isDeleted", "==", false)
        .limit(5)
        .get()
    )
  );

  for (const snap of snaps) {
    for (const doc of snap.docs) {
      if (doc.id !== excludeUserId) return true;
    }
  }
  return false;
}
