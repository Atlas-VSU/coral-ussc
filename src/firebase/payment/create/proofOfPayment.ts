import { FineStatus, PaymentStatus } from "@/constants/status";
import { getFineByStudentId} from "@/firebase/fines/read/fines";
import { db } from "@/firebase/firebase.config";
import { PaymentFormData } from "@/lib/validators";
import { addDoc, collection, doc, runTransaction, Timestamp } from "firebase/firestore";


import { generateReceiptId } from "@/features/organization/payments/utils";
import { getFeeByStudentId } from "@/firebase/fees";
import { getCurrentUserData } from "@/firebase/users";
import { Member } from "@/features/organization/members/types";
import { FineItem, StudentFines } from "@/features/organization/fines/types";
import { BlockingItem } from "@/features/organization/clearance/types";
import { updateFeeStats, updateFineStats } from "@/firebase/stats/update/updateStats";
import { getActiveTerm } from "@/firebase/term";
import { Term } from "@/constants/types";
import {
  buildClearanceId,
  invalidatePaymentAndClearanceCaches,
} from "@/firebase/clearance";
import { getOrgById } from "@/firebase/organization";
import { isActiveFineItem } from "@/features/organization/fines/utils/fineComputations";
import {
  assertOnline,
  computeSettledBalance,
  PaymentAlreadySettledError,
} from "@/firebase/payment/balanceGuard";
import {
  BlockingItemMutation,
  buildAtomicClearancePatch,
  resolveAuthoritativeTerm,
} from "@/firebase/payment/clearanceSyncUtils";

export const createOnlineProofOfPayment = async (
    payment: PaymentFormData, type: string ) => {

    let transaction: any;
    const currentUser = await getCurrentUserData() as unknown as Member;
    const term = await getActiveTerm();
    try{
         if (type === "fines") {
            transaction = await getFineByStudentId(payment.studentId);
        } else if (type === "fees") {
            transaction = await getFeeByStudentId(payment.studentId);
        }
        if (transaction)
        {
            const paymentData = {
                ...payment,
                orgId: transaction.orgId,
                userId: transaction.userId,
                referenceId: transaction.id,
                paymentType:payment.type,
                academicYear: term!.AY,
                semester: term!.semester,
                status: PaymentStatus.PENDING,
                submittedAt: Timestamp.now(),
                metadata: {
                    items: [{
                        refId: transaction.id,
                        title: payment.notes || (type === "fines" ? "Fine Payment" : "Fee Payment"),
                        amount: payment.amount,
                        paymentType: type,
                        parentFineId: type === "fines" ? (transaction.id || "") : "",
                        academicYear: type === "fees" ? transaction.academicYear : term!.AY,
                        semester: type === "fees" ? transaction.semester : term!.semester,
                    }]
                },
                itemKeys: [
                    type === "fees" ? transaction.feeType : transaction.id,
                ],
                verifiedBy: currentUser.id!,
                verifiedByName: currentUser.firstName + " " + currentUser.lastName,
                verifiedAt: Timestamp.now(),
                isArchived: false,
                updatedAt: Timestamp.now(),
            }
            if (payment.paymentHistoryId) {
                (paymentData as any).paymentHistoryId = payment.paymentHistoryId;
            }
            const docRef = await addDoc(collection(db, "proofOfPayments"), paymentData);
            
            const orgId = transaction.orgId || '';
            // cacheService.invalidate(CACHE_KEYS.feesForOrg(orgId));
            // cacheService.invalidate(CACHE_KEYS.feesUnpaid(orgId));
            // cacheService.invalidate(CACHE_KEYS.clearanceAll(orgId));
            

            return docRef.id;
        }
        
    }catch(error){
        console.error("Error creating online proof of payment:", error);
        throw new Error("Failed to submit proof of payment. Please try again.");
    }
}


// export const createBulkOnlineProofOfPayment = async (
//   payment: PaymentFormData,
//   dues: {refId: string, title: string, amount: number, paymentType: string, parentFineId: string}[],
//   userId: string,
// ) => {
//   const currentUser = await getCurrentUserData() as unknown as Member;
//   // const tempOrgIdForStudents = "5nii7NKwaiTM0ZigxVBcUzQTyTu2"; //hardcoded for now since wala paman sila portal, necessary man ang ordId sa queries
  
