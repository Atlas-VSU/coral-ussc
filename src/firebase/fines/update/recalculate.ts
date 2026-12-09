import { FineStatus } from "@/constants/status";
import { db } from "@/firebase/firebase.config";
import { doc, updateDoc, Timestamp, getDoc, collection, getDocs, query, where } from "firebase/firestore";
import { cacheService, CACHE_KEYS } from "@/services/cacheService";
import { getCurrentUserData } from "@/firebase/users";
import { Member } from "@/features/organization/members/types";
import { computeSettledBalance } from "@/firebase/payment/balanceGuard";


  // Centralized error handler
const handleFirestoreError = (error: any, context: string) => {
    console.error(`Error ${context}:`, error);
    // Re-throwing allows the calling UI to handle the failed state.
    throw new Error(`Failed to ${context}.`);
  };

export const recalculateFines = async (fineId: string, addedAmount?: number | null, payment?: number | null, waived?: boolean | null, waivedAmount?: number | null) => {
    try {
        const fineRef = doc(db, "fines", fineId);
        const fineDoc = await getDoc(fineRef);
        if (!fineDoc.exists()) {
            console.error(`Fine with ID ${fineId} not found.`);
            return { success: false };
        }

        const fineData = fineDoc.data();
        if (!fineData) return { success: false };

        let newStatus =  fineData.status;
        let newBalance = fineData.balance;
        let newWaivedAmount = fineData.waivedAmount || null;
        let newWaivedAt = fineData.waivedAt || null;
        let newWaivedBy = fineData.waivedBy || null;

        let newAccumulatedAmount = fineData.accumulatedAmount;
        if (addedAmount != null) {
            newAccumulatedAmount += addedAmount;
            newStatus = FineStatus.UNPAID;
            newBalance += addedAmount;
            if(newBalance > 0 && fineData.paidAmount > 0){
                newStatus = FineStatus.PARTIAL;
            }
        }
        let newPaidAmount = fineData.paidAmount || 0;
        if (payment != null && payment > 0) {
            // Respect waived amounts when computing the remaining collectible ceiling
            const collectibleTotal = Math.max(0, newAccumulatedAmount - (newWaivedAmount || 0));
            const settlement = computeSettledBalance(collectibleTotal, newPaidAmount, payment);
            if (settlement.alreadySettled) {
                return {
                    success: false,
                    alreadyPaid: true,
                    balance: 0,
                    status: FineStatus.PAID,
                };
            }
            newPaidAmount = settlement.newPaidAmount;
            newBalance = settlement.newBalance;
            if (newBalance <= 0) {
                newStatus = FineStatus.PAID;
            } else if (settlement.appliedAmount > 0 && newAccumulatedAmount > 0) {
                newStatus = FineStatus.PARTIAL;
            }
        }
        if (waived && waivedAmount) {
            newBalance = Math.max(0, newBalance - waivedAmount);
            if(newBalance <= 0){
                newStatus = FineStatus.WAIVED;
            }
            else{
                newStatus = FineStatus.PARTIAL;
            }
            newWaivedAmount = (newWaivedAmount || 0) + waivedAmount;
            newWaivedAt = Timestamp.now();
            const currUser = await getCurrentUserData() as unknown as Member;
            newWaivedBy = currUser.firstName + " " + currUser.lastName;
        }

        const fineItemsRef = collection(db, "fines", fineId, "fineItems");
        const q = query(fineItemsRef, where("isPending", "==", true));
        const fineItemsSnapShot = await getDocs(q);
        
        if (!fineItemsSnapShot.empty) {
            newStatus = FineStatus.PENDING;
         }

        await updateDoc(fineRef, {
            accumulatedAmount: newAccumulatedAmount,
            paidAmount: newPaidAmount,
            balance: newBalance,
            status: newStatus,
            waivedAmount: newWaivedAmount,
            waivedAt: newWaivedAt,
            waivedBy: newWaivedBy,
            "metadata.updatedAt": Timestamp.now(),
        });


        return { 
            success: true, 
            balance: newBalance, 
            status: newStatus 
        };

    }catch(error){
        handleFirestoreError(error, `recalculating fine with ID ${fineId}`);
        return { success: false };
    }
  }