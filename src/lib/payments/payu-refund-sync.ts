import "server-only";

import {
  checkPayuActionStatus,
  type PayuActionStatusResult,
} from "@/lib/payments/payu";
import { createAdminClient } from "@/lib/supabase/admin";
import { captureWalletHoldAtomic } from "@/lib/wallet";
import {
  sanitizeWithdrawalForUser,
  type RawWithdrawalRow,
  type SanitizedWithdrawalRow,
} from "@/lib/withdrawals";

export interface SyncWithdrawalPayuResult {
  ok: boolean;
  status: number;
  idempotent?: boolean;
  not_found?: boolean;
  withdrawal?: SanitizedWithdrawalRow;
  payu_status?: PayuActionStatusResult | null;
  message?: string;
  error?: string;
  code?: string;
}

const RECONCILABLE_STATUSES = [
  "PROCESSING_PAYU",
  "APPROVED_PROCESSING",
  "FAILED",
  "PENDING",
];

/**
 * Reconciles a PayU source refund strictly server-to-server using `check_action_status`.
 * - Only marks `PAID` (and captures wallet HOLD) when PayU confirms refund success.
 * - Marks `FAILED` (keeping wallet HOLD intact for retry or manual reject/release) on failure.
 * - Leaves `PROCESSING_PAYU` untouched when still pending/queued.
 */
export async function syncWithdrawalWithPayuStatus(params: {
  withdrawalId?: string;
  payuRequestId?: string;
  actorUserId?: string | null;
}): Promise<SyncWithdrawalPayuResult> {
  const admin = createAdminClient();
  let existing: RawWithdrawalRow | null = null;

  if (params.withdrawalId) {
    const { data, error } = await admin
      .from("withdrawal_requests")
      .select("*")
      .eq("id", params.withdrawalId)
      .maybeSingle();
    if (error) {
      return { ok: false, status: 500, error: error.message, code: "DB_ERROR" };
    }
    existing = data as RawWithdrawalRow | null;
  } else if (params.payuRequestId) {
    const reqId = params.payuRequestId.trim();
    const { data, error } = await admin
      .from("withdrawal_requests")
      .select("*")
      .eq("payu_request_id", reqId)
      .maybeSingle();
    if (error) {
      return { ok: false, status: 500, error: error.message, code: "DB_ERROR" };
    }
    existing = data as RawWithdrawalRow | null;

    if (!existing) {
      const { data: fallbackRow } = await admin
        .from("withdrawal_requests")
        .select("*")
        .eq("utr_or_ref", reqId)
        .maybeSingle();
      existing = fallbackRow as RawWithdrawalRow | null;
    }
  }

  if (!existing) {
    return {
      ok: false,
      status: 404,
      not_found: true,
      error: "Withdrawal request not found.",
      code: "NOT_FOUND",
    };
  }

  if (
    existing.status === "PAID" ||
    existing.status === "REJECTED" ||
    existing.status === "CANCELLED"
  ) {
    return {
      ok: true,
      status: 200,
      idempotent: true,
      withdrawal: sanitizeWithdrawalForUser(existing),
      payu_status: null,
      message: `Request is already ${existing.status}.`,
    };
  }

  const effectiveRequestId =
    existing.payu_request_id?.trim() ||
    params.payuRequestId?.trim() ||
    (existing.utr_or_ref && /^\d+$/.test(existing.utr_or_ref.trim())
      ? existing.utr_or_ref.trim()
      : "");

  if (!effectiveRequestId) {
    return {
      ok: false,
      status: 400,
      error: "No PayU request_id is recorded on this request yet.",
      code: "MISSING_PAYU_REQUEST_ID",
    };
  }

  const payuStatus = await checkPayuActionStatus(effectiveRequestId);
  if (!payuStatus.ok) {
    return {
      ok: false,
      status: 502,
      error: payuStatus.error ?? "Failed to check PayU refund status.",
      code: "PAYU_STATUS_CHECK_FAILED",
      payu_status: payuStatus,
    };
  }

  const nowIso = new Date().toISOString();

  if (payuStatus.refund_status === "success") {
    const finalRef = payuStatus.best_ref || effectiveRequestId;
    const { data: locked } = await admin
      .from("withdrawal_requests")
      .update({
        status: "PAID",
        payu_request_id: effectiveRequestId,
        utr_or_ref: finalRef,
        admin_note: payuStatus.raw_msg || "Refund confirmed by PayU.",
        processed_at: nowIso,
        ...(params.actorUserId ? { processed_by: params.actorUserId } : {}),
      })
      .eq("id", existing.id)
      .in("status", RECONCILABLE_STATUSES)
      .select("*")
      .maybeSingle();

    if (!locked) {
      const { data: latest } = await admin
        .from("withdrawal_requests")
        .select("*")
        .eq("id", existing.id)
        .maybeSingle();
      return {
        ok: true,
        status: 200,
        idempotent: true,
        withdrawal: sanitizeWithdrawalForUser(
          (latest ?? existing) as RawWithdrawalRow
        ),
        payu_status: payuStatus,
        message: "Refund was already reconciled.",
      };
    }

    const debitRow = await captureWalletHoldAtomic({
      userId: existing.user_id,
      amountPaise: existing.amount_paise,
      orderId: existing.source_order_id ?? null,
      note: `PayU source refund confirmed (${finalRef})`,
      idempotencyKey: `wd_debit_${existing.id}`,
    });

    const { data: finalRow } = await admin
      .from("withdrawal_requests")
      .update({ settlement_ledger_entry_id: debitRow.id })
      .eq("id", existing.id)
      .select("*")
      .single();

    return {
      ok: true,
      status: 200,
      withdrawal: sanitizeWithdrawalForUser(
        (finalRow ?? locked) as RawWithdrawalRow
      ),
      payu_status: payuStatus,
      message: `Refund confirmed by PayU (Ref: ${finalRef}).`,
    };
  }

  if (payuStatus.refund_status === "failure") {
    const { data: failedRow } = await admin
      .from("withdrawal_requests")
      .update({
        status: "FAILED",
        payu_request_id: effectiveRequestId,
        admin_note:
          payuStatus.raw_msg ||
          "PayU reported refund failure. Retry or release hold back to credits.",
        processed_at: nowIso,
        ...(params.actorUserId ? { processed_by: params.actorUserId } : {}),
      })
      .eq("id", existing.id)
      .in("status", RECONCILABLE_STATUSES)
      .select("*")
      .maybeSingle();

    return {
      ok: true,
      status: 200,
      withdrawal: sanitizeWithdrawalForUser(
        (failedRow ?? existing) as RawWithdrawalRow
      ),
      payu_status: payuStatus,
      message:
        payuStatus.raw_msg ||
        "PayU reported refund failure. Retry or release hold.",
    };
  }

  // Still pending/queued at PayU — ensure payu_request_id & PROCESSING_PAYU are saved
  const { data: pendingRow } = await admin
    .from("withdrawal_requests")
    .update({
      status: "PROCESSING_PAYU",
      payu_request_id: effectiveRequestId,
    })
    .eq("id", existing.id)
    .in("status", RECONCILABLE_STATUSES)
    .select("*")
    .maybeSingle();

  return {
    ok: true,
    status: 200,
    withdrawal: sanitizeWithdrawalForUser(
      (pendingRow ?? existing) as RawWithdrawalRow
    ),
    payu_status: payuStatus,
    message:
      "Still processing at PayU (usually 5–7 business days to reach bank).",
  };
}
