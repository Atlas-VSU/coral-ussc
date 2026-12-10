"use client";
import { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { toast } from "sonner";
import { ITEMS_PER_PAGE } from "../config";
import { usePayments } from "./usePayments";
import { ProofOfPayment } from "../../fines/types";
import { PaymentStatus } from "@/constants/status";
import { ViewMode } from "@/components/organization/general/ViewToggle";
import {
  getCurrentUserData,
  getFee,
  getProgramById,
  getUserById,
} from "@/firebase";
import { PaymentFormData } from "@/lib/validators";
import { createBulkOfflineProofOfPayment } from "@/firebase/payment/create/proofOfPayment";
import { generateReceiptId } from "../utils";
import { Member, Program } from "../../members/types";
import { ReceiptData } from "@/components/organization/receipt/PaymentReceiptDialog";
import { PaymentMethods, PaymentType } from "@/constants/types";
import { usePaymentApproval } from "./usePaymentApproval";
import { useDebounce } from "@/hooks/useDebounce";
import { Timestamp } from "firebase/firestore";
import { BlockingItem, ClearanceStatus } from "../../clearance/types";
import { useTermPeriod } from "../../term/hooks/useTermPeriod";
import { useAuth } from "@/hooks/useAuth";
import {
  getOrgById,
  updateOrgPaymentAcceptance,
} from "@/firebase/organization";
import {
  isAlreadySettledError,
  isOfflinePaymentError,
} from "@/firebase/payment/balanceGuard";
import { getValidBlockingItems } from "@/firebase/payment/clearanceSyncUtils";

export function usePaymentsPage() {
  const { user } = useAuth();
  const {
    payments,
    unpaidPayments,
    setUnpaidPayments,
    search,
    setSearch,
    unpaidSearch,
    setUnpaidSearch,
    isLoading,
    isLoadingUnpaid,
    refetchPayments,
    refetchUnpaids,
    setTotalUnpaidCount,
    totalUnpaidCount,
    unpaidPage,
    setUnpaidPage,
    searchCount,
    submissionPage,
    setSubmissionPage,
    totalSubmissionCount,
    currentOrgIdRef,
    filterStatus,
    setFilterStatus,
    defaultStatusFilter,
    resetFilterStatusToDefault,
    sortOrder,
    setSortOrder,
    stats,
    AY,
    sem,
  } = usePayments();

  // ── Tab ───────────────────────────────────────────────────────────────────
  const [dataView, setDataView] = useState<"submissions" | "unpaid">(
    "submissions",
  );

  // ── Submissions ───────────────────────────────────────────────────────────
  const [paymentsList, setPaymentsList] = useState<ProofOfPayment[]>([]);
  const [selectedPayment, setSelectedPayment] = useState<ProofOfPayment | null>(
    null,
  );
  const [reviewOpen, setReviewOpen] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("table");
  const [loading, setLoading] = useState(false);
  const isLoggingPaymentRef = useRef(false);
  const isApprovingRef = useRef(false);

  // ── Unpaid ────────────────────────────────────────────────────────────────
  // const [unpaidSearch, setUnpaidSearch] = useState("")
  const [unpaidViewMode, setUnpaidViewMode] = useState<ViewMode>("table");

  // ── Unpaid detail modal ───────────────────────────────────────────────────
  const [selectedUnpaid, setSelectedUnpaid] = useState<ClearanceStatus | null>(
    null,
  );
  const [detailOpen, setDetailOpen] = useState(false);
  const [checkedDues, setCheckedDues] = useState<Set<string>>(new Set());
  const [paymentDate, setPaymentDate] = useState(Timestamp.now());

  // ── Receipt ───────────────────────────────────────────────────────────────
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [receiptData, setReceiptData] = useState<ReceiptData | null>(null);

  // ── Student program ───────────────────────────────────────────────────────
  const [studentProgram, setStudentProgram] = useState<Program | null>(null);
  const [student, setStudent] = useState<Member | null>(null);

  // ── Student Portal Payment Acceptance ─────────────────────────────────────
  const [isAcceptingPayments, setIsAcceptingPayments] = useState<
    boolean | null
  >(null);
  const [isLoadingPaymentAcceptance, setIsLoadingPaymentAcceptance] =
    useState<boolean>(true);
  const [isUpdatingPaymentAcceptance, setIsUpdatingPaymentAcceptance] =
    useState<boolean>(false);

  const { _approvePayment, _rejectPayment } = usePaymentApproval();

  //  What in the actual fuck is this 0_o -(kerby)
  useEffect(() => {
    const orgId = user?.orgId || currentOrgIdRef.current;
    if (!orgId) return;
    let cancelled = false;
    setIsLoadingPaymentAcceptance(true);
    getOrgById(orgId)
      .then((org) => {
        if (cancelled) return;
        if (org) {
          setIsAcceptingPayments(org.isAcceptingPayments !== false);
        } else {
          setIsAcceptingPayments(null);
          toast.error("Could not verify student portal payment status.");
        }
      })
      .catch((err) => {
        console.error("Error fetching org payment status:", err);
        if (!cancelled) {
          setIsAcceptingPayments(null);
          toast.error("Failed to load student portal payment status.");
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoadingPaymentAcceptance(false);
      });
    return () => {
      cancelled = true;
    };
  }, [user?.orgId, currentOrgIdRef]);

  const handleTogglePaymentAcceptance = useCallback(
    async (nextState: boolean) => {
      if (!user?.role || !["admin", "super-admin"].includes(user.role)) {
        toast.error("Organization administrator access is required");
        return false;
      }
      const orgId = user?.orgId || currentOrgIdRef.current;
      if (!orgId) {
        toast.error("Organization not found");
        return false;
      }
      setIsUpdatingPaymentAcceptance(true);
      try {
        await updateOrgPaymentAcceptance(orgId, nextState);
        setIsAcceptingPayments(nextState);
        toast.success(
          nextState
            ? "Student portal payments enabled"
            : "Student portal payments temporarily disabled",
        );
        return true;
      } catch (error) {
        console.error("Error updating payment acceptance:", error);
        toast.error(
          "Failed to update student portal payment status. Please try again.",
        );
        return false;
      } finally {
        setIsUpdatingPaymentAcceptance(false);
      }
    },
    [user?.role, user?.orgId, currentOrgIdRef],
  );

  useEffect(() => {
    const orgId = user?.orgId || currentOrgIdRef.current
    if (!orgId) return
    let cancelled = false
    setIsLoadingPaymentAcceptance(true)
    getOrgById(orgId)
      .then((org) => {
        if (cancelled) return
        if (org) {
          setIsAcceptingPayments(org.isAcceptingPayments !== false)
        } else {
          setIsAcceptingPayments(null)
          toast.error("Could not verify student portal payment status.")
        }
      })
      .catch((err) => {
        console.error("Error fetching org payment status:", err)
        if (!cancelled) {
          setIsAcceptingPayments(null)
          toast.error("Failed to load student portal payment status.")
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoadingPaymentAcceptance(false)
      })
    return () => {
      cancelled = true
    }
  }, [user?.orgId, currentOrgIdRef])

  // const handleTogglePaymentAcceptance = useCallback(async (nextState: boolean) => {
  //   if (!user?.role || !["admin", "super-admin"].includes(user.role)) {
  //     toast.error("Organization administrator access is required")
  //     return false
  //   }
  //   const orgId = user?.orgId || currentOrgIdRef.current
  //   if (!orgId) {
  //     toast.error("Organization not found")
  //     return false
  //   }
  //   setIsUpdatingPaymentAcceptance(true)
  //   try {
  //     await updateOrgPaymentAcceptance(orgId, nextState)
  //     setIsAcceptingPayments(nextState)
  //     toast.success(
  //       nextState
  //         ? "Student portal payments enabled"
  //         : "Student portal payments temporarily disabled"
  //     )
  //     return true
  //   } catch (error) {
  //     console.error("Error updating payment acceptance:", error)
  //     toast.error("Failed to update student portal payment status. Please try again.")
  //     return false
  //   } finally {
  //     setIsUpdatingPaymentAcceptance(false)
  //   }
  // }, [user?.role, user?.orgId, currentOrgIdRef])

  // ── Sync payments into local state ───────────────────────────────────────
  useEffect(() => {
    setPaymentsList(payments);
  }, [payments]);

  // ── Debounced search → triggers server fetch ──────────────────────────────
  const [unpaidSearchInput, setUnpaidSearchInput] = useState("");
  const [submissionSearchInput, setSubmissionSearchInput] = useState("");
  const debouncedUnpaidSearch = useDebounce(unpaidSearchInput, 400);
  const debouncedPaymentSearch = useDebounce(submissionSearchInput, 400);

  const { selected: term } = useTermPeriod();

  useEffect(() => {
    // Reset to page 1 and fetch with new search term
    setUnpaidPage(1);
    setUnpaidSearch(debouncedUnpaidSearch);
  }, [debouncedUnpaidSearch]);

  useEffect(() => {
    // Reset to page 1 and fetch with new search term
    setSubmissionPage(1);
    setSearch(debouncedPaymentSearch);
  }, [debouncedPaymentSearch]);

  // Fetch student program when selected unpaid changes
  // useEffect(() => {
  //   if (!selectedUnpaid) return
  //   let cancelled = false
  //   getProgramById(selectedUnpaid)
  //     .then(program => { if (!cancelled) setStudentProgram(program ?? null) })
  //     .catch(err => {
  //       console.error("Error fetching student program:", err)
  //       toast.error("Could not fetch student program information.")
  //     })
  //   return () => { cancelled = true }
  // }, [selectedUnpaid])

  const totalPages = Math.ceil(totalSubmissionCount / ITEMS_PER_PAGE);
  const paginated = payments;

  // ── Derived: unpaid — server already filtered, just paginate in memory ────
  const unpaidTotalPages = Math.ceil(totalUnpaidCount / ITEMS_PER_PAGE);

  // ── Live unpaid record (keeps modal in sync after mutations) ──────────────
  const liveSelectedUnpaid = useMemo(
    () =>
      unpaidPayments.find((r) => r.studentId === selectedUnpaid?.studentId) ??
      null,
    [unpaidPayments, selectedUnpaid],
  );

  const selectedDues = useMemo(() => {
    if (!liveSelectedUnpaid?.blockingItems) return [];
    return getValidBlockingItems(liveSelectedUnpaid.blockingItems).filter(
      (value) =>
        value.status === "unpaid" &&
        value.balance > 0 &&
        !value.pendingReview &&
        checkedDues.has(value.referenceId),
    );
  }, [liveSelectedUnpaid, checkedDues]);

  const selectedTotal = useMemo(() => {
    let total = 0;
    for (const due of selectedDues) {
      total += due.balance;
    }
    return total;
  }, [selectedDues]);

  // Handle offline misclicks here because users have shit devices :/
  // ── Handlers: submissions ─────────────────────────────────────────────────
  const handleApprove = useCallback(
    async (payment: ProofOfPayment) => {
      if (isApprovingRef.current) return;
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        toast.error(
          "You appear to be offline. Please check your internet connection and try again.",
        );
        return;
      }
      isApprovingRef.current = true;
      setLoading(true);
      try {
        const result = await _approvePayment(payment);
        if (!result) return;
        setReceiptData(result.receipt);
        setReceiptOpen(true);
        refetchPayments();
        setReviewOpen(false);
        setDetailOpen(false);
        setPaymentsList((prev) =>
          prev.map((p) =>
            p.id !== payment.id
              ? p
              : {
                  ...p,
                  status: "verified" as PaymentStatus,
                  reviewedDate: new Date().toISOString().split("T")[0],
                  reviewedBy: "Admin",
                },
          ),
        );
        setSelectedPayment(null);
        toast.success("Payment approved successfully");
      } catch (error) {
        if (isAlreadySettledError(error)) {
          toast.info("This payment has already been logged.");
          setReviewOpen(false);
          setSelectedPayment(null);
          refetchPayments();
        } else if (isOfflinePaymentError(error)) {
          toast.error((error as Error).message);
        } else {
          console.error("Error approving payment:", error);
          toast.error("Failed to approve payment. Please try again.");
        }
      } finally {
        isApprovingRef.current = false;
        setLoading(false);
      }
    },
    [_approvePayment, refetchPayments],
  );

  const handleDecline = useCallback(
    async (payment: ProofOfPayment, reason: string) => {
      setLoading(true);
      try {
        await _rejectPayment(payment, reason);
        setPaymentsList((prev) =>
          prev.map((p) =>
            p.id !== payment.id
              ? p
              : {
                  ...p,
                  status: "rejected" as PaymentStatus,
                  reviewedDate: new Date().toISOString().split("T")[0],
                  reviewedBy: "Admin",
                  remarks: reason,
                },
          ),
        );
        refetchPayments();
        setDetailOpen(false);
        setSelectedPayment(null);
        toast.success("Payment declined successfully");
      } catch (error) {
        console.error("Error declining payment:", error);
        toast.error("Failed to decline payment. Please try again.");
      } finally {
        setLoading(false);
      }
    },
    [_rejectPayment, refetchPayments],
  );

  const openReview = useCallback((payment: ProofOfPayment) => {
    setSelectedPayment(payment);
    setReviewOpen(true);
  }, []);

  // ── Handlers: unpaid ──────────────────────────────────────────────────────
  const openUnpaidDetail = useCallback(async (record: ClearanceStatus) => {
    const user = await getUserById(record.userId!);
    const program = await getProgramById(user?.programId ?? "");
    setStudent(user as Member);
    setStudentProgram(program ?? null);
    setSelectedUnpaid(record);
    setCheckedDues(new Set());
    setPaymentDate(Timestamp.now());
    setDetailOpen(true);
  }, []);

  const toggleDue = useCallback((dueId: string) => {
    setCheckedDues((prev) => {
      const next = new Set(prev);
      next.has(dueId) ? next.delete(dueId) : next.add(dueId);
      return next;
    });
  }, []);

  const toggleAllDues = useCallback(() => {
    if (!liveSelectedUnpaid?.blockingItems) return;
    const selectableIds = getValidBlockingItems(liveSelectedUnpaid.blockingItems)
      .filter(
        (value) =>
          value.status === "unpaid" && value.balance > 0 && !value.pendingReview,
      )
      .map((value) => value.referenceId);
    if (selectableIds.length === 0) return;
    const allChecked = selectableIds.every((id) => checkedDues.has(id));
    setCheckedDues(allChecked ? new Set() : new Set(selectableIds));
  }, [liveSelectedUnpaid, checkedDues]);

  const handleLogPayment = useCallback(async () => {
    if (isLoggingPaymentRef.current) return;
    if (!liveSelectedUnpaid || selectedDues.length === 0) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      toast.error(
        "You appear to be offline. Please check your internet connection and try again.",
      );
      return;
    }

    isLoggingPaymentRef.current = true;
    setLoading(true);

    try {
      const org = await getOrgById(user?.orgId || "");
      if (!org) {
        toast.error("Organization not found");
        return;
      }

      const receiptId = generateReceiptId(org.shortName);
      const studentName = liveSelectedUnpaid.userName;
      let isFine = false,
        isFee = false,
        totalAmount = 0;

      for (const due of selectedDues) {
        if (due.type === "fines") isFine = true;
        if (due.type === "fees") isFee = true;
        totalAmount += due.balance;
      }

      const lineItems: PaymentFormData = {
        userName: studentName,
        studentId: liveSelectedUnpaid.studentId,
        amount: totalAmount,
        paymentMethod: PaymentMethods.CASH,
        referenceNumber: "",
        notes: `Manual payment for ${isFine && isFee ? "fees and fines" : isFine ? "fines" : "fees"}`,
        type:
          isFine && isFee
            ? PaymentType.BULK
            : isFine
              ? PaymentType.FINES
              : PaymentType.FEES,
        referenceId:
          selectedDues.length > 1 && isFine && isFee
            ? "bulk_transaction"
            : isFine
              ? selectedDues[0].parentFineId || selectedDues[0].referenceId
              : selectedDues[0].referenceId,
      };

      const feeItemKeys: string[] = [];
      if (isFee) {
        for (const due of selectedDues) {
          if (due.type === "fees") {
            const feeItem = await getFee(due.referenceId);
            if (feeItem?.feeItemId) feeItemKeys.push(feeItem.feeItemId);
          }
        }
      }

      const recordTerm =
        liveSelectedUnpaid.academicYear && liveSelectedUnpaid.semester
          ? ({
              ...(term || {}),
              AY: liveSelectedUnpaid.academicYear,
              semester: liveSelectedUnpaid.semester,
            } as NonNullable<typeof term>)
          : term!;

      const committed = await createBulkOfflineProofOfPayment(
        lineItems,
        receiptId,
        selectedDues,
        liveSelectedUnpaid.userId!,
        paymentDate,
        feeItemKeys,
        recordTerm,
        liveSelectedUnpaid.id,
      );

      // Update local blockingItems so settled items cannot be re-selected
      const settledIds = new Set(committed.settledRefIds);
      const hasUnpaidRemaining = Object.values(
        liveSelectedUnpaid.blockingItems || {},
      ).some(
        (value) =>
          !settledIds.has(value.referenceId) &&
          value.status === "unpaid" &&
          value.balance > 0,
      );
      const fullyCleared = !hasUnpaidRemaining;

      setUnpaidPayments(
        (prev) =>
          prev
            .map((r) => {
              if (r.studentId !== liveSelectedUnpaid.studentId) return r;
              const updatedBlocking: Record<string, BlockingItem> = {};
              let recordHasUnpaid = false;
              for (const [key, value] of Object.entries(
                r.blockingItems || {},
              )) {
                if (settledIds.has(value.referenceId)) {
                  updatedBlocking[key] = {
                    ...value,
                    balance: 0,
                    status: "paid",
                    pendingReview: false,
                  };
                } else {
                  updatedBlocking[key] = value;
                  if (value.status === "unpaid" && value.balance > 0)
                    recordHasUnpaid = true;
                }
              }
              if (!recordHasUnpaid) {
                return null;
              }
              return { ...r, blockingItems: updatedBlocking };
            })
            .filter(Boolean) as ClearanceStatus[],
      );
      if (fullyCleared) {
        setTotalUnpaidCount((prev) => Math.max(0, prev - 1));
      }

      setReceiptData({
        receiptId,
        studentName,
        studentId: liveSelectedUnpaid.studentId,
        items: committed.settledItems.map((d) => ({
          name: d.title,
          type: d.paymentType as "fees" | "fines",
          amount: d.amount,
        })),
        total: committed.settledTotal,
        date: paymentDate.toDate().toLocaleString(),
        verifiedByName: committed.verifierName,
        paymentMethod: "Cash",
        AY: term!.AY,
        semester: term!.semester,
      });

      setCheckedDues(new Set());
      setDetailOpen(false);
      setReceiptOpen(true);
      // Refresh Payment Submissions, Unpaid list, and aggregate stats so the
      // newly logged manual payment immediately reflects across all Payments views.
      refetchPayments();
      refetchUnpaids();
      toast.success("Payment logged successfully");
    } catch (error) {
      if (isAlreadySettledError(error)) {
        toast.info("This payment has already been logged.");
        setCheckedDues(new Set());
        setDetailOpen(false);
        refetchUnpaids();
        refetchPayments();
      } else if (isOfflinePaymentError(error)) {
        toast.error((error as Error).message);
      } else {
        console.error("Error logging payment:", error);
        toast.error("Failed to log payment. Please try again.");
      }
    } finally {
      isLoggingPaymentRef.current = false;
      setLoading(false);
    }
  }, [
    liveSelectedUnpaid,
    selectedDues,
    paymentDate,
    setUnpaidPayments,
    setTotalUnpaidCount,
    user?.orgId,
    term,
    refetchUnpaids,
    refetchPayments,
  ]);

  // ── Tab change ────────────────────────────────────────────────────────────
  const handleTabChange = useCallback(
    (value: "submissions" | "unpaid") => {
      setDataView(value);
      if (value === "submissions") {
        setSubmissionPage(1);
        resetFilterStatusToDefault();
        setSubmissionSearchInput("");
        setSearch("");
      } else {
        setUnpaidPage(1);
        setUnpaidSearchInput("");
        setUnpaidSearch("");
      }
    },
    [
      setUnpaidPage,
      setSubmissionPage,
      resetFilterStatusToDefault,
      setSearch,
      setUnpaidSearch,
    ],
  );

  const refreshAll = useCallback(() => {
    refetchPayments();
    refetchUnpaids();
  }, [refetchPayments, refetchUnpaids]);

  return {
    dataView,
    handleTabChange,
    isLoading,
    loading,
    isLoadingUnpaid,
    paymentsList,
    filterStatus,
    setFilterStatus,
    defaultStatusFilter,
    resetFilterStatusToDefault,
    sortOrder,
    setSortOrder,
    selectedPayment,
    setSelectedPayment,
    reviewOpen,
    setReviewOpen,
    viewMode,
    setViewMode,
    totalPages,
    paginated,
    handleApprove,
    handleDecline,
    openReview,
    unpaidSearch: unpaidSearchInput,
    setUnpaidSearch: setUnpaidSearchInput,
    search: submissionSearchInput,
    setSearch: setSubmissionSearchInput,
    activeSearch: search,
    unpaidPage,
    setUnpaidPage,
    unpaidViewMode,
    setUnpaidViewMode,
    filteredUnpaid: unpaidPayments,
    unpaidTotalPages,
    detailOpen,
    setDetailOpen,
    liveSelectedUnpaid,
    checkedDues,
    selectedDues,
    selectedTotal,
    paymentDate,
    setPaymentDate,
    toggleDue,
    toggleAllDues,
    openUnpaidDetail,
    handleLogPayment,
    student,
    studentProgram,
    receiptOpen,
    setReceiptOpen,
    receiptData,
    setReceiptData,
    stats,
    refetchPayments,
    refetchUnpaids,
    refreshAll,
    totalUnpaidCount,
    totalSubmissionCount,
    submissionPage,
    setSubmissionPage,
    searchCount,
    AY,
    sem,
    isAcceptingPayments,
    isLoadingPaymentAcceptance,
    isUpdatingPaymentAcceptance,
    handleTogglePaymentAcceptance,
  };
}
