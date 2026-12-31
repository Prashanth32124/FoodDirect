import "server-only";

import { dispatchMerchantNewOrderAlert } from "@/lib/notifications";
import { computeOrderSettlementSplit } from "@/lib/payments/payu-split";
import type { SettlementResult } from "@/lib/payments/razorpay-settlement";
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

interface OrderRowForPayuSettlement {
  id: string;
  order_code: string;
  customer_id: string;
  restaurant_id?: string;
  status: OrderStatus;
  food_base_paise?: number | null;
  food_subtotal_paise?: number;
  delivery_base_paise?: number | null;
  delivery_fee_paise?: number;
  platform_fee_paise?: number;
  tip_paise?: number | null;
  total_paise?: number;
  wallet_used_paise: number;
  upi_paid_paise: number;
  cancel_stage: string | null;
  pg_payment_session_id: string | null;
  pg_payment_id?: string | null;
}

interface TopupRowForPayuSettlement {
  id: string;
  user_id: string;
  amount_paise: number;
  status: WalletTopupStatus;
  payment_session_id: string | null;
  cf_payment_id?: string | null;
}

export async function settlePayuOrderPayment(params: {
  orderId?: string | null;
  txnid: string;
  mihpayid?: string | null;
  amountPaise: number;
  currency?: string;
}): Promise<SettlementResult> {
  const currency = (params.currency ?? "INR").trim().toUpperCase();
  if (currency !== "INR") {
    return {
      ok: false,
      status: 400,
      body: {
        error: "PayU payment currency must be INR.",
        code: "CURRENCY_MISMATCH",
      },
    };
  }

  const admin = createAdminClient();
  let query = admin
    .from("orders")
    .select(
      "id, order_code, customer_id, restaurant_id, status, food_base_paise, food_subtotal_paise, delivery_base_paise, delivery_fee_paise, platform_fee_paise, tip_paise, total_paise, wallet_used_paise, upi_paid_paise, cancel_stage, pg_payment_session_id, pg_payment_id"
    );

  if (params.orderId) {
    query = query.eq("id", params.orderId);
  } else {
    query = query.eq("pg_payment_session_id", params.txnid);
  }

  const { data: orderData, error: fetchError } = await query.maybeSingle();
  if (fetchError) {
    return {
      ok: false,
      status: 500,
      body: { error: fetchError.message, code: "DB_ERROR" },
    };
  }

  const order = orderData as OrderRowForPayuSettlement | null;
  if (!order) {
    return {
      ok: false,
      status: 404,
      body: {
        error: "Order not found for PayU payment.",
        code: "ORDER_NOT_FOUND",
      },
    };
  }

  if (
    order.pg_payment_session_id &&
    order.pg_payment_session_id !== params.txnid
  ) {
    return {
      ok: false,
      status: 400,
      body: {
        error: "PayU txnid does not match order session.",
        code: "ORDER_ID_MISMATCH",
      },
    };
  }

  if (params.amountPaise !== order.upi_paid_paise) {
    return {
      ok: false,
      status: 400,
      body: {
        error: "PayU paid amount does not match order upi_paid_paise.",
        code: "AMOUNT_MISMATCH",
      },
    };
  }

  const paymentRef = params.mihpayid?.trim() || params.txnid;
  const merchantDeadline = new Date(Date.now() + 3 * 60_000).toISOString();
  const { data: transitioned, error: updateError } = await admin
    .from("orders")
    .update({
      status: "PAID_ESCROW",
      merchant_deadline_at: merchantDeadline,
      pg_payment_id: paymentRef,
    })
    .eq("id", order.id)
    .eq("status", "CREATED")
    .select("id, status")
    .maybeSingle();

  if (updateError) {
    return {
      ok: false,
      status: 500,
      body: { error: updateError.message, code: "DB_ERROR" },
    };
  }

  if (!transitioned && !order.pg_payment_id) {
    await admin
      .from("orders")
      .update({ pg_payment_id: paymentRef })
      .eq("id", order.id);
  }

  if (transitioned || POST_ESCROW_STATUSES.has(order.status)) {
    if (order.wallet_used_paise > 0) {
      await captureWalletHoldAtomic({
        userId: order.customer_id,
        amountPaise: order.wallet_used_paise,
        orderId: order.id,
        note: "Capture held refund credits on PayU payment success",
        idempotencyKey: `capture_${order.id}`,
      });
    }
  }

  if (transitioned) {
    // Initialize 3-way settlement split (held at PayU pending pickup QR & delivery OTP)
    if (
      order.restaurant_id &&
      typeof order.food_subtotal_paise === "number" &&
      typeof order.delivery_fee_paise === "number" &&
      typeof order.platform_fee_paise === "number" &&
      typeof order.total_paise === "number"
    ) {
      try {
        const split = computeOrderSettlementSplit({
          food_base_paise: order.food_base_paise,
          food_subtotal_paise: order.food_subtotal_paise,
          delivery_base_paise: order.delivery_base_paise,
          delivery_fee_paise: order.delivery_fee_paise,
          platform_fee_paise: order.platform_fee_paise,
          tip_paise: order.tip_paise,
          total_paise: order.total_paise,
        });
        await admin.from("order_settlement_splits").upsert(
          {
            order_id: order.id,
            restaurant_id: order.restaurant_id,
            driver_id: null,
            ...split,
            restaurant_status: "HELD_PENDING_PICKUP",
            driver_status: "HELD_PENDING_DELIVERY",
          },
          { onConflict: "order_id", ignoreDuplicates: true }
        );
      } catch {
        // Non-blocking
      }
    }
    void dispatchMerchantNewOrderAlert(order.id).catch((err) => {
      console.warn("[FoodDirect][Notify] payu alert failed:", err);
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
        note: "Automatic refund credit for late PayU payment on cancelled order",
        idempotencyKey: `late_pay_refund_${order.id}`,
      });

      await admin
        .from("orders")
        .update({
          cancel_stage: "LATE_PAYMENT_REFUNDED",
          pg_payment_id: paymentRef,
        })
        .eq("id", order.id)
        .eq("status", "CANCELLED_FREE");
    }

    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        kind: "order",
        order_id: order.id,
        order_code: order.order_code,
        status: order.status,
        late_payment_refunded_paise: order.upi_paid_paise,
        idempotent: order.cancel_stage === "LATE_PAYMENT_REFUNDED",
      },
    };
  }

  return {
    ok: true,
    status: 200,
    body: {
      ok: true,
      kind: "order",
      order_id: order.id,
      order_code: order.order_code,
      status: transitioned ? "PAID_ESCROW" : order.status,
      amount_paise: order.upi_paid_paise,
      idempotent: !transitioned,
    },
  };
}

