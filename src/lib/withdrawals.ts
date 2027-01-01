/**
 * Pure validation, constants, and masking helpers for Withdrawal & Source Refund requests.
 * No server-only imports so web UI, API routes, and unit tests can share these rules.
 */

export const MIN_DRIVER_PAYOUT_PAISE = 5000; // ₹50.00
export const MIN_SOURCE_REFUND_PAISE = 100; // ₹1.00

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
  created_at: string;
  updated_at: string;
  processed_at: string | null;
}

export function maskBankAccount(last4: string | null | undefined): string | null {
  const clean = (last4 ?? "").trim();
  if (!clean) return null;
  return `XXXX${clean.slice(-4)}`;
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
    created_at: row.created_at,
    updated_at: row.updated_at,
    processed_at: row.processed_at,
  };
}

export function formatWithdrawalStatusLabel(
  status: WithdrawalStatus,
  requestType?: WithdrawalRequestType
): string {
  switch (status) {
    case "PENDING":
      return "Pending Review";
    case "APPROVED_PROCESSING":
      return "Processing";
    case "PROCESSING_PAYU":
      return "Processing at PayU (5–7 biz days)";
    case "PAID":
      return requestType === "order_source_refund" ? "Refunded" : "Paid";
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
