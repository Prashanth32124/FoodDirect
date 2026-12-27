import "server-only";

import {
  checkAndReassignStaleDriver,
  flagOrdersExceeding90MinDelay,
} from "@/lib/orders/delay-protection";
import { createOrGetRefundTicket } from "@/lib/orders/refund-policy";
import { createAdminClient } from "@/lib/supabase/admin";
import { creditWalletAtomic, releaseWalletHoldAtomic } from "@/lib/wallet";

export const UNPAID_ORDER_EXPIRY_MS = 15 * 60_000;

interface ExpirableOrderRow {
  id: string;
  order_code: string;
  customer_id: string;
  restaurant_id: string;
  status: string;
  total_paise: number;
  wallet_used_paise?: number | null;
  merchant_deadline_at: string | null;
  created_at?: string | null;
}

export interface ExpireUnconfirmedResult {
  expired_count: number;
  order_ids: string[];
  expired_unpaid_count: number;
  expired_unpaid_order_ids: string[];
  reassigned_driver_order_ids?: string[];
  delayed_90m_order_ids?: string[];
}

/**
 * Expires:
 * 1. `PAID_ESCROW` orders whose `merchant_deadline_at` has passed ->
 *    atomically flips to `CANCELLED_FREE` (`MERCHANT_TIMEOUT`) and issues an
 *    idempotent 100% refund under `refund_free_<orderId>`.
 * 2. Abandoned `CREATED` orders older than 15 minutes (`created_at < now - 15m`) ->
 *    atomically flips to `CANCELLED_FREE` (`PAYMENT_EXPIRED`) and releases any
 *    held refund credits under `release_exp_<orderId>`.
 */
