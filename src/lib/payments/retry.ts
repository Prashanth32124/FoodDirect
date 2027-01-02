import "server-only";

import { assertPositiveInt } from "@/lib/money";
import { disburseInstantPayout } from "@/lib/payments/payouts";
import {
  notifyCustomerOutForDelivery,
  scheduleNonBlocking,
} from "@/lib/push-notifications";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OrderStatus, PayoutStatus } from "@/types/database";

export const MAX_AUTO_PAYOUT_RETRIES = 3;
export const STALE_INITIATED_MS = 5 * 60 * 1000;

export function isStaleInitiated(
  updatedAt: string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!updatedAt) return false;
  const parsed = Date.parse(updatedAt);
  if (!Number.isFinite(parsed)) return false;
  return parsed < nowMs - STALE_INITIATED_MS;
}

export type RetryPayoutResult =
  | {
      ok: true;
      transfer_id: string;
      order_id: string;
      status: "SUCCESS";
      pg_transfer_ref: string;
      order_advanced: boolean;
    }
  | {
      ok: false;
      transfer_id: string;
      order_id?: string;
      code:
        | "NOT_FOUND"
        | "ALREADY_SETTLED"
        | "TRANSFER_VOIDED"
        | "PAYOUT_IN_PROGRESS"
        | "ORDER_CANCELLED_NO_PAYOUT"
        | "MAX_RETRIES_REACHED"
        | "MERCHANT_PAYOUT_NOT_CONFIGURED"
        | "PAYOUT_TEMPORARY_ERROR"
        | "DB_ERROR";
      error: string;
      httpStatus: number;
      status?: PayoutStatus;
      retry_count?: number;
    };

export interface RetryBatchSummary {
  processed: number;
  succeeded: number;
  retried: number;
  failed: number;
}

interface TransferRow {
  id: string;
  order_id: string;
  recipient_type: string;
  recipient_id: string;
  amount_paise: number;
  status: PayoutStatus;
  retry_count: number;
  idempotency_key: string;
  pg_transfer_ref: string | null;
  last_error: string | null;
  updated_at: string;
}

interface OrderBrief {
  id: string;
  order_code: string;
  restaurant_id: string;
  status: OrderStatus;
  qr_scanned_at: string | null;
}

interface RestaurantBrief {
  id: string;
  name: string;
  pg_beneficiary_id: string | null;
}

/**
 * If `idempotencyKey` is a Counter QR transfer (`payout_*`), conditionally advances
 * the linked order from `DRIVER_AT_RESTAURANT` / `QR_SCANNED_PAID` -> `OUT_FOR_DELIVERY`.
 * Leaves `cancel_*` transfers untouched at `CANCELLED_POST_ACCEPT`.
 */
export async function advanceOrderIfCounterQrPayout(
  admin: ReturnType<typeof createAdminClient>,
  orderId: string,
  idempotencyKey: string,
  settledAtIso: string
): Promise<boolean> {
  if (!idempotencyKey.startsWith("payout_")) {
    return false;
  }

  const { data: orderData } = await admin
    .from("orders")
    .select(
      "id, order_code, customer_id, status, qr_scanned_at, pickup_bill_photo_url"
    )
    .eq("id", orderId)
    .maybeSingle();

  const order = orderData as {
    id: string;
    order_code?: string;
    customer_id?: string | null;
    status: OrderStatus;
    qr_scanned_at: string | null;
    pickup_bill_photo_url?: string | null;
  } | null;

  if (
    !order ||
    (order.status !== "DRIVER_AT_RESTAURANT" &&
      order.status !== "QR_SCANNED_PAID")
  ) {
    return false;
  }

  const hasPickupPhoto = Boolean(order.pickup_bill_photo_url);
  const targetStatus: OrderStatus = hasPickupPhoto
    ? "OUT_FOR_DELIVERY"
    : "QR_SCANNED_PAID";

  const { data: updated } = await admin
    .from("orders")
    .update({
      status: targetStatus,
      qr_scanned_at: order.qr_scanned_at ?? settledAtIso,
    })
    .eq("id", orderId)
    .in("status", ["DRIVER_AT_RESTAURANT", "QR_SCANNED_PAID"])
    .select("id")
    .maybeSingle();

  if (updated && hasPickupPhoto && order.customer_id) {
    scheduleNonBlocking(async () => {
      await notifyCustomerOutForDelivery({
        orderId: order.id,
        orderCode: order.order_code ?? order.id,
        customerId: order.customer_id as string,
      });
    });
  }

  return Boolean(updated);
}

/**
 * Atomically locks and retries a restaurant payout transfer under its exact
 * stored `idempotency_key` and integer `amount_paise`.
 * Safeguard #2: wraps `disburseInstantPayout` in try/catch so thrown errors
 * always revert `status` from `INITIATED` to `RETRY` (or `FAILED` at max retries).
 */
