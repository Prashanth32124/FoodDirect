/**
 * Pure validation, constants, and masking helpers for Withdrawal & Source Refund requests.
 * No server-only imports so web UI, API routes, and unit tests can share these rules.
 */

export const MIN_DRIVER_PAYOUT_PAISE = 5000; // ₹50.00
export const MIN_SOURCE_REFUND_PAISE = 100; // ₹1.00

export const UNPAID_CANCEL_STAGES = new Set([
  "CUSTOMER_STAGE_1_PRE_PAY",
  "PAYMENT_FAILED",
  "PAYMENT_EXPIRED",
  "PAYMENT_INIT_FAILED",
  "WALLET_HOLD_FAILED",
  "OTP_INSERT_FAILED",
  "ITEMS_INSERT_FAILED",
  "WALLET_CAPTURE_FAILED",
  "POST_CAPTURE_ROLLBACK",
]);

export function isOrderEligibleForSourceRefund(order: {
  status: string;
  cancel_stage?: string | null;
  upi_paid_paise?: number | null;
  pg_payment_id?: string | null;
}): boolean {
  if (
    order.status !== "CANCELLED_FREE" &&
    order.status !== "CANCELLED_POST_ACCEPT"
  ) {
    return false;
  }
  if (Number(order.upi_paid_paise ?? 0) <= 0) {
    return false;
  }
  if (!order.pg_payment_id?.trim()) {
    return false;
  }
  const stage = String(order.cancel_stage ?? "").trim().toUpperCase();
  if (stage && UNPAID_CANCEL_STAGES.has(stage)) {
    return false;
  }
  return true;
}

export const IFSC_REGEX = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const UPI_VPA_REGEX = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/;
export const BANK_ACCOUNT_REGEX = /^\d{9,18}$/;

export type WithdrawalRoleContext = "customer" | "driver";
export type WithdrawalRequestType =
  | "driver_payout"
  | "order_source_refund"
  | "manual_bank_withdrawal";
export type WithdrawalPayoutMethod = "original_source" | "upi" | "bank_transfer";
export type WithdrawalStatus =
  | "PENDING"
  | "APPROVED_PROCESSING"
  | "PROCESSING_PAYU"
  | "PAID"
  | "FAILED"
  | "REJECTED"
  | "CANCELLED";

export interface RawWithdrawalRow {
  id: string;
  user_id: string;
  role_context: WithdrawalRoleContext;
  request_type: WithdrawalRequestType;
  amount_paise: number;
  source_order_id: string | null;
  payout_method: WithdrawalPayoutMethod;
  upi_id: string | null;
  account_holder_name: string | null;
  bank_account_number: string | null;
  bank_account_number_last4: string | null;
  ifsc_code: string | null;
  status: WithdrawalStatus;
  utr_or_ref: string | null;
  payu_request_id?: string | null;
  admin_note: string | null;
  idempotency_key: string;
  hold_ledger_entry_id: string | null;
  settlement_ledger_entry_id: string | null;
  hold_already_captured?: boolean;
  created_at: string;
  updated_at: string;
  processed_at: string | null;
  processed_by: string | null;
}

export interface SanitizedWithdrawalRow {
  id: string;
  user_id: string;
  role_context: WithdrawalRoleContext;
  request_type: WithdrawalRequestType;
  amount_paise: number;
  source_order_id: string | null;
  payout_method: WithdrawalPayoutMethod;
  upi_id: string | null;
  account_holder_name: string | null;
  bank_account_masked: string | null;
  ifsc_code_masked: string | null;
  status: WithdrawalStatus;
  utr_or_ref: string | null;
  payu_request_id: string | null;
  admin_note: string | null;
  hold_already_captured?: boolean;
  credit_issued_at?: string | null;
  source_order_code?: string | null;
  has_payu_payment_id?: boolean;
  created_at: string;
  updated_at: string;
  processed_at: string | null;
}

export function maskBankAccount(last4: string | null | undefined): string | null {
  const clean = (last4 ?? "").trim();
  if (!clean) return null;
  return `••••${clean.slice(-4)}`;
}