export async function expireUnconfirmedOrders(options?: {
  restaurantIds?: string[];
  orderId?: string;
  customerId?: string;
}): Promise<ExpireUnconfirmedResult> {
  const admin = createAdminClient();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const unpaidCutoffMs = nowMs - UNPAID_ORDER_EXPIRY_MS;
  const unpaidCutoffIso = new Date(unpaidCutoffMs).toISOString();

  let paidQuery = admin
    .from("orders")
    .select(
      "id, order_code, customer_id, restaurant_id, status, total_paise, merchant_deadline_at"
    )
    .eq("status", "PAID_ESCROW")
    .lt("merchant_deadline_at", nowIso);

  if (options?.orderId) {
    paidQuery = paidQuery.eq("id", options.orderId);
  } else if (options?.customerId) {
    paidQuery = paidQuery.eq("customer_id", options.customerId);
  } else if (options?.restaurantIds && options.restaurantIds.length > 0) {
    paidQuery = paidQuery.in("restaurant_id", options.restaurantIds);
  }

  const { data, error } = await paidQuery;
  if (error) {
    throw new Error(`Failed to query expired orders: ${error.message}`);
  }

  const candidates = ((data ?? []) as ExpirableOrderRow[]).filter((order) => {
    if (order.status !== "PAID_ESCROW" || !order.merchant_deadline_at) {
      return false;
    }
    const deadlineMs = Date.parse(order.merchant_deadline_at);
    return Number.isFinite(deadlineMs) && deadlineMs < nowMs;
  });

  const expiredIds: string[] = [];

  for (const order of candidates) {
    const { data: transitioned, error: updateError } = await admin
      .from("orders")
      .update({
        status: "CANCELLED_FREE",
        cancel_stage: "MERCHANT_TIMEOUT",
      })
      .eq("id", order.id)
      .eq("status", "PAID_ESCROW")
      .select("id")
      .maybeSingle();

    if (updateError) {
      console.error("[FoodDirect][Expire] Failed to cancel timed-out order:", {
        orderId: order.id,
        error: updateError.message,
      });
      continue;
    }

    if (!transitioned) {
      continue;
    }

    await creditWalletAtomic({
      userId: order.customer_id,
      amountPaise: order.total_paise,
      entryType: "CREDIT",
      orderId: order.id,
      note: `Instant refund credit (merchant timeout) for order ${order.order_code}`,
      idempotencyKey: `refund_free_${order.id}`,
    });

    await createOrGetRefundTicket(admin, {
      orderId: order.id,
      customerId: order.customer_id,
      issueType: "MERCHANT_TIMEOUT",
      refundAmountPaise: order.total_paise,
      destination: "WALLET",
      status: "CREDITED",
      faultParty: "RESTAURANT",
      priority: 2,
      notes: `Auto-cancelled and 100% refunded after 3-minute restaurant timeout.`,
      idempotencyKey: `refund_free_${order.id}`,
      resolvedAt: new Date().toISOString(),
    });

    expiredIds.push(order.id);
  }

  // Expire abandoned CREATED orders older than 15 minutes (release any held refund credits)
  const expiredUnpaidIds: string[] = [];
  if (!options?.restaurantIds) {
    let unpaidQuery = admin
      .from("orders")
      .select(
        "id, order_code, customer_id, restaurant_id, status, total_paise, wallet_used_paise, merchant_deadline_at, created_at"
      )
      .eq("status", "CREATED")
      .lt("created_at", unpaidCutoffIso);

    if (options?.orderId) {
      unpaidQuery = unpaidQuery.eq("id", options.orderId);
    } else if (options?.customerId) {
      unpaidQuery = unpaidQuery.eq("customer_id", options.customerId);
    }

    const { data: unpaidData, error: unpaidError } = await unpaidQuery;
    if (unpaidError) {
      console.error("[FoodDirect][Expire] Failed to query stale CREATED orders:", {
        error: unpaidError.message,
      });
    } else {
      const unpaidCandidates = ((unpaidData ?? []) as ExpirableOrderRow[]).filter(
        (order) => {
          if (order.status !== "CREATED" || !order.created_at) {
            return false;
          }
          const createdMs = Date.parse(order.created_at);
          return Number.isFinite(createdMs) && createdMs < unpaidCutoffMs;
        }
      );

      for (const order of unpaidCandidates) {
        const { data: transitioned, error: updateError } = await admin
          .from("orders")
          .update({
            status: "CANCELLED_FREE",
            cancel_stage: "PAYMENT_EXPIRED",
          })
          .eq("id", order.id)
          .eq("status", "CREATED")
          .select("id")
          .maybeSingle();

        if (updateError) {
          console.error("[FoodDirect][Expire] Failed to expire CREATED order:", {
            orderId: order.id,
            error: updateError.message,
          });
          continue;
        }

        if (!transitioned) {
          continue;
        }

        const heldPaise =
          typeof order.wallet_used_paise === "number" ? order.wallet_used_paise : 0;
        if (heldPaise > 0) {
          try {
            await releaseWalletHoldAtomic({
              userId: order.customer_id,
              amountPaise: heldPaise,
              orderId: order.id,
              note: `Released held refund credits (payment expired) for order ${order.order_code}`,
              idempotencyKey: `release_exp_${order.id}`,
            });
          } catch (releaseErr) {
            const errMsg =
              releaseErr instanceof Error ? releaseErr.message : String(releaseErr);
            const errCode =
              releaseErr && typeof releaseErr === "object" && "code" in releaseErr
                ? String((releaseErr as { code?: unknown }).code ?? "")
                : "";
            if (
              errMsg.includes("INSUFFICIENT_HELD_BALANCE") ||
              errCode === "INSUFFICIENT_HELD_BALANCE"
            ) {
              const { data: ledgerRows } = await admin
                .from("wallet_ledger")
                .select("idempotency_key, entry_type, amount_paise")
                .eq("order_id", order.id)
                .in("idempotency_key", [
                  `capture_${order.id}`,
                  `release_exp_${order.id}`,
                ]);
              console.warn(
                "[FoodDirect][Expire] INSUFFICIENT_HELD_BALANCE releasing expired CREATED order hold; continuing batch:",
                {
                  orderId: order.id,
                  orderCode: order.order_code,
                  heldPaise,
                  existingLedgerKeys: (ledgerRows ?? []).map((r) =>
                    (r as { idempotency_key: string }).idempotency_key
                  ),
                }
              );
            } else {
              throw releaseErr;
            }
          }
        }

        expiredUnpaidIds.push(order.id);
      }
    }
  }

  const reassignResult = !options?.restaurantIds
    ? await checkAndReassignStaleDriver(admin, {
        orderId: options?.orderId,
        nowMs,
      })
    : { reassigned_order_ids: [] };

  const delay90mResult = !options?.restaurantIds
    ? await flagOrdersExceeding90MinDelay(admin, {
        orderId: options?.orderId,
        nowMs,
      })
    : { flagged_order_ids: [] };

  return {
    expired_count: expiredIds.length,
    order_ids: expiredIds,
    expired_unpaid_count: expiredUnpaidIds.length,
    expired_unpaid_order_ids: expiredUnpaidIds,
    reassigned_driver_order_ids: reassignResult.reassigned_order_ids,
    delayed_90m_order_ids: delay90mResult.flagged_order_ids,
  };
}