export async function retryPayoutTransfer(
  transferId: string,
  options?: { allowFailedManualRetry?: boolean }
): Promise<RetryPayoutResult> {
  const admin = createAdminClient();

  const { data: transferData, error: fetchError } = await admin
    .from("payout_transfers")
    .select(
      "id, order_id, recipient_type, recipient_id, amount_paise, status, retry_count, idempotency_key, pg_transfer_ref, last_error, updated_at"
    )
    .eq("id", transferId)
    .maybeSingle();

  if (fetchError) {
    return {
      ok: false,
      transfer_id: transferId,
      code: "DB_ERROR",
      error: fetchError.message,
      httpStatus: 500,
    };
  }

  const transfer = transferData as TransferRow | null;
  if (!transfer) {
    return {
      ok: false,
      transfer_id: transferId,
      code: "NOT_FOUND",
      error: "Payout transfer not found.",
      httpStatus: 404,
    };
  }

  if (transfer.status === "SUCCESS" || transfer.status === "MANUAL_PAID") {
    return {
      ok: false,
      transfer_id: transfer.id,
      order_id: transfer.order_id,
      code: "ALREADY_SETTLED",
      error: "This payout transfer has already been settled.",
      httpStatus: 409,
      status: transfer.status,
    };
  }

  if (transfer.status === "VOIDED") {
    return {
      ok: false,
      transfer_id: transfer.id,
      order_id: transfer.order_id,
      code: "TRANSFER_VOIDED",
      error: "This payout transfer was voided and cannot be retried.",
      httpStatus: 409,
      status: transfer.status,
    };
  }

  const nowMs = Date.now();
  const staleInitiated =
    transfer.status === "INITIATED" && isStaleInitiated(transfer.updated_at, nowMs);

  if (transfer.status === "INITIATED" && !staleInitiated) {
    return {
      ok: false,
      transfer_id: transfer.id,
      order_id: transfer.order_id,
      code: "PAYOUT_IN_PROGRESS",
      error: "A payout attempt is already in progress for this transfer.",
      httpStatus: 409,
      status: transfer.status,
    };
  }

  // Never disburse or mark settled for unpaid or Stage-1 cancelled orders
  const { data: precheckOrderData } = await admin
    .from("orders")
    .select("id, order_code, restaurant_id, status, qr_scanned_at")
    .eq("id", transfer.order_id)
    .maybeSingle();

  const precheckOrder = precheckOrderData as OrderBrief | null;
  if (
    precheckOrder &&
    (precheckOrder.status === "CANCELLED_FREE" ||
      precheckOrder.status === "CREATED")
  ) {
    return {
      ok: false,
      transfer_id: transfer.id,
      order_id: transfer.order_id,
      code: "ORDER_CANCELLED_NO_PAYOUT",
      error: `Cannot disburse payout because order is ${precheckOrder.status}.`,
      httpStatus: 409,
      status: transfer.status,
    };
  }

  if (transfer.status === "FAILED" && !options?.allowFailedManualRetry) {
    return {
      ok: false,
      transfer_id: transfer.id,
      order_id: transfer.order_id,
      code: "MAX_RETRIES_REACHED",
      error: "Transfer reached maximum automatic retries. Use manual retry or UTR override.",
      httpStatus: 409,
      status: transfer.status,
      retry_count: transfer.retry_count,
    };
  }

  const allowedStatuses: PayoutStatus[] = options?.allowFailedManualRetry
    ? ["RETRY", "FAILED"]
    : ["RETRY"];

  // Atomic conditional lock to prevent double-payout under concurrent retries/cron
  const staleCutoffIso = new Date(nowMs - STALE_INITIATED_MS).toISOString();
  const lockQuery = staleInitiated
    ? admin
        .from("payout_transfers")
        .update({ status: "INITIATED", updated_at: new Date(nowMs).toISOString() })
        .eq("id", transfer.id)
        .eq("status", "INITIATED")
        .lt("updated_at", staleCutoffIso)
    : admin
        .from("payout_transfers")
        .update({ status: "INITIATED", updated_at: new Date(nowMs).toISOString(), last_error: null })
        .eq("id", transfer.id)
        .in("status", allowedStatuses);

  const { data: lockedData, error: lockError } = await lockQuery
    .select(
      "id, order_id, recipient_type, recipient_id, amount_paise, retry_count, idempotency_key"
    )
    .maybeSingle();

  if (lockError) {
    return {
      ok: false,
      transfer_id: transfer.id,
      order_id: transfer.order_id,
      code: "DB_ERROR",
      error: lockError.message,
      httpStatus: 500,
    };
  }

  const locked = lockedData as {
    id: string;
    order_id: string;
    recipient_type: string;
    recipient_id: string;
    amount_paise: number;
    retry_count: number;
    idempotency_key: string;
  } | null;

  if (!locked) {
    return {
      ok: false,
      transfer_id: transfer.id,
      order_id: transfer.order_id,
      code: "PAYOUT_IN_PROGRESS",
      error: "Another retry attempt acquired the lock for this transfer.",
      httpStatus: 409,
    };
  }

  const order = precheckOrder;
  const restaurantId = order?.restaurant_id ?? locked.recipient_id;

  const { data: restData } = await admin
    .from("restaurants")
    .select("id, name, pg_beneficiary_id")
    .eq("id", restaurantId)
    .maybeSingle();

  const restaurant = restData as RestaurantBrief | null;
  const beneficiaryId = restaurant?.pg_beneficiary_id?.trim() ?? "";

  if (beneficiaryId.length === 0) {
    await admin
      .from("payout_transfers")
      .update({
        status: "FAILED",
        last_error: "MERCHANT_PAYOUT_NOT_CONFIGURED",
      })
      .eq("id", locked.id);

    return {
      ok: false,
      transfer_id: locked.id,
      order_id: locked.order_id,
      code: "MERCHANT_PAYOUT_NOT_CONFIGURED",
      error: "Merchant payout beneficiary ID is not configured.",
      httpStatus: 400,
      status: "FAILED",
      retry_count: locked.retry_count,
    };
  }

  assertPositiveInt(locked.amount_paise, "amount_paise");

  // Safeguard #2: Never leave transfer stuck in INITIATED if provider throws unexpectedly
  let payoutResult;
  try {
    payoutResult = await disburseInstantPayout({
      beneficiaryId,
      amountPaise: locked.amount_paise,
      idempotencyKey: locked.idempotency_key,
      orderCode: order?.order_code ?? locked.order_id,
      restaurantName: restaurant?.name ?? "Restaurant",
    });
  } catch (err) {
    payoutResult = {
      ok: false as const,
      error:
        err instanceof Error
          ? err.message
          : "Unexpected payout disbursement error.",
      status: "RETRY" as const,
    };
  }

  if (payoutResult.ok) {
    const settledAtIso = new Date().toISOString();
    await admin
      .from("payout_transfers")
      .update({
        status: "SUCCESS",
        pg_transfer_ref: payoutResult.pg_transfer_ref,
        last_error: null,
      })
      .eq("id", locked.id);

    const orderAdvanced = await advanceOrderIfCounterQrPayout(
      admin,
      locked.order_id,
      locked.idempotency_key,
      settledAtIso
    );

    return {
      ok: true,
      transfer_id: locked.id,
      order_id: locked.order_id,
      status: "SUCCESS",
      pg_transfer_ref: payoutResult.pg_transfer_ref,
      order_advanced: orderAdvanced,
    };
  }

  const nextRetryCount = (locked.retry_count ?? 0) + 1;
  const nextStatus: PayoutStatus =
    nextRetryCount >= MAX_AUTO_PAYOUT_RETRIES ? "FAILED" : "RETRY";

  await admin
    .from("payout_transfers")
    .update({
      status: nextStatus,
      retry_count: nextRetryCount,
      last_error: payoutResult.error,
    })
    .eq("id", locked.id);

  return {
    ok: false,
    transfer_id: locked.id,
    order_id: locked.order_id,
    code: "PAYOUT_TEMPORARY_ERROR",
    error: payoutResult.error,
    httpStatus: 502,
    status: nextStatus,
    retry_count: nextRetryCount,
  };
}