export function maskIfscCode(ifsc: string | null | undefined): string | null {
  const clean = (ifsc ?? "").trim().toUpperCase();
  if (clean.length < 4) return clean || null;
  return `${clean.slice(0, 4)}XXXX${clean.slice(-3)}`;
}

export function sanitizeWithdrawalForUser(
  row: RawWithdrawalRow
): SanitizedWithdrawalRow {
  const last4 =
    row.bank_account_number_last4 ||
    (row.bank_account_number ? row.bank_account_number.slice(-4) : null);

  return {
    id: row.id,
    user_id: row.user_id,
    role_context: row.role_context,
    request_type: row.request_type,
    amount_paise: row.amount_paise,
    source_order_id: row.source_order_id,
    payout_method: row.payout_method,
    upi_id: row.upi_id,
    account_holder_name: row.account_holder_name,
    bank_account_masked: maskBankAccount(last4),
    ifsc_code_masked: maskIfscCode(row.ifsc_code),
    status: row.status,
    utr_or_ref: row.utr_or_ref,
    payu_request_id: row.payu_request_id ?? null,
    admin_note: row.admin_note,
    hold_already_captured: Boolean(row.hold_already_captured),
    created_at: row.created_at,
    updated_at: row.updated_at,
    processed_at: row.processed_at,
  };
}

export function isManualPaidSourceRefund(params: {
  status: WithdrawalStatus;
  requestType?: WithdrawalRequestType;
  payuRequestId?: string | null;
}): boolean {
  return (
    params.requestType === "order_source_refund" &&
    params.status === "PAID" &&
    !params.payuRequestId?.trim()
  );
}

export function formatWithdrawalStatusLabel(
  status: WithdrawalStatus,
  requestType?: WithdrawalRequestType,
  options?: { payuRequestId?: string | null }
): string {
  switch (status) {
    case "PENDING":
      return "Pending Review";
    case "APPROVED_PROCESSING":
      return "Processing";
    case "PROCESSING_PAYU":
      return "Processing at PayU (5–7 biz days)";
    case "PAID":
      if (requestType === "order_source_refund") {
        if (options !== undefined && !options.payuRequestId?.trim()) {
          return "Marked Paid (Manual)";
        }
        return "Refunded";
      }
      return "Paid";
    case "FAILED":
      return "Failed";
    case "REJECTED":
      return "Rejected (Credits Returned)";
    case "CANCELLED":
      return "Cancelled (Credits Returned)";
    default:
      return status;
  }
}

export function formatWithdrawalTypeLabel(type: WithdrawalRequestType): string {
  switch (type) {
    case "driver_payout":
      return "Driver Payout";
    case "order_source_refund":
      return "Refund to Original Source";
    case "manual_bank_withdrawal":
      return "Manual Refund";
    default:
      return type;
  }
}

export type RefundStepState = "done" | "active" | "failed" | "cancelled" | "pending";

export interface RefundStepperStep {
  step: 1 | 2 | 3 | 4;
  title: string;
  state: RefundStepState;
  subtitle?: string | null;
  timestamp?: string | null;
  badgeRefLabel?: string | null;
  badgeRefValue?: string | null;
  payuNote?: string | null;
}

export interface RefundStepperState {
  branch: "normal" | "failed" | "cancelled";
  activeStep: 1 | 2 | 3 | 4;
  steps: RefundStepperStep[];
}

