"use client"

import { useState, useRef, useMemo, useEffect } from "react"
import { toast } from "sonner"
import { Timestamp } from "firebase/firestore"
import { useAuth } from "@/hooks/useAuth"

import { useClearances } from "./useClearances"
import { useClearanceActions } from "./useClearanceAction"
import { useManualPaymentSelection } from "./useManualPaymentSelection"
import { fetchStats, getClearanceStats, getCurrentUserData } from "@/firebase"
import { Member } from "../../members/types"
import { PaymentType, Term } from "@/constants/types"
import type { ViewMode } from "@/components/organization/general/ViewToggle"
import type { ClearanceStatus } from "../types"
import type { ReceiptData } from "@/components/organization/receipt/PaymentReceiptDialog"
import { generateReceiptId } from "../../payments/utils"
import { ProofOfPayment } from "../../fines/types"
import { usePaymentApproval } from "../../payments/hooks/usePaymentApproval"
import { cacheService, CACHE_KEYS } from "@/services/cacheService";
import { ITEMS_PER_PAGE } from "../config";
import { fetchAllClearanceForExport, fetchPastTermClearedForExport, seedClearanceDocuments } from "@/firebase/clearance"
import { exportClearanceToCSV, exportPastTermClearanceToCSV } from "@/utils/exportUtils"
import { useTermPeriod } from "../../term/hooks/useTermPeriod"
import { getOrgById } from "@/firebase/organization"
import type { ExportPastClearancesOptions } from "../components/ExportPastClearancesDialog"
import { isAlreadySettledError, isOfflinePaymentError } from "@/firebase/payment/balanceGuard"

