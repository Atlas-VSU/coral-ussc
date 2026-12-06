import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/firebase/firebase-admin.config";
import { sendRecordUpdateDecisionEmail } from "@/lib/email";
import { syncStudentOrgTransfer, OrgTransferSyncResult } from "@/lib/org-transfer";
import {
  canAdminReviewRequest,
  getAuthenticatedAdmin,
  isEmailTakenByAnotherActiveUser,
} from "@/lib/record-update-requests/admin-auth";

const decisionSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  rejectionReason: z.string().trim().max(500).optional(),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: requestId } = await context.params;
    if (!requestId) {
      return NextResponse.json(
        { success: false, error: "Request ID is required." },
        { status: 400 }
      );
    }

    const authResult = await getAuthenticatedAdmin();
    if (!authResult.ok) {
      return NextResponse.json(
        { success: false, error: authResult.error },
        { status: authResult.status }
      );
    }
    const { ctx } = authResult;

    const body = await request.json();
    const parsed = decisionSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message ?? "Invalid decision payload." },
        { status: 400 }
      );
    }
    const { decision, rejectionReason } = parsed.data;

    const reqRef = adminDb.collection("record_update_requests").doc(requestId);
    const reqSnap = await reqRef.get();
    if (!reqSnap.exists) {
      return NextResponse.json(
        { success: false, error: "Update request not found." },
        { status: 404 }
      );
    }

    const reqData = reqSnap.data()!;
    if (reqData.status !== "pending") {
      return NextResponse.json(
        { success: false, error: `This request has already been ${reqData.status}.` },
        { status: 409 }
      );
    }

    const affectedProgramIds: string[] = Array.isArray(reqData.affectedProgramIds)
      ? reqData.affectedProgramIds.map(String)
      : [];
    const affectedFacultyIds: string[] = Array.isArray(reqData.affectedFacultyIds)
      ? reqData.affectedFacultyIds.map(String)
      : [];

    if (!canAdminReviewRequest(ctx, affectedProgramIds, affectedFacultyIds)) {
      return NextResponse.json(
        { success: false, error: "You do not have permission to review this request." },
        { status: 403 }
      );
    }

    const requestedData = reqData.requestedData ?? {};
    const targetEmail = String(requestedData.email ?? "").trim();

    if (decision === "rejected") {
      await adminDb.runTransaction(async (tx) => {
        const freshReq = await tx.get(reqRef);
        if (!freshReq.exists || freshReq.data()?.status !== "pending") {
          throw new Error("ALREADY_REVIEWED");
        }
        tx.update(reqRef, {
          status: "rejected",
          reviewedAt: FieldValue.serverTimestamp(),
          reviewedBy: ctx.uid,
          reviewedByName: ctx.reviewerName,
          rejectionReason: rejectionReason || null,
        });
      });

      if (targetEmail) {
        try {
          await sendRecordUpdateDecisionEmail(targetEmail, "rejected", rejectionReason);
        } catch (emailErr) {
          console.warn("[POST decision] Rejection email failed:", emailErr);
        }
      }

      return NextResponse.json({
        success: true,
        decision: "rejected",
        message: "Update request rejected.",
      });
    }

    const userId = String(reqData.userId ?? "");
    if (await isEmailTakenByAnotherActiveUser(targetEmail, userId)) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Cannot approve: the requested email address is now registered to another active student.",
        },
        { status: 409 }
      );
    }

    const userRef = adminDb.collection("users").doc(userId);
    const txOutcome = await adminDb.runTransaction(async (tx) => {
      const [freshReq, freshUser] = await Promise.all([tx.get(reqRef), tx.get(userRef)]);
      if (!freshReq.exists || freshReq.data()?.status !== "pending") {
        throw new Error("ALREADY_REVIEWED");
      }
      if (!freshUser.exists) {
        throw new Error("STUDENT_NOT_FOUND");
      }

      const existingUser = freshUser.data()!;
      if (existingUser.isArchived === true) {
        throw new Error("STUDENT_ARCHIVED");
      }
      const oldProgramId = String(existingUser.programId ?? "");
      const oldFacultyId = String(existingUser.facultyId ?? "");

      const userUpdate: Record<string, unknown> = {
        firstName: String(requestedData.firstName ?? existingUser.firstName ?? ""),
        lastName: String(requestedData.lastName ?? existingUser.lastName ?? ""),
        email: targetEmail,
        programId: String(requestedData.programId ?? oldProgramId),
        facultyId: String(requestedData.facultyId ?? oldFacultyId),
        yearLevel: Number(requestedData.yearLevel ?? existingUser.yearLevel ?? 1),
        emailVerified: true,
        emailVerifiedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      };
      if (reqData.corStoragePath) {
        userUpdate.corStoragePath = String(reqData.corStoragePath);
      }

      tx.update(userRef, userUpdate);
      tx.update(reqRef, {
        status: "approved",
        reviewedAt: FieldValue.serverTimestamp(),
        reviewedBy: ctx.uid,
        reviewedByName: ctx.reviewerName,
        rejectionReason: null,
      });

      return {
        oldProgramId,
        oldFacultyId,
        newProgramId: String(userUpdate.programId),
        newFacultyId: String(userUpdate.facultyId),
        firstName: String(userUpdate.firstName),
        lastName: String(userUpdate.lastName),
        studentId: String(reqData.studentId ?? existingUser.studentId ?? ""),
      };
    });

    let syncSummary: OrgTransferSyncResult | null = null;
    if (
      txOutcome.oldProgramId !== txOutcome.newProgramId ||
      txOutcome.oldFacultyId !== txOutcome.newFacultyId
    ) {
      try {
        syncSummary = await syncStudentOrgTransfer(adminDb, {
          userId,
          studentId: txOutcome.studentId,
          firstName: txOutcome.firstName,
          lastName: txOutcome.lastName,
          oldProgramId: txOutcome.oldProgramId,
          oldFacultyId: txOutcome.oldFacultyId,
          newProgramId: txOutcome.newProgramId,
          newFacultyId: txOutcome.newFacultyId,
          issuerName: ctx.reviewerName,
        });
        await reqRef.update({ syncSummary });
      } catch (syncErr) {
        console.error("[POST decision] Org transfer sync failed:", syncErr);
      }
    }

    if (targetEmail) {
      try {
        await sendRecordUpdateDecisionEmail(targetEmail, "approved");
      } catch (emailErr) {
        console.warn("[POST decision] Approval email failed:", emailErr);
      }
    }

    return NextResponse.json({
      success: true,
      decision: "approved",
      syncSummary,
      message: "Update request approved and student record updated.",
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === "ALREADY_REVIEWED") {
      return NextResponse.json(
        { success: false, error: "This request has already been reviewed by another officer." },
        { status: 409 }
      );
    }
    if (message === "STUDENT_NOT_FOUND") {
      return NextResponse.json(
        { success: false, error: "Target student record no longer exists." },
        { status: 404 }
      );
    }
    if (message === "STUDENT_ARCHIVED") {
      return NextResponse.json(
        { success: false, error: "Target student record is archived and cannot be updated." },
        { status: 409 }
      );
    }
    console.error("[POST /api/org/record-update-requests/[id]/decision]", error);
    return NextResponse.json(
      { success: false, error: "Failed to process decision. Please try again." },
      { status: 500 }
    );
  }
}
