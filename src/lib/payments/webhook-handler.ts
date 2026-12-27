import "server-only";

import { z } from "zod";
import { rupeesToPaise } from "@/lib/money";
import { dispatchMerchantNewOrderAlert } from "@/lib/notifications";
import { verifyCashfreeWebhookSignature } from "@/lib/payments/provider";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  captureWalletHoldAtomic,
  creditWalletAtomic,
  releaseWalletHoldAtomic,
} from "@/lib/wallet";
import type { OrderStatus, WalletTopupStatus } from "@/types/database";

const uuidSchema = z.string().uuid();
const topupOrderIdSchema = z.string().regex(/^topup_[a-f0-9]{32}$/);

const POST_ESCROW_STATUSES: ReadonlySet<OrderStatus> = new Set([
  "PAID_ESCROW",
  "CONFIRMED",
  "DRIVER_ASSIGNED",
  "DRIVER_AT_RESTAURANT",
  "QR_SCANNED_PAID",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
]);

const UNPAID_CANCEL_STAGES: ReadonlySet<string> = new Set([
  "CUSTOMER_STAGE_1_PRE_PAY",
  "PAYMENT_FAILED",
  "PAYMENT_EXPIRED",
  "PAYMENT_INIT_FAILED",
  "WALLET_HOLD_FAILED",
  "LATE_PAYMENT_REFUNDED",
]);

interface WebhookOrderRow {
  id: string;
  customer_id: string;
  status: OrderStatus;
  wallet_used_paise: number;
  upi_paid_paise: number;
  total_paise: number;
  cancel_stage: string | null;
}

interface WebhookTopupRow {
  id: string;
  user_id: string;
  amount_paise: number;
  status: WalletTopupStatus;
}

export interface WebhookProcessResult {
  status: number;
  body: Record<string, unknown>;
}

interface CashfreeWebhookPayload {
  type?: string;
  data?: {
    order?: {
      order_id?: string;
      order_amount?: string | number;
      order_currency?: string;
    };
    payment?: {
      cf_payment_id?: string | number;
      payment_amount?: string | number;
      payment_currency?: string;
      payment_status?: string;
    };
  };
}

async function handleWalletTopupWebhook(
  eventType: string,
  topupOrderId: string,
  payload: CashfreeWebhookPayload
): Promise<WebhookProcessResult> {
  const validTopupId = topupOrderIdSchema.safeParse(topupOrderId);
  if (!validTopupId.success) {
    return {
      status: 400,
      body: { error: "Invalid top-up order_id.", code: "INVALID_ORDER_ID" },
    };
  }

  const admin = createAdminClient();
  const { data: topupData, error: fetchError } = await admin
    .from("wallet_topup_orders")
    .select("id, user_id, amount_paise, status")
    .eq("id", validTopupId.data)
    .maybeSingle();

  if (fetchError) {
    return {
      status: 500,
      body: { error: fetchError.message, code: "DB_ERROR" },
    };
  }

  const topup = topupData as WebhookTopupRow | null;
  if (!topup) {
    return {
      status: 404,
      body: { error: "Wallet top-up order not found.", code: "TOPUP_NOT_FOUND" },
    };
  }

  if (eventType === "PAYMENT_SUCCESS_WEBHOOK") {
    const rawCurrency =
      payload.data?.payment?.payment_currency ??
      payload.data?.order?.order_currency;
    if (
      rawCurrency !== undefined &&
      rawCurrency !== null &&
      String(rawCurrency).trim().toUpperCase() !== "INR"
    ) {
      return {
        status: 400,
        body: {
          error: "Webhook payment currency must be INR.",
          code: "CURRENCY_MISMATCH",
        },
      };
    }

    const rawAmount =
      payload.data?.payment?.payment_amount ?? payload.data?.order?.order_amount;
    if (rawAmount === undefined || rawAmount === null) {
      return {
        status: 400,
        body: {
          error: "Missing payment amount in webhook payload.",
          code: "AMOUNT_MISSING",
        },
      };
    }

    let reportedPaise: number;
    try {
      reportedPaise = rupeesToPaise(String(rawAmount));
    } catch {
      return {
        status: 400,
        body: {
          error: "Invalid payment amount format in webhook payload.",
          code: "INVALID_AMOUNT",
        },
      };
    }

    if (reportedPaise !== topup.amount_paise) {
      return {
        status: 400,
        body: {
          error: "Webhook payment amount does not match top-up amount.",
          code: "AMOUNT_MISMATCH",
        },
      };
    }

    const cfPaymentId =
      payload.data?.payment?.cf_payment_id !== undefined
        ? String(payload.data.payment.cf_payment_id)
        : null;

    const { data: transitioned, error: updateError } = await admin
      .from("wallet_topup_orders")
      .update({
        status: "PAID",
        ...(cfPaymentId ? { cf_payment_id: cfPaymentId } : {}),
      })
      .eq("id", topup.id)
      .eq("status", "PENDING")
      .select("id, status")
      .maybeSingle();

    if (updateError) {
      return {
        status: 500,
        body: { error: updateError.message, code: "DB_ERROR" },
      };
    }

    // Unified idempotency key `cf_topup_<id>` shared with POST /api/wallet/topup/verify
    // guarantees wallet is credited EXACTLY once even if both webhook & verify fire.
    if (transitioned || topup.status === "PAID") {
      await creditWalletAtomic({
        userId: topup.user_id,
        amountPaise: topup.amount_paise,
        entryType: "CREDIT",
        orderId: null,
        note: `Wallet top-up via Cashfree (${topup.id})`,
        idempotencyKey: `cf_topup_${topup.id}`,
      });
    }

    return {
      status: 200,
      body: {
        ok: true,
        topup_order_id: topup.id,
        status: transitioned ? "PAID" : topup.status,
        idempotent: !transitioned,
      },
    };
  }

  // PAYMENT_FAILED_WEBHOOK or PAYMENT_USER_DROPPED_WEBHOOK
  const { data: transitioned, error: failError } = await admin
    .from("wallet_topup_orders")
    .update({ status: "FAILED" })
    .eq("id", topup.id)
    .eq("status", "PENDING")
    .select("id, status")
    .maybeSingle();

  if (failError) {
    return {
      status: 500,
      body: { error: failError.message, code: "DB_ERROR" },
    };
  }

  return {
    status: 200,
    body: {
      ok: true,
      topup_order_id: topup.id,
      status: transitioned ? "FAILED" : topup.status,
      idempotent: !transitioned,
    },
  };
}