export function resolveRefundStepperState(params: {
  status: WithdrawalStatus;
  creditIssuedAt?: string | null;
  requestedAt?: string | null;
  processedAt?: string | null;
  payuRequestId?: string | null;
  utrOrRef?: string | null;
  adminNote?: string | null;
  hasPayuPaymentId?: boolean;
}): RefundStepperState {
  const {
    status,
    creditIssuedAt,
    requestedAt,
    processedAt,
    payuRequestId,
    utrOrRef,
    adminNote,
    hasPayuPaymentId = true,
  } = params;

  const isFailed = status === "FAILED";
  const isCancelledOrRejected = status === "CANCELLED" || status === "REJECTED";
  const isPaid = status === "PAID";
  const isProcessingPayu = status === "PROCESSING_PAYU";
  const hasPayuRequestId = Boolean(payuRequestId?.trim());
  const isManualPaid = isPaid && !hasPayuRequestId;

  const step3: RefundStepperStep = isPaid
    ? isManualPaid
      ? {
          step: 3,
          title: "Recorded manually by Admin",
          state: "done",
          subtitle: "Recorded manually by Admin (not automated via PayU API).",
          badgeRefLabel: null,
          badgeRefValue: null,
        }
      : {
          step: 3,
          title: "Processing at PayU / Bank",
          state: "done",
          subtitle: "Processed and confirmed by PayU.",
          badgeRefLabel: "PayU Request ID",
          badgeRefValue: payuRequestId!.trim(),
        }
    : isProcessingPayu
      ? {
          step: 3,
          title: "Processing at PayU / Bank",
          state: "active",
          subtitle: "Usually takes 5–7 business days (Mon–Fri) to reach your bank/UPI.",
          badgeRefLabel: payuRequestId ? "PayU Request ID" : null,
          badgeRefValue: payuRequestId ?? null,
          payuNote: adminNote ?? null,
          timestamp: processedAt ?? null,
        }
      : isFailed
        ? {
            step: 3,
            title: "Processing at PayU / Bank",
            state: "failed",
            subtitle: "Retry PayU Refund or Credits will be returned.",
            badgeRefLabel: payuRequestId ? "PayU Request ID" : null,
            badgeRefValue: payuRequestId ?? null,
            payuNote: adminNote ?? null,
            timestamp: processedAt ?? null,
          }
        : isCancelledOrRejected
          ? {
              step: 3,
              title: "Processing at PayU / Bank",
              state: "cancelled",
              subtitle:
                status === "CANCELLED"
                  ? "Request cancelled — credits returned to Food Direct Wallet."
                  : "Request rejected — credits returned to Food Direct Wallet.",
              payuNote: adminNote ?? null,
              timestamp: processedAt ?? null,
            }
          : {
              step: 3,
              title: "Processing at PayU / Bank",
              state: "active",
              subtitle:
                hasPayuPaymentId === false
                  ? "No PayU payment ID is linked to this order — awaiting manual admin review."
                  : "Queued for review before initiating refund with PayU.",
            };

  const finalRef =
    utrOrRef && utrOrRef !== payuRequestId
      ? utrOrRef
      : utrOrRef || payuRequestId || null;

  const step4: RefundStepperStep = isPaid
    ? isManualPaid
      ? {
          step: 4,
          title: "Credited to Bank / UPI",
          state: "done",
          subtitle: finalRef
            ? `Marked settled (Manual Ref: ${finalRef}) — verify bank/PayU dashboard if needed.`
            : "Marked settled manually — verify bank/PayU dashboard if needed.",
          timestamp: processedAt ?? null,
          badgeRefLabel: finalRef ? "Manual Ref / UTR" : null,
          badgeRefValue: finalRef,
        }
      : {
          step: 4,
          title: "Credited to Bank / UPI",
          state: "done",
          subtitle: "Confirmed refunded to your original payment source.",
          timestamp: processedAt ?? null,
          badgeRefLabel: finalRef ? "Bank ARN / RRN / UTR" : null,
          badgeRefValue: finalRef,
        }
    : {
        step: 4,
        title: "Credited to Bank / UPI",
        state: "pending",
        subtitle: "Waiting for bank confirmation.",
      };

  return {
    branch: isFailed ? "failed" : isCancelledOrRejected ? "cancelled" : "normal",
    activeStep: isPaid ? 4 : 3,
    steps: [
      {
        step: 1,
        title: "Refund Credit Issued",
        state: "done",
        subtitle:
          !creditIssuedAt && hasPayuPaymentId === false
            ? "No cancellation credit ledger entry found for this order ID."
            : "Cancellation credit added to your Food Direct Wallet.",
        timestamp: creditIssuedAt ?? null,
      },
      {
        step: 2,
        title: "Source Refund Requested",
        state: "done",
        subtitle: "Submitted to return funds to your original payment source.",
        timestamp: requestedAt ?? null,
      },
      step3,
      step4,
    ],
  };
}