//   try {
//       const paymentData = {
//         ...payment,
//         orgId: currentUser.orgId!,
//         userId: userId,
//         paymentType: payment.type,
//         status: PaymentStatus.PENDING,
//         submittedAt: Timestamp.now(),
//         metadata: {},
//         verifiedBy:"",
//         verifiedByName: "",
//         verifiedAt: null,
//         isArchived: false,
//         updatedAt: Timestamp.now(),
//       }
//       const ref = collection(db, "proofOfPayments");
//       const docRef = await addDoc(ref, paymentData);
//       const items = [];
      
//     for (const due of dues) {
//       let referenceId = "";
//       if (due.paymentType === "fines") {
//         referenceId = due.parentFineId;
//       }
//       else if (due.paymentType === "fees") {
//         referenceId = due.refId;
//        }
//         await createOnlinePaymentHistory(payment, referenceId, docRef.id, userId, due);
//         const clearanceRef = doc(db, 'clearanceStatus', userId);
//         await updateDoc(clearanceRef, {
//           [`blockingItems.${due.refId}.pendingReview`]: true,
//         })
//         let academicYear = "2025-2026";
//         let semester = "2nd";
        
//         if (due.paymentType === "fees") {
//           const feeDoc = await getDoc(doc(db, "fees", due.refId));
//           if (feeDoc.exists()) {
//             const feeData = feeDoc.data();
//             academicYear = feeData.academicYear;
//             semester = feeData.semester;
//           }
//         }

//         items.push({
//           refId: due.refId || null,
//           title: due.title || null,
//           amount: due.amount || null,
//           paymentType: due.paymentType || null,
//           parentFineId: due.paymentType === "fines" ? due.parentFineId : "",
//           academicYear,
//           semester,
//         })
//     }
//         await updateDoc(doc(db, "clearanceStatus", userId), { status: "pending" });
    
//         await updateDoc(doc(db, "proofOfPayments", docRef.id), {
//           metadata: {
//             items: items,
//           }
//         })

//         const orgId = currentUser.orgId || '';
//         // cacheService.invalidate(CACHE_KEYS.feesForOrg(orgId));
//         // cacheService.invalidate(CACHE_KEYS.feesUnpaid(orgId));
//         // cacheService.invalidate(CACHE_KEYS.clearanceAll(orgId));
        

//     return [{ success: true, message: "Proof of payment submitted successfully." }];
//   }catch(error) {
//     console.error("Error creating bulk online proof of payment:", error);
//     return [{ success: false, message: "Failed to submit proof of payment. Please try again." }, {status: 500}];
//   }
// }


export const createOfflineFinesProofOfPayment = async (
  payment: PaymentFormData, type: string, fine: StudentFines, fineItems?: FineItem[], selectedTerm?: Term) => {
  const items = [];
    const currentUser = await getCurrentUserData() as unknown as Member;
    try {
      const term = selectedTerm || await getActiveTerm();
      const transaction = await getFineByStudentId(payment.studentId, term!);
      
      for (const item of fineItems?.filter(f => !f.isPaid) ?? []) { 
        items.push({
          refId: item.id,
          title: item.eventName,
          amount: item.amount,
          paymentType: type,
          parentFineId: fine.id!,
          academicYear: term!.AY,
          semester: term!.semester,
        })
        if (type === "fines") { 
          await updateFineStats(`${term!.AY}-${term!.semester}-${currentUser.orgId}`, 0, item.amount);
        }
        if (type === "fees") {
          await updateFeeStats(`${term!.AY}-${term!.semester}-${currentUser.orgId}`, 0, item.amount);
        }
      }
        if (transaction)
        {
            const paymentData = {
                ...payment,
                orgId: transaction.orgId,
                userId: transaction.userId,
                referenceId: transaction.id,
                paymentType:type,
                status: PaymentStatus.VERIFIED,
                submittedAt: Timestamp.now(),
                academicYear: term!.AY,
                semester: term!.semester,
                metadata: {
                  items: items,
                },
                itemKeys: items.map(item => item.refId),
                verifiedBy: currentUser.id!,
                verifiedByName: currentUser.firstName + " " + currentUser.lastName,
                verifiedAt: Timestamp.now(),
                receiptCode: generateReceiptId((await getOrgById(transaction.orgId || currentUser.orgId!))?.shortName || "USSC"),
                isArchived: false,
                updatedAt: Timestamp.now(),
            }

            const docRef = await addDoc(collection(db, "proofOfPayments"), paymentData);
            console.log("Proof of payment created successfully:", docRef);
            
            const orgId = transaction.orgId || '';
            // cacheService.invalidate(CACHE_KEYS.feesForOrg(orgId));
            // cacheService.invalidate(CACHE_KEYS.feesUnpaid(orgId));
            // cacheService.invalidate(CACHE_KEYS.clearanceAll(orgId));
            

            return docRef.id;
        }
        
    } catch (error) {
        console.error("Error creating offline proof of payment:", error);
        throw new Error("Failed to submit proof of payment. Please try again.");
    }
}

