import { db } from "@/firebase/firebase.config";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";
import { cacheService, CACHE_KEYS } from "@/services/cacheService";
import { getCurrentUserData } from "@/firebase/users";
import { Member } from "@/features/organization/members/types";
import { FineItem, StudentFines } from "@/features/organization/fines/types";
import { recalculateFines } from "./recalculate";
import {
  buildClearanceId,
  invalidatePaymentAndClearanceCaches,
} from "@/firebase/clearance";
import { getActiveTerm } from "@/firebase/term";
import { isActiveFineItem } from "@/features/organization/fines/utils/fineComputations";
import {
  buildAtomicClearancePatch,
  resolveAuthoritativeTerm,
} from "@/firebase/payment/clearanceSyncUtils";

const invalidateFineCaches = (fineId: string) => {
  cacheService.invalidate(CACHE_KEYS.fineDoc(fineId));
  cacheService.invalidate(CACHE_KEYS.fineItems(fineId));
  cacheService.invalidateByPrefix("fines:");
  cacheService.invalidateByPrefix("clearance:");
};

export const markFineItemsAsPaid = async (fineId: string, fineItemId?: string) => {
  try {
    if (fineItemId) {
      const fineItemsRef = doc(db, "fines", fineId, "fineItems", fineItemId);
      await updateDoc(fineItemsRef, {
        isPaid: true,
        isPending: false,
      });
    } else {
      const fineItemsRef = collection(db, "fines", fineId, "fineItems");
      const q = query(fineItemsRef, where("isPaid", "==", false));
      const querySnapshot = await getDocs(q);

      const activeUnpaidDocs = querySnapshot.docs.filter((itemDoc) =>
        isActiveFineItem(itemDoc.data() as Record<string, unknown>)
      );

      if (activeUnpaidDocs.length === 0) {
        return;
      }

      const batch = writeBatch(db);
      activeUnpaidDocs.forEach((itemDoc) => {
        batch.update(itemDoc.ref, {
          isPaid: true,
          isPending: false,
        });
      });

      await batch.commit();
    }

    invalidateFineCaches(fineId);
  } catch (error) {
    console.error("Error marking fine items as paid:", error);
    throw error;
  }
};

export const markFineItemsAsNotPending = async (fineId: string, fineItemIds: string[]) => {
  try {
    const batch = writeBatch(db);
    for (const item of fineItemIds) {
      batch.update(doc(db, "fines", fineId, "fineItems", item), {
        isPaid: false,
        isPending: false,
      });
    }

    await batch.commit();
    invalidateFineCaches(fineId);
  } catch (error) {
    console.error("Error marking fine items as not pending:", error);
    throw error;
  }
};

export const markFineItemAsWaived = async (
  fineId: string,
  fineItem: FineItem,
  waiveReason?: string,
  term?: any
) => {
  try {
    const fineItemsRef = doc(db, "fines", fineId, "fineItems", fineItem.id);
    const waivedReason = waiveReason ? waiveReason : "";
    const currUser = (await getCurrentUserData()) as unknown as Member;
    const now = Timestamp.now();

    await updateDoc(fineItemsRef, {
      isPaid: true,
      isWaived: true,
      isPending: false,
      waivedAt: now,
      waivedReason,
      waivedBy: `${currUser.firstName} ${currUser.lastName}`.trim(),
      "metadata.updatedAt": now,
    });

    // Recalculate parent fine totals and status
    await recalculateFines(fineId, null, null, true, fineItem.amount);

    const fineRef = doc(db, "fines", fineId);
    const fineSnap = await getDoc(fineRef);
    if (fineSnap.exists()) {
      const fineData = fineSnap.data() as StudentFines;
      const fallbackTerm = term || (await getActiveTerm());
      const activeTerm = resolveAuthoritativeTerm(fineData, fallbackTerm);
      const resolvedOrgId = fineData.orgId || currUser.orgId;

      if (activeTerm && fineData.userId && resolvedOrgId) {
        const id = buildClearanceId(
          fineData.userId,
          resolvedOrgId,
          Number(currUser.accessLevel ?? 0),
          activeTerm
        );
        const clearanceRef = doc(db, "clearanceStatus", id);

        await runTransaction(db, async (tx) => {
          const clearanceSnap = await tx.get(clearanceRef);
          if (!clearanceSnap.exists()) return;
          const atomicPatch = buildAtomicClearancePatch(
            clearanceSnap.data(),
            {
              [fineItem.id]: {
                balance: 0,
                status: "paid",
                pendingReview: false,
              },
            },
            now
          );
          if (atomicPatch) {
            tx.update(clearanceRef, atomicPatch);
          }
        });

        invalidatePaymentAndClearanceCaches({
          orgId: resolvedOrgId,
          userId: fineData.userId,
          clearanceId: id,
          fineIds: [fineId],
        });
      }
    }

    invalidateFineCaches(fineId);
  } catch (error) {
    console.error("Error waiving fine item:", error);
    throw new Error("Failed to waive fine item. Please try again.");
  }
};