export async function settlePayuTopupPayment(params: {
  topupOrderId?: string | null;
  txnid: string;
  mihpayid?: string | null;
  amountPaise: number;
  currency?: string;
}): Promise<SettlementResult> {
  const currency = (params.currency ?? "INR").trim().toUpperCase();
  if (currency !== "INR") {
    return {
      ok: false,
      status: 400,
      body: {
        error: "PayU top-up currency must be INR.",
        code: "CURRENCY_MISMATCH",
      },
    };
  }

  const admin = createAdminClient();
  let query = admin
    .from("wallet_topup_orders")
    .select("id, user_id, amount_paise, status, payment_session_id, cf_payment_id");

  if (params.topupOrderId) {
    query = query.eq("id", params.topupOrderId);
  } else {
    query = query.eq("payment_session_id", params.txnid);
  }

  const { data: topupData, error: fetchError } = await query.maybeSingle();
  if (fetchError) {
    return {
      ok: false,
      status: 500,
      body: { error: fetchError.message, code: "DB_ERROR" },
    };
  }

  const topup = topupData as TopupRowForPayuSettlement | null;
  if (!topup) {
    return {
      ok: false,
      status: 404,
      body: {
        error: "Wallet top-up order not found for PayU payment.",
        code: "TOPUP_NOT_FOUND",
      },
    };
  }

  if (
    topup.payment_session_id &&
    topup.payment_session_id !== params.txnid
  ) {
    return {
      ok: false,
      status: 400,
      body: {
        error: "PayU txnid does not match top-up session.",
        code: "ORDER_ID_MISMATCH",
      },
    };
  }

  if (params.amountPaise !== topup.amount_paise) {
    return {
      ok: false,
      status: 400,
      body: {
        error: "PayU paid amount does not match top-up amount.",
        code: "AMOUNT_MISMATCH",
      },
    };
  }

  const paymentRef = params.mihpayid?.trim() || params.txnid;
  const { data: transitioned, error: updateError } = await admin
    .from("wallet_topup_orders")
    .update({
      status: "PAID",
      cf_payment_id: paymentRef,
    })
    .eq("id", topup.id)
    .eq("status", "PENDING")
    .select("id, status")
    .maybeSingle();

  if (updateError) {
    return {
      ok: false,
      status: 500,
      body: { error: updateError.message, code: "DB_ERROR" },
    };
  }

  if (transitioned || topup.status === "PAID") {
    await creditWalletAtomic({
      userId: topup.user_id,
      amountPaise: topup.amount_paise,
      entryType: "CREDIT",
      orderId: null,
      note: `Wallet top-up via PayU (${topup.id})`,
      idempotencyKey: `cf_topup_${topup.id}`,
    });
  }

  return {
    ok: true,
    status: 200,
    body: {
      ok: true,
      kind: "wallet_topup",
      topup_order_id: topup.id,
      status: transitioned ? "PAID" : topup.status,
      credited: Boolean(transitioned || topup.status === "PAID"),
      amount_paise: topup.amount_paise,
      idempotent: !transitioned,
    },
  };
}