export interface BulkOfflinePaymentResult {
  proofId: string;
  verifierName: string;
  settledTotal: number;
  settledRefIds: string[];
  settledItems: Array<{
    refId: string;
    title: string;
    amount: number;
    paymentType: string;
    parentFineId: string;
    academicYear: string;
    semester: string;
  }>;
}

export const createBulkOfflineProofOfPayment = async (
  payment: PaymentFormData,
  receipt: string,
  dues: BlockingItem[],
  userId: string,
  date?: Timestamp,
  feeItemKeys?: string[],
  term?: Term,
  clearanceDocId?: string
): Promise<BulkOfflinePaymentResult> => {
  assertOnline();
  const currentUser = await getCurrentUserData() as unknown as Member;
  const fallbackTerm = term || await getActiveTerm();
  const dueWithTerm = dues.find((d) => d.academicYear && d.semester);
  const activeTerm = resolveAuthoritativeTerm(dueWithTerm, fallbackTerm);
  if (!activeTerm) {
    throw new Error("Active term not found.");
  }

  const verifierId = currentUser.id || (currentUser as any).uid || "";
  const verifierName = `${currentUser.firstName || ""} ${currentUser.lastName || ""}`.trim();
  const clearanceId =
    clearanceDocId ||
    buildClearanceId(userId, currentUser.orgId, currentUser.accessLevel as number, activeTerm);
  const clearanceRef = doc(db, "clearanceStatus", clearanceId);
  const proofRef = doc(collection(db, "proofOfPayments"));

  // Deduplicate selected dues by referenceId
  const uniqueUnpaidDues = Array.from(
    new Map(
      dues.filter((d) => d.status === "unpaid").map((d) => [d.referenceId, d])
    ).values()
  );

  if (uniqueUnpaidDues.length === 0) {
    throw new PaymentAlreadySettledError();
  }

  const feeDues = uniqueUnpaidDues.filter((d) => d.type === "fees");
  const fineDues = uniqueUnpaidDues.filter((d) => d.type === "fines");

  const fineDuesByParent = new Map<string, BlockingItem[]>();
  for (const due of fineDues) {
    const parentId = due.parentFineId || due.referenceId;
    const list = fineDuesByParent.get(parentId) || [];
    list.push(due);
    fineDuesByParent.set(parentId, list);
  }

  const committed = await runTransaction(db, async (transaction) => {
    // 1. ALL READS FIRST
    const clearanceSnap = await transaction.get(clearanceRef);

    const feeReads = await Promise.all(
      feeDues.map(async (due) => {
        const feeRef = doc(db, "fees", due.referenceId);
        const snap = await transaction.get(feeRef);
        return { due, feeRef, snap };
      })
    );

    const fineGroupReads = await Promise.all(
      Array.from(fineDuesByParent.entries()).map(async ([parentFineId, groupDues]) => {
        const fineRef = doc(db, "fines", parentFineId);
        const fineSnap = await transaction.get(fineRef);
        const itemReads = await Promise.all(
          groupDues.map(async (due) => {
            const itemRef = doc(db, "fines", parentFineId, "fineItems", due.referenceId);
            const itemSnap = await transaction.get(itemRef);
            return { due, itemRef, itemSnap };
          })
        );
        return { parentFineId, fineRef, fineSnap, itemReads };
      })
    );

    // 2. VALIDATE FRESH STATE & STAGE WRITES
    const now = Timestamp.now();
    const settledItems: BulkOfflinePaymentResult["settledItems"] = [];
    const settledRefIds: string[] = [];
    const clearanceItemUpdates: Record<string, BlockingItemMutation> = {};
    const feeUpdates: Array<{ ref: ReturnType<typeof doc>; data: Record<string, unknown> }> = [];
    const fineUpdates: Array<{ ref: ReturnType<typeof doc>; data: Record<string, unknown> }> = [];
    const fineItemUpdates: Array<{ ref: ReturnType<typeof doc>; data: Record<string, unknown> }> = [];
    const historyWrites: Array<{ ref: ReturnType<typeof doc>; data: Record<string, unknown> }> = [];

    let settledFeeTotal = 0;
    let settledFineTotal = 0;

    for (const { due, feeRef, snap } of feeReads) {
      if (!snap.exists()) continue;
      const feeData = snap.data();
      if (feeData.status === "paid") continue;

      const feeTotal = Number(feeData.amount) || 0;
      const currentPaid = Number(feeData.paidAmount) || 0;
      const settlement = computeSettledBalance(feeTotal, currentPaid, due.balance);
      if (settlement.alreadySettled || settlement.appliedAmount <= 0) continue;

      const newStatus = settlement.newBalance <= 0 ? "paid" : "partial";
      feeUpdates.push({
        ref: feeRef,
        data: {
          paidAmount: settlement.newPaidAmount,
          balance: settlement.newBalance,
          status: newStatus,
          updatedAt: now,
        },
      });

      const historyRef = doc(collection(db, "fees", due.referenceId, "paymentHistory"));
      historyWrites.push({
        ref: historyRef,
        data: {
          paymentNumber: Date.now(),
          amount: settlement.appliedAmount,
          paymentMethod: payment.paymentMethod,
          paymentProofId: proofRef.id,
          paymentType: payment.type!,
          gcashReference: payment.referenceNumber || null,
          status: PaymentStatus.VERIFIED,
          paidAt: now,
          verifiedBy: verifierId,
          verifiedByName: verifierName,
          verifiedAt: date ? date : now,
          rejectionReason: null,
          notes: payment.notes || `Offline payment of ${settlement.appliedAmount} recorded for fees`,
          metadata: {},
          createdAt: now,
        },
      });

      clearanceItemUpdates[due.referenceId] = {
        balance: settlement.newBalance,
        status: settlement.newBalance <= 0 ? "paid" : "unpaid",
        pendingReview: false,
      };

      settledFeeTotal += settlement.appliedAmount;
      settledRefIds.push(due.referenceId);
      settledItems.push({
        refId: due.referenceId,
        title: due.title,
        amount: settlement.appliedAmount,
        paymentType: "fees",
        parentFineId: "",
        academicYear: feeData.academicYear || activeTerm.AY,
        semester: feeData.semester || activeTerm.semester,
      });
    }

    for (const { parentFineId, fineRef, fineSnap, itemReads } of fineGroupReads) {
      if (!fineSnap.exists()) continue;
      const fineData = fineSnap.data();
      if (fineData.status === FineStatus.PAID) continue;

      const unpaidItems = itemReads.filter(
        ({ itemSnap }) => itemSnap.exists() && isActiveFineItem(itemSnap.data()) && !itemSnap.data().isPaid && !itemSnap.data().isWaived
      );
      if (unpaidItems.length === 0) continue;

      const accumulatedAmount = Number(fineData.accumulatedAmount) || 0;
      const waivedAmount = Number(fineData.waivedAmount) || 0;
      const currentPaid = Number(fineData.paidAmount) || 0;
      const collectibleTotal = Math.max(0, accumulatedAmount - waivedAmount);

      const requestedGroupAmount = unpaidItems.reduce(
        (sum, { due, itemSnap }) => sum + (Number(itemSnap.data()?.amount ?? due.balance) || 0),
        0
      );
      const settlement = computeSettledBalance(collectibleTotal, currentPaid, requestedGroupAmount);
      if (settlement.alreadySettled || settlement.appliedAmount <= 0) continue;

      const newStatus = settlement.newBalance <= 0 ? FineStatus.PAID : FineStatus.PARTIAL;
      fineUpdates.push({
        ref: fineRef,
        data: {
          paidAmount: settlement.newPaidAmount,
          balance: settlement.newBalance,
          status: newStatus,
          "metadata.updatedAt": now,
        },
      });

      const historyRef = doc(collection(db, "fines", parentFineId, "paymentHistory"));
      historyWrites.push({
        ref: historyRef,
        data: {
          paymentNumber: Date.now(),
          amount: settlement.appliedAmount,
          paymentMethod: payment.paymentMethod,
          paymentProofId: proofRef.id,
          paymentType: payment.type!,
          gcashReference: payment.referenceNumber || null,
          status: PaymentStatus.VERIFIED,
          paidAt: now,
          verifiedBy: verifierId,
          verifiedByName: verifierName,
          verifiedAt: date ? date : now,
          rejectionReason: null,
          notes: payment.notes || `Offline payment of ${settlement.appliedAmount} recorded for fines`,
          metadata: {},
          createdAt: now,
        },
      });

      for (const { due, itemRef, itemSnap } of unpaidItems) {
        const fineItemData = itemSnap.data();
        const itemAmount = Number(fineItemData?.amount ?? due.balance) || 0;
        const fineItemTerm =
          resolveAuthoritativeTerm(
            {
              academicYear: fineItemData?.academicYear || fineData.academicYear,
              semester: fineItemData?.semester || fineData.semester,
            },
            activeTerm
          ) || activeTerm;
        fineItemUpdates.push({
          ref: itemRef,
          data: { isPaid: true, isPending: false },
        });
        clearanceItemUpdates[due.referenceId] = {
          balance: 0,
          status: "paid",
          pendingReview: false,
        };
        settledRefIds.push(due.referenceId);
        settledItems.push({
          refId: due.referenceId,
          title: due.title,
          amount: itemAmount,
          paymentType: "fines",
          parentFineId,
          academicYear: fineItemTerm.AY,
          semester: fineItemTerm.semester,
        });
      }

      settledFineTotal += settlement.appliedAmount;
    }

    if (settledItems.length === 0) {
      throw new PaymentAlreadySettledError();
    }

    const settledTotal = settledFeeTotal + settledFineTotal;
    const clearanceData = clearanceSnap.exists() ? clearanceSnap.data() : null;
    const proofTerm =
      resolveAuthoritativeTerm(
        settledItems[0],
        resolveAuthoritativeTerm(clearanceData, activeTerm)
      ) || activeTerm;

    // 3. ATOMIC WRITES
    transaction.set(proofRef, {
      ...payment,
      amount: settledTotal,
      orgId: currentUser.orgId!,
      userId,
      paymentType: payment.type,
      status: PaymentStatus.VERIFIED,
      submittedAt: now,
      academicYear: proofTerm.AY,
      semester: proofTerm.semester,
      metadata: { items: settledItems },
      itemKeys: feeItemKeys ?? [],
      verifiedBy: verifierId,
      verifiedByName: verifierName,
      verifiedAt: date ? date : now,
      receiptCode: receipt,
      isArchived: false,
      updatedAt: now,
    });

    for (const h of historyWrites) {
      transaction.set(h.ref, h.data);
    }
    for (const u of feeUpdates) {
      transaction.update(u.ref, u.data);
    }
    for (const u of fineUpdates) {
      transaction.update(u.ref, u.data);
    }
    for (const u of fineItemUpdates) {
      transaction.update(u.ref, u.data);
    }
    if (clearanceSnap.exists() && Object.keys(clearanceItemUpdates).length > 0) {
      const atomicClearancePatch = buildAtomicClearancePatch(
        clearanceSnap.data(),
        clearanceItemUpdates,
        now
      );
      if (atomicClearancePatch) {
        transaction.update(clearanceRef, atomicClearancePatch);
      }
    }

    return {
      proofId: proofRef.id,
      verifierName,
      settledTotal,
      settledFeeTotal,
      settledFineTotal,
      settledRefIds,
      settledItems,
      proofTerm,
    };
  });

  // Invalidate every affected cache slice across Payments, Clearance, Fines, and Fees
  invalidatePaymentAndClearanceCaches({
    orgId: currentUser.orgId,
    userId,
    clearanceId,
    feeIds: feeDues.map((d) => d.referenceId),
    fineIds: Array.from(fineDuesByParent.keys()),
  });

  // Post-commit stats sync (clearance status was already updated atomically inside the transaction)
  try {
    const statsTerm = committed.proofTerm;
    if (committed.settledFineTotal > 0) {
      await updateFineStats(`${statsTerm.AY}-${statsTerm.semester}-${currentUser.orgId}`, 0, committed.settledFineTotal);
    }
    if (committed.settledFeeTotal > 0) {
      await updateFeeStats(`${statsTerm.AY}-${statsTerm.semester}-${currentUser.orgId}`, 0, committed.settledFeeTotal);
    }
  } catch (postError) {
    console.error("Bulk payment committed, but post-commit stats sync failed:", postError);
  }

  return {
    proofId: committed.proofId,
    verifierName: committed.verifierName,
    settledTotal: committed.settledTotal,
    settledRefIds: committed.settledRefIds,
    settledItems: committed.settledItems,
  };
};