/**
 * Shared Cashfree webhook processor invoked by BOTH `/api/webhooks/cashfree`
 * and `/api/payments/mock-complete`, guaranteeing identical signature verification,
 * amount matching, and crash-healing idempotent wallet hold capture/release.
 */
export async function processSignedCashfreeWebhook(input: {
  rawBody: string;
  timestamp: string | null;
  signature: string | null;
}): Promise<WebhookProcessResult> {
  if (
    !verifyCashfreeWebhookSignature(
      input.rawBody,
      input.timestamp,
      input.signature
    )
  ) {
    return {
      status: 401,
      body: { error: "Invalid webhook signature.", code: "INVALID_SIGNATURE" },
    };
  }

  let payload: CashfreeWebhookPayload;
  try {
    payload = JSON.parse(input.rawBody) as CashfreeWebhookPayload;
  } catch {
    return {
      status: 400,
      body: { error: "Invalid webhook JSON body.", code: "INVALID_JSON" },
    };
  }

  const eventType = payload.type;
  if (!eventType || typeof eventType !== "string") {
    return {
      status: 400,
      body: { error: "Missing webhook event type.", code: "MISSING_EVENT_TYPE" },
    };
  }

  if (
    eventType !== "PAYMENT_SUCCESS_WEBHOOK" &&
    eventType !== "PAYMENT_FAILED_WEBHOOK" &&
    eventType !== "PAYMENT_USER_DROPPED_WEBHOOK"
  ) {
    return {
      status: 200,
      body: { ok: true, ignored: true, type: eventType },
    };
  }

  const orderIdRaw = payload.data?.order?.order_id;
  if (typeof orderIdRaw === "string" && orderIdRaw.startsWith("topup_")) {
    return handleWalletTopupWebhook(eventType, orderIdRaw, payload);
  }

  const validOrderId = uuidSchema.safeParse(orderIdRaw);
  if (!validOrderId.success) {
    return {
      status: 400,
      body: { error: "Invalid or missing order_id.", code: "INVALID_ORDER_ID" },
    };
  }

  const admin = createAdminClient();
  const { data: orderData, error: fetchError } = await admin
    .from("orders")
    .select(
      "id, customer_id, status, wallet_used_paise, upi_paid_paise, total_paise, cancel_stage"
    )
    .eq("id", validOrderId.data)
    .maybeSingle();

  if (fetchError) {
    return {
      status: 500,
      body: { error: fetchError.message, code: "DB_ERROR" },
    };
  }

  const order = orderData as WebhookOrderRow | null;
  if (!order) {
    return {
      status: 404,
      body: { error: "Order not found.", code: "ORDER_NOT_FOUND" },
    };
  }

  if (eventType === "PAYMENT_SUCCESS_WEBHOOK") {
    // Reject non-INR currency payloads
    const rawCurrency =
      payload.data?.payment?.payment_currency ??
      payload.data?.order?.order_currency;
    if (
      rawCurrency !== undefined &&
      rawCurrency !== null &&
      String(rawCurrency).trim().toUpperCase() !== "INR"
    ) {
      return {
        status: 400,
        body: {
          error: "Webhook payment currency must be INR.",
          code: "CURRENCY_MISMATCH",
        },
      };
    }

    // Fintech Guard #2: Verify reported payment amount matches order.upi_paid_paise
    const rawAmount =
      payload.data?.payment?.payment_amount ?? payload.data?.order?.order_amount;
    if (rawAmount === undefined || rawAmount === null) {
      return {
        status: 400,
        body: {
          error: "Missing payment amount in webhook payload.",
          code: "AMOUNT_MISSING",
        },
      };
    }

    let reportedPaise: number;
    try {
      reportedPaise = rupeesToPaise(String(rawAmount));
    } catch {
      return {
        status: 400,
        body: {
          error: "Invalid payment amount format in webhook payload.",
          code: "INVALID_AMOUNT",
        },
      };
    }

    if (reportedPaise !== order.upi_paid_paise) {
      return {
        status: 400,
        body: {
          error: "Webhook payment amount does not match order upi_paid_paise.",
          code: "AMOUNT_MISMATCH",
        },
      };
    }

    const merchantDeadline = new Date(Date.now() + 3 * 60_000).toISOString();
    const { data: transitioned, error: updateError } = await admin
      .from("orders")
      .update({
        status: "PAID_ESCROW",
        merchant_deadline_at: merchantDeadline,
      })
      .eq("id", order.id)
      .eq("status", "CREATED")
      .select("id, status")
      .maybeSingle();

    if (updateError) {
      return {
        status: 500,
        body: { error: updateError.message, code: "DB_ERROR" },
      };
    }

    // Fintech Guard #3: Always invoke captureWalletHoldAtomic safely on retries
    // so a mid-request crash can never leave held_balance_paise stuck.
    if (transitioned || POST_ESCROW_STATUSES.has(order.status)) {
      if (order.wallet_used_paise > 0) {
        await captureWalletHoldAtomic({
          userId: order.customer_id,
          amountPaise: order.wallet_used_paise,
          orderId: order.id,
          note: "Capture held wallet funds on UPI payment success",
          idempotencyKey: `capture_${order.id}`,
        });
      }
    }

    if (transitioned) {
      void dispatchMerchantNewOrderAlert(order.id).catch((err) => {
        console.warn("[FoodDirect][Notify] webhook alert failed:", err);
      });
    } else if (
      order.status === "CANCELLED_FREE" &&
      order.cancel_stage &&
      UNPAID_CANCEL_STAGES.has(order.cancel_stage)
    ) {
      // Late PAYMENT_SUCCESS_WEBHOOK after pre-pay cancel/expiry:
      // NEVER silently swallow verified customer UPI funds — credit refund idempotently.
      if (order.upi_paid_paise > 0) {
        await creditWalletAtomic({
          userId: order.customer_id,
          amountPaise: order.upi_paid_paise,
          entryType: "CREDIT",
          orderId: order.id,
          note: "Automatic refund credit for late UPI payment on cancelled order",
          idempotencyKey: `late_pay_refund_${order.id}`,
        });

        await admin
          .from("orders")
          .update({ cancel_stage: "LATE_PAYMENT_REFUNDED" })
          .eq("id", order.id)
          .eq("status", "CANCELLED_FREE");

        console.warn("[FoodDirect][Reconcile][LATE_PAYMENT_REFUNDED]", {
          order_id: order.id,
          customer_id: order.customer_id,
          upi_paid_paise: order.upi_paid_paise,
          prior_cancel_stage: order.cancel_stage,
        });
      }

      return {
        status: 200,
        body: {
          ok: true,
          order_id: order.id,
          status: order.status,
          late_payment_refunded_paise: order.upi_paid_paise,
          idempotent: order.cancel_stage === "LATE_PAYMENT_REFUNDED",
        },
      };
    }

    return {
      status: 200,
      body: {
        ok: true,
        order_id: order.id,
        status: transitioned ? "PAID_ESCROW" : order.status,
        idempotent: !transitioned,
      },
    };
  }

  // PAYMENT_FAILED_WEBHOOK or PAYMENT_USER_DROPPED_WEBHOOK
  const { data: transitioned, error: cancelError } = await admin
    .from("orders")
    .update({
      status: "CANCELLED_FREE",
      cancel_stage: "PAYMENT_FAILED",
    })
    .eq("id", order.id)
    .eq("status", "CREATED")
    .select("id, status")
    .maybeSingle();

  if (cancelError) {
    return {
      status: 500,
      body: { error: cancelError.message, code: "DB_ERROR" },
    };
  }

  // Fintech Guard #3: Always invoke releaseWalletHoldAtomic safely on retries
  if (
    transitioned ||
    (order.status === "CANCELLED_FREE" && order.cancel_stage === "PAYMENT_FAILED")
  ) {
    if (order.wallet_used_paise > 0) {
      await releaseWalletHoldAtomic({
        userId: order.customer_id,
        amountPaise: order.wallet_used_paise,
        orderId: order.id,
        note: "Release held wallet funds on failed UPI payment",
        idempotencyKey: `release_fail_${order.id}`,
      });
    }
  }

  return {
    status: 200,
    body: {
      ok: true,
      order_id: order.id,
      status: transitioned ? "CANCELLED_FREE" : order.status,
      idempotent: !transitioned,
    },
  };
}