export function useClearancePage(orgId: string | undefined) {
  const { user: currentUser } = useAuth()
  // Filtering & View state

  const [search, setSearch] = useState("")
  const [filterStatus, setFilterStatus] = useState<string>("all")
  const [viewMode, setViewMode] = useState<ViewMode>("table")
  const [currentPage, setCurrentPage] = useState(1)
  const [needsSeed, setNeedsSeed] = useState(false)
  const [isSeeding, setIsSeeding] = useState(false)
  const [isExporting, setIsExporting] = useState(false)
  const [pastExportOpen, setPastExportOpen] = useState(false)
  const [isExportingPast, setIsExportingPast] = useState(false)
  const isLoggingPaymentRef = useRef(false)

  const { active, selected } = useTermPeriod()
  const user = useAuth();

  const { clearances, loading, totalCount, setClearances, hardRefresh: baseHardRefresh, hasNextPage, stats, fetchStatsData, AY, sem } = useClearances(
    orgId,
    ITEMS_PER_PAGE,
    search,
    filterStatus,
    currentPage
  )

  // After loading completes: if nothing is found for this term, prompt seeding
  useEffect(() => {
    if (!loading && totalCount === 0 && !search && filterStatus === "all") {
      setNeedsSeed(true)
    } else {
      setNeedsSeed(false)
    }
  }, [loading, totalCount, search, filterStatus])

  // Reset page when term changes
  useEffect(() => {
    setCurrentPage(1)
    setSearch("")
    setFilterStatus("all")
  }, [selected])

  // Payment Review state
  const [paymentReviewOpen, setPaymentReviewOpen] = useState(false)

  // Log Payment state
  const [logPaymentOpen, setLogPaymentOpen] = useState(false)
  const [logPaymentTarget, setLogPaymentTarget] = useState<ClearanceStatus | null>(null)

  // Receipt state
  // const [receiptOpen, setReceiptOpen] = useState(false)
  // const [receiptData, setReceiptData] = useState<ReceiptData | null>(null)

  const [isProcessing, setIsProcessing] = useState(false)
  const [payment, setPayment] = useState<ProofOfPayment | null>(null)

  const { _approvePayment, _rejectPayment } = usePaymentApproval();
  
  const idCounter = useRef(0)

  const { /*approvePayment, rejectPayment,*/ logManualPayment, receiptData,setReceiptData, setReceiptOpen, receiptOpen } = useClearanceActions(clearances, setClearances)
  const selection = useManualPaymentSelection(logPaymentTarget)

  // Paginated and filtered data now comes directly from the server via useClearances
  const totalPages = Math.ceil(totalCount / ITEMS_PER_PAGE)
  const paginated = clearances // In server-side pagination, clearances only contains the current page
  const filtered = clearances // Simplified for backwards compatibility in UI if needed

  // Handlers: Payment Review
  const openPaymentReview = (payment: ProofOfPayment) => {
    setPayment(payment)
    setPaymentReviewOpen(true)
  }

  


  const handleApprovePayment = async () => {
    if (!payment) return
    setIsProcessing(true)
    try {
      // await approvePayment(reviewTarget.clearanceId, [reviewTarget.referenceId])
      const result = await _approvePayment(payment);
      
      // Optimistic update
      const referenceIds = payment.metadata.items?.map(i => i.refId) || [];
      const clearanceId = payment.referenceId; // In clearance context, referenceId in ProofOfPayment is often used for the refId, but we need the clearance record ID.
  
      
      setClearances(prev => prev.map(cl => {
        // Find by studentId or userId since we don't have the clearanceId explicitly in the payment object easily
        if (cl.studentId !== payment.studentId && cl.userId !== payment.studentId) return cl;
        
        const updatedBlocking = { ...cl.blockingItems };
        referenceIds.forEach(refId => {
          const item = updatedBlocking[refId];
          if (!item) return;
          
          const newItem = { ...item };
          newItem.status = "paid";
          newItem.pendingReview = false;
          // newItem.paymentHistory = newItem.paymentHistory.map(p => 
          //   p.status === "pending" 
          //     ? {
          //         ...p,
          //         status: "verified",
          //         verifiedAt: Timestamp.now(),
          //         verifiedByName: currentUser ? `${currentUser.firstName} ${currentUser.lastName}` : "Admin",
          //       } 
          //     : p
          // );
          updatedBlocking[refId] = newItem;
        });
        
        const overallStatus = Object.values(updatedBlocking).some(
          i => (i.status === "unpaid") && i.isRequiredForClearance
        ) ? "not_cleared" : "cleared";
        
        return { ...cl, blockingItems: updatedBlocking, status: overallStatus };
      }));

      // Invalidate cache
      cacheService.invalidate(CACHE_KEYS.proofOfPaymentByUser(payment.studentId, payment.orgId));
      if (payment.userId) {
        cacheService.invalidate(CACHE_KEYS.proofOfPaymentByUser(payment.userId, payment.orgId));
        cacheService.invalidateByPrefix(`payments:proof:verified:user:${payment.userId}`);
      }

      setReceiptData(result?.receipt!);
      setReceiptOpen(true);
      setPaymentReviewOpen(false)
    } finally {
      setIsProcessing(false)
    }

  }

  const handleRejectPayment = async (reason: string) => {
    if (!payment) return
    setIsProcessing(true)
    try {
      // await rejectPayment(reviewTarget.clearanceId, [reviewTarget.referenceId], reason)
      await _rejectPayment(payment, reason);

      // Optimistic update
      const referenceIds = payment.metadata.items?.map(i => i.refId) || [];
      
      setClearances(prev => prev.map(cl => {
        if (cl.studentId !== payment.studentId && cl.userId !== payment.studentId) return cl;
        
        const updatedBlocking = { ...cl.blockingItems };
        referenceIds.forEach(refId => {
          const item = updatedBlocking[refId];
          if (!item) return;
          
          const newItem = { ...item };
          newItem.status = "unpaid";
          newItem.pendingReview = false;
          // newItem.paymentHistory = newItem.paymentHistory.map(p => 
          //   p.status === "pending" 
          //     ? {
          //         ...p,
          //         status: "rejected",
          //         rejectionReason: reason,
          //         verifiedAt: Timestamp.now(),
          //         verifiedByName: currentUser ? `${currentUser.firstName} ${currentUser.lastName}` : "Admin",
          //       } 
          //     : p
          // );
          updatedBlocking[refId] = newItem;
        });
        
        const overallStatus = Object.values(updatedBlocking).some(
          i => (i.status === "unpaid" || i.balance > 0) && i.isRequiredForClearance
        ) ? "not_cleared" : "cleared";
        
        return { ...cl, blockingItems: updatedBlocking, status: overallStatus };
      }));

      // Invalidate cache
      cacheService.invalidate(CACHE_KEYS.proofOfPaymentByUser(payment.studentId, payment.orgId));
      if (payment.userId) {
        cacheService.invalidate(CACHE_KEYS.proofOfPaymentByUser(payment.userId, payment.orgId));
        cacheService.invalidateByPrefix(`payments:proof:verified:user:${payment.userId}`);
      }

      setPaymentReviewOpen(false)
    } finally {
      setIsProcessing(false)
    }

  }

  // Handlers: Log Payment
  const openLogPayment = (clearanceId: string) => {
    const clearance = clearances.find(c => c.id === clearanceId) ?? null
    setLogPaymentTarget(clearance)
    setLogPaymentOpen(true)
  }

  const handleLogPayment = async () => {
    if (isLoggingPaymentRef.current) return
    if (!logPaymentTarget || selection.selectedRefIds.size === 0) return
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      toast.error("You appear to be offline. Please check your internet connection and try again.")
      return
    }

    isLoggingPaymentRef.current = true
    setIsProcessing(true)
    try {
      const org = await getOrgById(user.user?.orgId!)
      if (!org) {
        toast.error("Organization not found")
        return
      }

      const receipt = generateReceiptId(org.shortName);
      await logManualPayment(
        logPaymentTarget.id,
        Array.from(selection.selectedRefIds),
        selection.total,
        new Date().toISOString().slice(0, 10),
        receipt
      )

      // Invalidate the individual doc cache since it was updated
      cacheService.invalidate(CACHE_KEYS.clearanceDoc(logPaymentTarget.id));
      
      idCounter.current += 1
      let verifierName = currentUser ? `${currentUser.firstName} ${currentUser.lastName}`.trim() : "Admin";
      try {
        const freshUser = await getCurrentUserData() as unknown as Member;
        if (freshUser) verifierName = `${freshUser.firstName} ${freshUser.lastName}`.trim();
      } catch {
        // Fallback to auth context name if post-commit user fetch fails
      }

      setReceiptData({
        receiptId: receipt,
        studentName: logPaymentTarget.userName,
        studentId: logPaymentTarget.studentId,
        items: selection.selectedItems.map(i => ({
          name: i.label,
          type: i.type === PaymentType.FEES ? "fees" : "fines",
          amount: i.amount,
        })),
        total: selection.total,
        date: new Date().toLocaleString(),
        verifiedByName: verifierName,
        paymentMethod: "Cash",
        AY: selected!.AY,
        semester: selected!.semester,
      })

      setLogPaymentOpen(false)
      setReceiptOpen(true)
      toast.success(`Payment logged for ${logPaymentTarget.userName}`)
      setLogPaymentTarget(null)
      selection.clearSelection()
    } catch (error) {
      if (isAlreadySettledError(error)) {
        toast.info("This payment has already been logged.")
        setLogPaymentOpen(false)
        setLogPaymentTarget(null)
        selection.clearSelection()
        baseHardRefresh()
      } else if (isOfflinePaymentError(error)) {
        toast.error((error as Error).message)
      }
    } finally {
      isLoggingPaymentRef.current = false
      setIsProcessing(false)
    }
  }

  const reviewData = useMemo(() => {
    if (!payment) return null
    const isPending = payment.status === "pending"
    return {
      lineItems:
        payment?.metadata?.items?.map((p) => ({
          label: p.title,
          sublabel: p.paymentType,
          amount: p.amount,
          group: p.paymentType,
        })) || [],
      showLineItemsTotal: Boolean(payment?.metadata?.items?.length),
      amountPaid: payment?.amount || 0,
      paymentMethod: payment?.paymentMethod,
      receiptContent: payment?.imageUrl,
      studentName: payment?.userName,
      studentId: payment?.studentId,
      typeLabel: payment?.paymentType,
      referenceNo: payment?.referenceNumber || "",
      submittedAt: payment?.submittedAt?.toDate?.()?.toLocaleString() || "",
      notes: payment?.notes,
      approveConfirmMessage: "This item will be marked as cleared.",
      declineRemarks: payment?.rejectionReason || "",
      reviewedBy: isPending ? "" : payment?.verifiedByName || "",
      reviewedAt: isPending ? "" : payment?.verifiedAt?.toDate?.()?.toLocaleDateString() || "",
    }
  }, [payment, clearances])

  const isReviewPending = payment?.status === "pending"

  const handleViewReviewReceipt = () => {
    if (!payment) return
    const fallbackReceiptId = payment.id
      ? `REC-${payment.id.slice(0, 8).toUpperCase()}`
      : "N/A"
    const resolvedDate =
      payment.verifiedAt?.toDate?.()?.toLocaleString() ||
      payment.submittedAt?.toDate?.()?.toLocaleString() ||
      "N/A"

    setReceiptData({
      receiptId: payment.receiptCode || fallbackReceiptId,
      studentName: payment.userName || "N/A",
      studentId: payment.studentId || "N/A",
      items:
        payment.metadata?.items?.map((d) => ({
          name: d.title,
          type: d.paymentType as "fees" | "fines",
          amount: d.amount,
        })) ?? [],
      total: payment.amount || 0,
      date: resolvedDate,
      verifiedByName: payment.verifiedByName || "Organization Administrator",
      paymentMethod: payment.paymentMethod || "Cash",
      AY: payment.academicYear || selected?.AY || AY,
      semester: payment.semester || selected?.semester || sem,
      proofImageUrl: payment.imageUrl || undefined,
      referenceNo: payment.referenceNumber || undefined,
    })
    setReceiptOpen(true)
  }

  const setPage = (page: number) => setCurrentPage(page)
  const updateSearch = (v: string) => { setSearch(v); setPage(1) }
  const updateFilterStatus = (v: string) => { setFilterStatus(v); setPage(1) }

  const handleHardRefresh = async () => {
    if (!orgId) return;
    // Invalidate all stat slices for this org (any term) — key format is
    // "clearance:stats:{orgId}:{statusFilter}:{AY}-{semester}" so prefixing on
    // orgId wipes everything without needing to know the current term here.
    cacheService.invalidateByPrefix(`clearance:stats:${orgId}`)
    await baseHardRefresh()
  }

  const handleSeedClearance = async () => {
    if (!currentUser || isSeeding) return;
    setIsSeeding(true);
    try {
      await seedClearanceDocuments(currentUser, selected as Term);
      toast.success("Clearance records generated successfully!");
      setNeedsSeed(false);
      await baseHardRefresh();
    } catch (err) {
      console.error("Seeding clearance failed:", err);
      toast.error("Failed to generate clearance records. Please try again.");
    } finally {
      setIsSeeding(false);
    }
  }

  const handleExport = async () => {
    if (!orgId || isExporting) return;
    setIsExporting(true);
    try {
      // Derive the exclusion prefix from the AY:
      // For AY "2025-2026" → exclude "26-" (newly enrolled batch not yet in org)
      // For AY "2026-2027" → exclude "27-", and so on.
      const secondYear = AY.split("-")[1];
      const excludePrefix = secondYear ? `${secondYear.slice(-2)}-` : undefined;
      const records = await fetchAllClearanceForExport(
        orgId,
        { AY, semester: sem },
        excludePrefix
      );
      if (records.length === 0) {
        toast.info(`No clearance records found for ${sem} Semester A.Y. ${AY}.`);
        return;
      }
      const semSlug = sem.replace(/\s+/g, "-").toLowerCase();
      const aySlug = AY.replace(/\s+/g, "");
      await exportClearanceToCSV(records, `clearance-${semSlug}-sem-${aySlug}.csv`);
      toast.success(`Exported ${records.length} clearance records.`);
    } catch (err) {
      console.error("Export failed:", err);
      toast.error("Failed to export clearance records. Please try again.");
    } finally {
      setIsExporting(false);
    }
  }

  const activeTermStartDate = useMemo(() => {
    const createdAt = active?.metadata?.createdAt;
    if (!createdAt) return "";
    const date = typeof createdAt.toDate === "function" ? createdAt.toDate() : new Date(String(createdAt));
    if (Number.isNaN(date.getTime())) return "";
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }, [active]);

  const handleExportPastTermCleared = async (options: ExportPastClearancesOptions) => {
    if (!orgId || isExportingPast) return;
    setIsExportingPast(true);
    try {
      const records = await fetchPastTermClearedForExport(orgId, {
        activeTerm: active ? { AY: active.AY, semester: active.semester } : null,
        sinceDate: options.sinceDate,
        nonEnrolledOnly: options.nonEnrolledOnly,
      });
      if (records.length === 0) {
        toast.info("No past-term cleared records matched the selected filters.");
        return;
      }
      const today = new Date();
      const dateSlug = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
      await exportPastTermClearanceToCSV(
        records,
        `past-term-clearances-cleared-${dateSlug}.csv`
      );
      toast.success(`Exported ${records.length} past-term cleared record${records.length === 1 ? "" : "s"}.`);
      setPastExportOpen(false);
    } catch (err) {
      console.error("Past-term export failed:", err);
      toast.error("Failed to export past-term cleared records. Please try again.");
    } finally {
      setIsExportingPast(false);
    }
  };

  return {
    // Data
    clearances,
    loading,
    totalCount,
    filtered,
    paginated,
    totalPages,
    reviewData,
    isReviewPending,
    stats,
    hasNextPage,
    AY,
    sem,
    needsSeed,
    isSeeding,
    isExporting,
    pastExportOpen,
    setPastExportOpen,
    isExportingPast,
    activeTermStartDate,
    
    // UI State
    search,
    filterStatus,
    viewMode,
    currentPage,
    isProcessing,
    
    // Dialogs
    paymentReviewOpen,
    setPaymentReviewOpen,
    logPaymentOpen,
    setLogPaymentOpen,
    logPaymentTarget,
    receiptOpen,
    setReceiptOpen,
    receiptData,
    
    // Selection for Log Payment
    selection,

    // Handlers
    setSearch: updateSearch,
    setFilterStatus: updateFilterStatus,
    setViewMode,
    setCurrentPage: setPage,
    openPaymentReview,
    handleApprovePayment,
    handleRejectPayment,
    handleViewReviewReceipt,
    openLogPayment,
    handleLogPayment,
    hardRefresh: handleHardRefresh,
    handleSeedClearance,
    handleExport,
    handleExportPastTermCleared,
  }
}
