import { NextResponse } from "next/server";
import { adminDb } from "@/firebase/firebase-admin.config";
import {
  getAuthenticatedAdmin,
  getSignedCorUrl,
} from "@/lib/record-update-requests/admin-auth";

export async function GET() {
  try {
    const authResult = await getAuthenticatedAdmin();
    if (!authResult.ok) {
      return NextResponse.json(
        { success: false, error: authResult.error },
        { status: authResult.status }
      );
    }

    const { ctx } = authResult;
    let queryRef = adminDb
      .collection("record_update_requests")
      .where("status", "==", "pending");

    if (ctx.accessLevel === 1) {
      if (!ctx.orgProgramId) {
        return NextResponse.json({ success: true, requests: [] });
      }
      queryRef = queryRef.where("affectedProgramIds", "array-contains", ctx.orgProgramId);
    } else if (ctx.accessLevel === 2) {
      if (!ctx.orgFacultyId) {
        return NextResponse.json({ success: true, requests: [] });
      }
      queryRef = queryRef.where("affectedFacultyIds", "array-contains", ctx.orgFacultyId);
    }

    const [snap, programsSnap, facultiesSnap] = await Promise.all([
      queryRef.orderBy("submittedAt", "desc").get(),
      adminDb.collection("programs").get(),
      adminDb.collection("faculties").get(),
    ]);

    const programNames = new Map<string, string>();
    programsSnap.forEach((d) => {
      const data = d.data();
      programNames.set(d.id, String(data.name ?? data.shortName ?? data.acronym ?? d.id));
    });

    const facultyNames = new Map<string, string>();
    facultiesSnap.forEach((d) => {
      const data = d.data();
      facultyNames.set(d.id, String(data.name ?? data.acronym ?? d.id));
    });

    const requests = await Promise.all(
      snap.docs.map(async (docSnap) => {
        const d = docSnap.data();
        const currentData = d.currentData ?? {};
        const requestedData = d.requestedData ?? {};
        const corSignedUrl = await getSignedCorUrl(d.corStoragePath);

        return {
          id: docSnap.id,
          userId: String(d.userId ?? ""),
          studentId: String(d.studentId ?? ""),
          status: String(d.status ?? "pending"),
          submittedAt:
            d.submittedAt && typeof d.submittedAt.toDate === "function"
              ? d.submittedAt.toDate().toISOString()
              : new Date().toISOString(),
          corSignedUrl,
          corContentType: String(d.corContentType ?? ""),
          emailVerified: Boolean(d.emailVerified),
          currentData: {
            firstName: String(currentData.firstName ?? ""),
            lastName: String(currentData.lastName ?? ""),
            email: String(currentData.email ?? ""),
            programId: String(currentData.programId ?? ""),
            programName: programNames.get(String(currentData.programId ?? "")) ?? "",
            facultyId: String(currentData.facultyId ?? ""),
            facultyName: facultyNames.get(String(currentData.facultyId ?? "")) ?? "",
            yearLevel: Number(currentData.yearLevel ?? 1),
          },
          requestedData: {
            firstName: String(requestedData.firstName ?? ""),
            lastName: String(requestedData.lastName ?? ""),
            email: String(requestedData.email ?? ""),
            programId: String(requestedData.programId ?? ""),
            programName: programNames.get(String(requestedData.programId ?? "")) ?? "",
            facultyId: String(requestedData.facultyId ?? ""),
            facultyName: facultyNames.get(String(requestedData.facultyId ?? "")) ?? "",
            yearLevel: Number(requestedData.yearLevel ?? 1),
          },
        };
      })
    );

    return NextResponse.json({ success: true, requests });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[GET /api/org/record-update-requests]", error);
    return NextResponse.json(
      { success: false, error: `Failed to fetch update requests. ${message}` },
      { status: 500 }
    );
  }
}