/**
 * Sequentially retries all eligible `RETRY` transfers with `retry_count < MAX_AUTO_PAYOUT_RETRIES`.
 */
export async function retryEligiblePendingPayouts(): Promise<RetryBatchSummary> {
  const admin = createAdminClient();
  const { data: pendingRows, error } = await admin
    .from("payout_transfers")
    .select("id, retry_count, updated_at")
    .eq("status", "RETRY")
    .order("updated_at", { ascending: true });

  if (error || !pendingRows) {
    return { processed: 0, succeeded: 0, retried: 0, failed: 0 };
  }

  const eligible = (
    pendingRows as Array<{ id: string; retry_count: number; updated_at: string }>
  ).filter((row) => row.retry_count < MAX_AUTO_PAYOUT_RETRIES);

  const summary: RetryBatchSummary = {
    processed: 0,
    succeeded: 0,
    retried: 0,
    failed: 0,
  };

  for (const row of eligible) {
    summary.processed += 1;
    const result = await retryPayoutTransfer(row.id, {
      allowFailedManualRetry: false,
    });
    if (result.ok) {
      summary.succeeded += 1;
    } else if (result.status === "FAILED") {
      summary.failed += 1;
    } else if (result.status === "RETRY") {
      summary.retried += 1;
    }
  }

  return summary;
}
