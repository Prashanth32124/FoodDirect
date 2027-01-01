import "server-only";

import { NextResponse } from "next/server";
import { broadcastOrderEvent } from "@/lib/orders/driver-arrival";
import { expireUnconfirmedOrders } from "@/lib/orders/expire";
import { createOrGetRefundTicket } from "@/lib/orders/refund-policy";
import { createAdminClient } from "@/lib/supabase/admin";
import { creditWalletAtomic } from "@/lib/wallet";
import type { OrderStatus } from "@/types/database";

export const READY_ELIGIBLE_STATUSES: OrderStatus[] = [
  "CONFIRMED",
  "DRIVER_ASSIGNED",
  "DRIVER_AT_RESTAURANT",
];

export interface OrderForMerchantRespond {
  id: string;
  order_code: string;
  customer_id: string;
  restaurant_id: string;
  status: OrderStatus;
  total_paise: number;
  food_subtotal_paise: number;
  merchant_deadline_at: string | null;
  cancel_stage: string | null;
}

export interface OrderForMerchantReady {
  id: string;
  order_code: string;
  restaurant_id: string;
  status: OrderStatus;
  merchant_ready_at?: string | null;
}

export interface AdminMerchantOverrideAudit {
  acted_by_admin_id: string;
  on_behalf_of_restaurant_id: string;
  action: "accept" | "reject" | "mark_ready";
  prep_mins?: number | null;
  reject_reason?: string | null;
}

type AdminClient = ReturnType<typeof createAdminClient>;

async function emitAdminOverrideAudit(
  admin: AdminClient,
  orderId: string,
  orderCode: string,
  eventName: string,
  audit: AdminMerchantOverrideAudit,
  extraPayload?: Record<string, unknown>
): Promise<void> {
  console.info("[FoodDirect][AdminMerchantOverride]", {
    acted_by_admin_id: audit.acted_by_admin_id,
    on_behalf_of_restaurant_id: audit.on_behalf_of_restaurant_id,
    order_id: orderId,
    order_code: orderCode,
    action: audit.action,
    ...(audit.prep_mins !== undefined ? { prep_mins: audit.prep_mins } : {}),
    ...(audit.reject_reason !== undefined
      ? { reject_reason: audit.reject_reason }
      : {}),
  });

  try {
    await broadcastOrderEvent(admin, orderId, eventName, {
      order_id: orderId,
      order_code: orderCode,
      acted_by_admin_id: audit.acted_by_admin_id,
      on_behalf_of_restaurant_id: audit.on_behalf_of_restaurant_id,
      ...extraPayload,
    });
  } catch {
    // Non-blocking when realtime isn't available or mocked in tests
  }
}