export async function markPayuOrderFailed(params: {
  txnid: string;
  orderId?: string | null;
  topupOrderId?: string | null;
  reason?: string | null;
}): Promise<SettlementResult> {
  const admin = createAdminClient();

  if (params.topupOrderId) {
    const { data: updated } = await admin
      .from("wallet_topup_orders")
      .update({ status: "FAILED" })
      .eq("id", params.topupOrderId)
      .eq("status", "PENDING")
      .select("id")
      .maybeSingle();
    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        kind: "wallet_topup",
        status: "FAILED",
        updated: Boolean(updated),
      },
    };
  }

  if (!params.orderId) {
    const { data: topupMatch } = await admin
      .from("wallet_topup_orders")
      .select("id, status")
      .eq("payment_session_id", params.txnid)
      .maybeSingle();

    if (topupMatch) {
      const { data: updated } = await admin
        .from("wallet_topup_orders")
        .update({ status: "FAILED" })
        .eq("id", topupMatch.id as string)
        .eq("status", "PENDING")
        .select("id")
        .maybeSingle();
      return {
        ok: true,
        status: 200,
        body: {
          ok: true,
          kind: "wallet_topup",
          status: "FAILED",
          updated: Boolean(updated),
        },
      };
    }
  }

  let orderQuery = admin
    .from("orders")
    .select("id, customer_id, status, wallet_used_paise, cancel_stage");
  if (params.orderId) {
    orderQuery = orderQuery.eq("id", params.orderId);
  } else {
    orderQuery = orderQuery.eq("pg_payment_session_id", params.txnid);
  }

  const { data: orderData } = await orderQuery.maybeSingle();
  const order = orderData as OrderRowForPayuSettlement | null;
  if (!order) {
    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        ignored: true,
        reason: "Order not found for PayU failure event",
      },
    };
  }

  const { data: transitioned } = await admin
    .from("orders")
    .update({
      status: "CANCELLED_FREE",
      cancel_stage: "PAYMENT_FAILED",
    })
    .eq("id", order.id)
    .eq("status", "CREATED")
    .select("id")
    .maybeSingle();

  if (
    transitioned ||
    (order.status === "CANCELLED_FREE" && order.cancel_stage === "PAYMENT_FAILED")
  ) {
    if (order.wallet_used_paise > 0) {
      await releaseWalletHoldAtomic({
        userId: order.customer_id,
        amountPaise: order.wallet_used_paise,
        orderId: order.id,
        note: "Release held refund credits on failed PayU payment",
        idempotencyKey: `release_fail_${order.id}`,
      });
    }
  }

  return {
    ok: true,
    status: 200,
    body: {
      ok: true,
      kind: "order",
      order_id: order.id,
      status: transitioned ? "CANCELLED_FREE" : order.status,
      idempotent: !transitioned,
    },
  };
}
