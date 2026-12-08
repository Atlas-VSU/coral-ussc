export class PaymentAlreadySettledError extends Error {
  readonly code = "PAYMENT_ALREADY_SETTLED" as const;

  constructor(message = "This payment has already been logged.") {
    super(message);
    this.name = "PaymentAlreadySettledError";
  }
}

export class OfflinePaymentError extends Error {
  readonly code = "PAYMENT_OFFLINE" as const;

  constructor(message = "You appear to be offline. Please check your internet connection and try again.") {
    super(message);
    this.name = "OfflinePaymentError";
  }
}

export function isAlreadySettledError(error: unknown): boolean {
  return (
    error instanceof PaymentAlreadySettledError ||
    (typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: string }).code === "PAYMENT_ALREADY_SETTLED")
  );
}

export function isOfflinePaymentError(error: unknown): boolean {
  return (
    error instanceof OfflinePaymentError ||
    (typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: string }).code === "PAYMENT_OFFLINE")
  );
}

export function assertOnline(): void {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    throw new OfflinePaymentError();
  }
}

export interface BalanceSettlementResult {
  alreadySettled: boolean;
  appliedAmount: number;
  newPaidAmount: number;
  newBalance: number;
}

/**
 * Computes the next paidAmount and balance while preventing overpayments and negative balances.
 */
export function computeSettledBalance(
  totalRequired: number,
  currentPaid: number,
  paymentAmount: number
): BalanceSettlementResult {
  const safeTotal = Math.max(0, Number(totalRequired) || 0);
  const safePaid = Math.max(0, Number(currentPaid) || 0);
  const safePayment = Math.max(0, Number(paymentAmount) || 0);
  const remaining = Math.max(0, safeTotal - safePaid);

  if (remaining <= 0 || safePayment <= 0) {
    return {
      alreadySettled: remaining <= 0,
      appliedAmount: 0,
      newPaidAmount: Math.min(safeTotal, safePaid),
      newBalance: remaining,
    };
  }

  const appliedAmount = Math.min(safePayment, remaining);
  const newPaidAmount = Math.min(safeTotal, safePaid + appliedAmount);
  const newBalance = Math.max(0, safeTotal - newPaidAmount);

  return {
    alreadySettled: false,
    appliedAmount,
    newPaidAmount,
    newBalance,
  };
}