export async function executeMerchantOrderRespond(
  admin: AdminClient,
  order: OrderForMerchantRespond,
  options: {
    action: "ACCEPT" | "REJECT";
    rejectReason?: string;
    prepMins?: number;
    actedByAdminId?: string;
  }
): Promise<NextResponse> {
  const { action, rejectReason, prepMins, actedByAdminId } = options;

  if (action === "ACCEPT") {
    if (order.status !== "PAID_ESCROW") {
      return NextResponse.json(
        {
          error: "Order is no longer awaiting merchant confirmation.",
          code: "INVALID_STATE",
        },
        { status: 409 }
      );
    }

    if (
      order.merchant_deadline_at &&
      Date.parse(order.merchant_deadline_at) < Date.now()
    ) {
      // Safeguard #3: immediately auto-expire & refund timed-out orders
      await expireUnconfirmedOrders({ orderId: order.id }).catch((err) => {
        console.warn("[FoodDirect][Respond] auto-expire error:", err);
      });

      return NextResponse.json(
        {
          error:
            "Merchant confirmation deadline has expired. Order was auto-refunded.",
          code: "MERCHANT_DEADLINE_EXPIRED",
        },
        { status: 409 }
      );
    }

    const { data: updated, error: updateError } = await admin
      .from("orders")
      .update({ status: "CONFIRMED", accepted_at: new Date().toISOString() })
      .eq("id", order.id)
      .eq("status", "PAID_ESCROW")
      .select(
        "id, order_code, restaurant_id, status, food_subtotal_paise, total_paise, merchant_deadline_at"
      )
      .maybeSingle();

    if (updateError) {
      return NextResponse.json(
        { error: updateError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    if (!updated) {
      return NextResponse.json(
        { error: "Order was already updated.", code: "ALREADY_TRANSITIONED" },
        { status: 409 }
      );
    }

    if (actedByAdminId) {
      const audit: AdminMerchantOverrideAudit = {
        acted_by_admin_id: actedByAdminId,
        on_behalf_of_restaurant_id: order.restaurant_id,
        action: "accept",
        prep_mins: prepMins ?? null,
      };
      await emitAdminOverrideAudit(
        admin,
        order.id,
        order.order_code,
        "admin_merchant_accept",
        audit,
        { status: "CONFIRMED", prep_mins: prepMins ?? null }
      );
      return NextResponse.json({ order: updated, audit }, { status: 200 });
    }

    return NextResponse.json({ order: updated }, { status: 200 });
  }

  // REJECT (Out of Stock)
  const { data: cancelled, error: cancelError } = await admin
    .from("orders")
    .update({
      status: "CANCELLED_FREE",
      cancel_stage: "MERCHANT_OUT_OF_STOCK",
    })
    .eq("id", order.id)
    .eq("status", "PAID_ESCROW")
    .select(
      "id, order_code, restaurant_id, status, cancel_stage, food_subtotal_paise, total_paise"
    )
    .maybeSingle();

  if (cancelError) {
    return NextResponse.json(
      { error: cancelError.message, code: "DB_ERROR" },
      { status: 500 }
    );
  }

  if (
    cancelled ||
    (order.status === "CANCELLED_FREE" &&
      order.cancel_stage === "MERCHANT_OUT_OF_STOCK")
  ) {
    const actorPrefix = actedByAdminId
      ? "admin override on behalf of merchant"
      : "merchant";
    const reasonNote = rejectReason
      ? `Instant wallet refund (${actorPrefix} out of stock: ${rejectReason}) for order ${order.order_code}`
      : `Instant wallet refund (${actorPrefix} out of stock) for order ${order.order_code}`;

    // Safeguard #2: unified Stage-1 idempotency key `refund_free_<orderId>`
    await creditWalletAtomic({
      userId: order.customer_id,
      amountPaise: order.total_paise,
      entryType: "CREDIT",
      orderId: order.id,
      note: reasonNote,
      idempotencyKey: `refund_free_${order.id}`,
    });

    await createOrGetRefundTicket(admin, {
      orderId: order.id,
      customerId: order.customer_id,
      issueType: "MERCHANT_OUT_OF_STOCK",
      refundAmountPaise: order.total_paise,
      destination: "WALLET",
      status: "CREDITED",
      faultParty: "RESTAURANT",
      priority: 2,
      notes: reasonNote,
      idempotencyKey: `refund_free_${order.id}`,
      resolvedAt: new Date().toISOString(),
    });

    if (actedByAdminId) {
      const audit: AdminMerchantOverrideAudit = {
        acted_by_admin_id: actedByAdminId,
        on_behalf_of_restaurant_id: order.restaurant_id,
        action: "reject",
        reject_reason: rejectReason ?? null,
      };
      await emitAdminOverrideAudit(
        admin,
        order.id,
        order.order_code,
        "admin_merchant_reject",
        audit,
        {
          status: "CANCELLED_FREE",
          cancel_stage: "MERCHANT_OUT_OF_STOCK",
          reject_reason: rejectReason ?? null,
        }
      );
      return NextResponse.json(
        {
          order: cancelled ?? order,
          refunded_paise: order.total_paise,
          idempotent: !cancelled,
          audit,
        },
        { status: 200 }
      );
    }

    return NextResponse.json(
      {
        order: cancelled ?? order,
        refunded_paise: order.total_paise,
        idempotent: !cancelled,
      },
      { status: 200 }
    );
  }

  return NextResponse.json(
    {
      error: "Order cannot be rejected in its current state.",
      code: "INVALID_STATE",
    },
    { status: 409 }
  );
}

export async function executeMerchantOrderReady(
  admin: AdminClient,
  order: OrderForMerchantReady,
  options?: { actedByAdminId?: string }
): Promise<NextResponse> {
  const actedByAdminId = options?.actedByAdminId;

  if (!READY_ELIGIBLE_STATUSES.includes(order.status)) {
    return NextResponse.json(
      {
        error: "Order cannot be marked ready in its current state.",
        code: "INVALID_STATE",
      },
      { status: 409 }
    );
  }

  if (order.merchant_ready_at) {
    if (actedByAdminId) {
      const audit: AdminMerchantOverrideAudit = {
        acted_by_admin_id: actedByAdminId,
        on_behalf_of_restaurant_id: order.restaurant_id,
        action: "mark_ready",
      };
      return NextResponse.json(
        { order, already_ready: true, audit },
        { status: 200 }
      );
    }
    return NextResponse.json(
      { order, already_ready: true },
      { status: 200 }
    );
  }

  const readyAtIso = new Date().toISOString();
  const { data: updated, error: updateError } = await admin
    .from("orders")
    .update({ merchant_ready_at: readyAtIso })
    .eq("id", order.id)
    .in("status", READY_ELIGIBLE_STATUSES)
    .select("id, order_code, restaurant_id, status, merchant_ready_at")
    .maybeSingle();

  if (updateError) {
    return NextResponse.json(
      { error: updateError.message, code: "DB_ERROR" },
      { status: 500 }
    );
  }

  if (!updated) {
    return NextResponse.json(
      {
        error: "Order state changed concurrently.",
        code: "INVALID_STATE",
      },
      { status: 409 }
    );
  }

  if (actedByAdminId) {
    const audit: AdminMerchantOverrideAudit = {
      acted_by_admin_id: actedByAdminId,
      on_behalf_of_restaurant_id: order.restaurant_id,
      action: "mark_ready",
    };
    await emitAdminOverrideAudit(
      admin,
      order.id,
      order.order_code,
      "admin_merchant_ready",
      audit,
      { status: updated.status, merchant_ready_at: readyAtIso }
    );
    return NextResponse.json(
      { order: updated, already_ready: false, audit },
      { status: 200 }
    );
  }

  return NextResponse.json(
    { order: updated, already_ready: false },
    { status: 200 }
  );
}
