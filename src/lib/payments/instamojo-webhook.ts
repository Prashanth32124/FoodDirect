import "server-only";

import { rupeesToPaise } from "@/lib/money";
import { dispatchMerchantNewOrderAlert } from "@/lib/notifications";
import { verifyInstamojoWebhookMac } from "@/lib/payments/provider";
import type { WebhookProcessResult } from "@/lib/payments/webhook-handler";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  captureWalletHoldAtomic,
  creditWalletAtomic,
  releaseWalletHoldAtomic,
} from "@/lib/wallet";
import type { OrderStatus, WalletTopupStatus } from "@/types/database";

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

function validateCurrencyAndAmount(
  rawCurrency: string | null,
  rawAmount: string | null,
  expectedPaise: number,
  mismatchMessage: string
): WebhookProcessResult | null {
  if (
    rawCurrency !== null &&
    rawCurrency.trim().length > 0 &&
    rawCurrency.trim().toUpperCase() !== "INR"
  ) {
    return {
      status: 400,
      body: {
        error: "Webhook payment currency must be INR.",
        code: "CURRENCY_MISMATCH",
      },
    };
  }

  if (rawAmount === null || rawAmount.trim().length === 0) {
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
    reportedPaise = rupeesToPaise(rawAmount.trim());
  } catch {
    return {
      status: 400,
      body: {
        error: "Invalid payment amount format in webhook payload.",
        code: "INVALID_AMOUNT",
      },
    };
  }

  if (reportedPaise !== expectedPaise) {
    return {
      status: 400,
      body: { error: mismatchMessage, code: "AMOUNT_MISMATCH" },
    };
  }

  return null;
}

/**
 * Processes an Instamojo v1.1 form-encoded webhook with strict HMAC-SHA1 MAC
 * verification, exact integer-paise amount matching, and idempotent wallet/order RPCs.
 */
export async function processSignedInstamojoWebhook(
  rawFormBody: string
): Promise<WebhookProcessResult> {
  if (!verifyInstamojoWebhookMac(rawFormBody)) {
    return {
      status: 401,
      body: { error: "Invalid Instamojo webhook MAC.", code: "INVALID_SIGNATURE" },
    };
  }

  let params: URLSearchParams;
  try {
    params = new URLSearchParams(rawFormBody);
  } catch {
    return {
      status: 400,
      body: { error: "Invalid webhook form body.", code: "INVALID_FORM" },
    };
  }

  const paymentRequestId = params.get("payment_request_id")?.trim() ?? "";
  if (!paymentRequestId) {
    return {
      status: 400,
      body: {
        error: "Missing payment_request_id in Instamojo webhook.",
        code: "MISSING_PAYMENT_REQUEST_ID",
      },
    };
  }

  const rawStatus = params.get("status")?.trim() ?? "";
  const normalizedStatus = rawStatus.toLowerCase();
  if (normalizedStatus !== "credit" && normalizedStatus !== "failed") {
    return {
      status: 200,
      body: { ok: true, ignored: true, status: rawStatus },
    };
  }

  const paymentId = params.get("payment_id")?.trim() || null;
  const rawAmount = params.get("amount");
  const rawCurrency = params.get("currency");

  const admin = createAdminClient();

  // 1. Check if payment_request_id belongs to a wallet top-up order
  let { data: topupData, error: topupLookupErr } = await admin
    .from("wallet_topup_orders")
    .select("id, user_id, amount_paise, status")
    .eq("payment_session_id", paymentRequestId)
    .maybeSingle();

  if (topupLookupErr) {
    return {
      status: 500,
      body: { error: topupLookupErr.message, code: "DB_ERROR" },
    };
  }

  if (!topupData) {
    const fallback = await admin
      .from("wallet_topup_orders")
      .select("id, user_id, amount_paise, status")
      .eq("cf_order_id", paymentRequestId)
      .maybeSingle();
    if (fallback.error) {
      return {
        status: 500,
        body: { error: fallback.error.message, code: "DB_ERROR" },
      };
    }
    topupData = fallback.data;
    topupLookupErr = fallback.error;
  }

  if (topupData) {
    const topup = topupData as WebhookTopupRow;
    if (normalizedStatus === "credit") {
      const validationError = validateCurrencyAndAmount(
        rawCurrency,
        rawAmount,
        topup.amount_paise,
        "Webhook payment amount does not match top-up amount."
      );
      if (validationError) return validationError;

      const { data: transitioned, error: updateError } = await admin
        .from("wallet_topup_orders")
        .update({
          status: "PAID",
          ...(paymentId ? { cf_payment_id: paymentId } : {}),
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

      // Unified idempotency key `cf_topup_<id>` prevents double-credit across webhook & verify
      if (transitioned || topup.status === "PAID") {
        await creditWalletAtomic({
          userId: topup.user_id,
          amountPaise: topup.amount_paise,
          entryType: "CREDIT",
          orderId: null,
          note: `Wallet top-up via Instamojo (${topup.id})`,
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

  // 2. Otherwise match against customer orders via pg_payment_session_id
  const { data: orderData, error: orderFetchError } = await admin
    .from("orders")
    .select(
      "id, customer_id, status, wallet_used_paise, upi_paid_paise, total_paise, cancel_stage"
    )
    .eq("pg_payment_session_id", paymentRequestId)
    .maybeSingle();

  if (orderFetchError) {
    return {
      status: 500,
      body: { error: orderFetchError.message, code: "DB_ERROR" },
    };
  }

  const order = orderData as WebhookOrderRow | null;
  if (!order) {
    return {
      status: 404,
      body: { error: "Order not found for payment_request_id.", code: "ORDER_NOT_FOUND" },
    };
  }

  if (normalizedStatus === "credit") {
    const validationError = validateCurrencyAndAmount(
      rawCurrency,
      rawAmount,
      order.upi_paid_paise,
      "Webhook payment amount does not match order upi_paid_paise."
    );
    if (validationError) return validationError;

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

    if (transitioned || POST_ESCROW_STATUSES.has(order.status)) {
      if (order.wallet_used_paise > 0) {
        await captureWalletHoldAtomic({
          userId: order.customer_id,
          amountPaise: order.wallet_used_paise,
          orderId: order.id,
          note: "Capture held wallet funds on Instamojo payment success",
          idempotencyKey: `capture_${order.id}`,
        });
      }
    }

    if (transitioned) {
      void dispatchMerchantNewOrderAlert(order.id).catch((err) => {
        console.warn("[FoodDirect][Notify] instamojo webhook alert failed:", err);
      });
    } else if (
      order.status === "CANCELLED_FREE" &&
      order.cancel_stage &&
      UNPAID_CANCEL_STAGES.has(order.cancel_stage)
    ) {
      if (order.upi_paid_paise > 0) {
        await creditWalletAtomic({
          userId: order.customer_id,
          amountPaise: order.upi_paid_paise,
          entryType: "CREDIT",
          orderId: order.id,
          note: "Automatic refund credit for late Instamojo payment on cancelled order",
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
          provider: "instamojo",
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

  // status === "Failed"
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

  if (
    transitioned ||
    (order.status === "CANCELLED_FREE" && order.cancel_stage === "PAYMENT_FAILED")
  ) {
    if (order.wallet_used_paise > 0) {
      await releaseWalletHoldAtomic({
        userId: order.customer_id,
        amountPaise: order.wallet_used_paise,
        orderId: order.id,
        note: "Release held wallet funds on failed Instamojo payment",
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
