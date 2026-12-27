import "server-only";

import { dispatchMerchantNewOrderAlert } from "@/lib/notifications";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  captureWalletHoldAtomic,
  creditWalletAtomic,
  releaseWalletHoldAtomic,
} from "@/lib/wallet";
import type { OrderStatus, RefundTicketRow, WalletTopupStatus } from "@/types/database";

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

interface OrderRowForSettlement {
  id: string;
  order_code: string;
  customer_id: string;
  status: OrderStatus;
  wallet_used_paise: number;
  upi_paid_paise: number;
  cancel_stage: string | null;
  pg_payment_session_id: string | null;
  pg_payment_id?: string | null;
}

interface TopupRowForSettlement {
  id: string;
  user_id: string;
  amount_paise: number;
  status: WalletTopupStatus;
  payment_session_id: string | null;
  cf_payment_id?: string | null;
}

export interface SettlementResult {
  ok: boolean;
  status: number;
  body: Record<string, unknown>;
}

export async function settleRazorpayOrderPayment(params: {
  orderId?: string | null;
  razorpayOrderId: string;
  razorpayPaymentId: string;
  amountPaise: number;
  currency: string;
}): Promise<SettlementResult> {
  if (params.currency.trim().toUpperCase() !== "INR") {
    return {
      ok: false,
      status: 400,
      body: { error: "Razorpay payment currency must be INR.", code: "CURRENCY_MISMATCH" },
    };
  }

  const admin = createAdminClient();
  let query = admin
    .from("orders")
    .select(
      "id, order_code, customer_id, status, wallet_used_paise, upi_paid_paise, cancel_stage, pg_payment_session_id, pg_payment_id"
    );

  if (params.orderId) {
    query = query.eq("id", params.orderId);
  } else {
    query = query.eq("pg_payment_session_id", params.razorpayOrderId);
  }

  const { data: orderData, error: fetchError } = await query.maybeSingle();
  if (fetchError) {
    return {
      ok: false,
      status: 500,
      body: { error: fetchError.message, code: "DB_ERROR" },
    };
  }

  const order = orderData as OrderRowForSettlement | null;
  if (!order) {
    return {
      ok: false,
      status: 404,
      body: { error: "Order not found for Razorpay payment.", code: "ORDER_NOT_FOUND" },
    };
  }

  if (
    order.pg_payment_session_id &&
    order.pg_payment_session_id !== params.razorpayOrderId
  ) {
    return {
      ok: false,
      status: 400,
      body: {
        error: "Razorpay order_id does not match order session.",
        code: "ORDER_ID_MISMATCH",
      },
    };
  }

  if (params.amountPaise !== order.upi_paid_paise) {
    return {
      ok: false,
      status: 400,
      body: {
        error: "Razorpay paid amount does not match order upi_paid_paise.",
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
      pg_payment_id: params.razorpayPaymentId,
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
      .update({ pg_payment_id: params.razorpayPaymentId })
      .eq("id", order.id);
  }

  if (transitioned || POST_ESCROW_STATUSES.has(order.status)) {
    if (order.wallet_used_paise > 0) {
      await captureWalletHoldAtomic({
        userId: order.customer_id,
        amountPaise: order.wallet_used_paise,
        orderId: order.id,
        note: "Capture held wallet funds on Razorpay payment success",
        idempotencyKey: `capture_${order.id}`,
      });
    }
  }

  if (transitioned) {
    void dispatchMerchantNewOrderAlert(order.id).catch((err) => {
      console.warn("[FoodDirect][Notify] razorpay alert failed:", err);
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
        note: "Automatic refund credit for late Razorpay payment on cancelled order",
        idempotencyKey: `late_pay_refund_${order.id}`,
      });

      await admin
        .from("orders")
        .update({
          cancel_stage: "LATE_PAYMENT_REFUNDED",
          pg_payment_id: params.razorpayPaymentId,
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

export async function settleRazorpayTopupPayment(params: {
  topupOrderId?: string | null;
  razorpayOrderId: string;
  razorpayPaymentId: string;
  amountPaise: number;
  currency: string;
}): Promise<SettlementResult> {
  if (params.currency.trim().toUpperCase() !== "INR") {
    return {
      ok: false,
      status: 400,
      body: { error: "Razorpay top-up currency must be INR.", code: "CURRENCY_MISMATCH" },
    };
  }

  const admin = createAdminClient();
  let query = admin
    .from("wallet_topup_orders")
    .select("id, user_id, amount_paise, status, payment_session_id, cf_payment_id");

  if (params.topupOrderId) {
    query = query.eq("id", params.topupOrderId);
  } else {
    query = query.eq("payment_session_id", params.razorpayOrderId);
  }

  const { data: topupData, error: fetchError } = await query.maybeSingle();
  if (fetchError) {
    return {
      ok: false,
      status: 500,
      body: { error: fetchError.message, code: "DB_ERROR" },
    };
  }

  const topup = topupData as TopupRowForSettlement | null;
  if (!topup) {
    return {
      ok: false,
      status: 404,
      body: {
        error: "Wallet top-up order not found for Razorpay payment.",
        code: "TOPUP_NOT_FOUND",
      },
    };
  }

  if (
    topup.payment_session_id &&
    topup.payment_session_id !== params.razorpayOrderId
  ) {
    return {
      ok: false,
      status: 400,
      body: {
        error: "Razorpay order_id does not match top-up session.",
        code: "ORDER_ID_MISMATCH",
      },
    };
  }

  if (params.amountPaise !== topup.amount_paise) {
    return {
      ok: false,
      status: 400,
      body: {
        error: "Razorpay paid amount does not match top-up amount.",
        code: "AMOUNT_MISMATCH",
      },
    };
  }

  const { data: transitioned, error: updateError } = await admin
    .from("wallet_topup_orders")
    .update({
      status: "PAID",
      cf_payment_id: params.razorpayPaymentId,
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
      note: `Wallet top-up via Razorpay (${topup.id})`,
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

export async function markRazorpayPaymentFailed(params: {
  razorpayOrderId: string;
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
      body: { ok: true, kind: "wallet_topup", status: "FAILED", updated: Boolean(updated) },
    };
  }

  // Try matching top-up by razorpay_order_id if no orderId hint
  if (!params.orderId) {
    const { data: topupMatch } = await admin
      .from("wallet_topup_orders")
      .select("id, status")
      .eq("payment_session_id", params.razorpayOrderId)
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
        body: { ok: true, kind: "wallet_topup", status: "FAILED", updated: Boolean(updated) },
      };
    }
  }

  let orderQuery = admin
    .from("orders")
    .select("id, customer_id, status, wallet_used_paise, cancel_stage");
  if (params.orderId) {
    orderQuery = orderQuery.eq("id", params.orderId);
  } else {
    orderQuery = orderQuery.eq("pg_payment_session_id", params.razorpayOrderId);
  }

  const { data: orderData } = await orderQuery.maybeSingle();
  const order = orderData as OrderRowForSettlement | null;
  if (!order) {
    return {
      ok: true,
      status: 200,
      body: { ok: true, ignored: true, reason: "Order not found for payment.failed" },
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
        note: "Release held wallet funds on failed Razorpay payment",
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

export async function processRazorpayRefundEvent(params: {
  event: "refund.processed" | "refund.failed";
  refundId: string;
  paymentId: string | null;
  rrn: string | null;
  notes?: Record<string, string> | null;
  failureReason?: string | null;
}): Promise<SettlementResult> {
  const admin = createAdminClient();
  const ticketIdHint = params.notes?.refund_ticket_id?.trim() || null;

  let ticket: RefundTicketRow | null = null;
  if (ticketIdHint) {
    const { data } = await admin
      .from("refund_tickets")
      .select("*")
      .eq("id", ticketIdHint)
      .maybeSingle();
    ticket = (data as RefundTicketRow | null) ?? null;
  }

  if (!ticket && params.refundId) {
    const { data } = await admin
      .from("refund_tickets")
      .select("*")
      .eq("gateway_refund_id", params.refundId)
      .maybeSingle();
    ticket = (data as RefundTicketRow | null) ?? null;
  }

  if (!ticket) {
    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        ignored: true,
        reason: "No matching refund_ticket found for Razorpay refund event.",
        refund_id: params.refundId,
      },
    };
  }

  const nowIso = new Date().toISOString();
  const prevMeta = (ticket.gateway_refund_meta ?? {}) as Record<string, unknown>;

  if (params.event === "refund.processed") {
    const realRrn = params.rrn?.trim() || ticket.rrn_number?.trim() || null;
    const { data: updated, error } = await admin
      .from("refund_tickets")
      .update({
        status: "CREDITED",
        rrn_number: realRrn,
        gateway_refund_id: params.refundId || ticket.gateway_refund_id || null,
        gateway_refund_meta: {
          ...prevMeta,
          provider: "razorpay",
          gateway_refund_id: params.refundId,
          payment_id: params.paymentId,
          status: "processed",
          rrn: realRrn,
          processed_at: nowIso,
        },
        resolved_at: ticket.resolved_at ?? nowIso,
      })
      .eq("id", ticket.id)
      .select("*")
      .single();

    if (error) {
      return {
        ok: false,
        status: 500,
        body: { error: error.message, code: "DB_ERROR" },
      };
    }

    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        event: "refund.processed",
        refund_ticket_id: ticket.id,
        status: (updated as RefundTicketRow).status,
        rrn_number: realRrn,
      },
    };
  }

  // refund.failed: flag ticket APPROVED + Priority 1 and log admin alert in support_tickets
  const reason =
    params.failureReason?.trim() || "Razorpay refund failed at bank/acquirer.";
  const { data: updated, error } = await admin
    .from("refund_tickets")
    .update({
      status: "APPROVED",
      priority: 1,
      gateway_refund_id: params.refundId || ticket.gateway_refund_id || null,
      gateway_refund_meta: {
        ...prevMeta,
        provider: "razorpay",
        gateway_refund_id: params.refundId,
        payment_id: params.paymentId,
        status: "failed",
        failure_reason: reason,
        failed_at: nowIso,
      },
      notes: `PRIORITY 1: Razorpay refund ${params.refundId} failed (${reason}). Retry source refund or credit In-App Wallet.`,
    })
    .eq("id", ticket.id)
    .select("*")
    .single();

  if (error) {
    return {
      ok: false,
      status: 500,
      body: { error: error.message, code: "DB_ERROR" },
    };
  }

  // Idempotently insert Priority 1 alert in support_tickets for /admin/support
  const { data: existingAlerts } = await admin
    .from("support_tickets")
    .select("id, metadata_json")
    .eq("refund_ticket_id", ticket.id)
    .eq("category", "PAYMENT_REFUND")
    .limit(10);

  const alreadyLogged = (
    (existingAlerts ?? []) as Array<{ metadata_json?: Record<string, unknown> | null }>
  ).some((a) => a.metadata_json?.gateway_refund_id === params.refundId);

  if (!alreadyLogged) {
    await admin
      .from("support_tickets")
      .insert({
        order_id: ticket.order_id,
        user_id: ticket.customer_id,
        reporter_role: "admin",
        category: "PAYMENT_REFUND",
        priority: 1,
        status: "OPEN",
        refund_ticket_id: ticket.id,
        summary: `Priority 1: Razorpay refund ${params.refundId} failed — ${reason}. Retry or credit In-App Wallet.`,
        metadata_json: {
          gateway_refund_id: params.refundId,
          payment_id: params.paymentId,
          reason,
        },
      })
      .then(
        () => undefined,
        () => undefined
      );
  }

  return {
    ok: true,
    status: 200,
    body: {
      ok: true,
      event: "refund.failed",
      refund_ticket_id: ticket.id,
      status: (updated as RefundTicketRow).status,
      priority: 1,
    },
  };
}
