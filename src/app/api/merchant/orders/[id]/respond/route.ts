import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { expireUnconfirmedOrders } from "@/lib/orders/expire";
import { createOrGetRefundTicket } from "@/lib/orders/refund-policy";
import { createAdminClient } from "@/lib/supabase/admin";
import { creditWalletAtomic } from "@/lib/wallet";
import type { OrderStatus } from "@/types/database";

const uuidSchema = z.string().uuid();

const respondSchema = z.object({
  action: z.enum(["ACCEPT", "REJECT"]),
  reject_reason: z.string().trim().max(250).optional(),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

interface OrderForRespond {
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

export async function POST(request: Request, context: RouteContext) {
  try {
    const user = await requireRole(request, ["merchant"]);

    const { id } = await context.params;
    const validId = uuidSchema.safeParse(id);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid order ID (must be UUID).", code: "INVALID_ID" },
        { status: 400 }
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body.", code: "INVALID_JSON" },
        { status: 400 }
      );
    }

    const parsed = respondSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid response action.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: orderData, error: fetchError } = await admin
      .from("orders")
      .select(
        "id, order_code, customer_id, restaurant_id, status, total_paise, food_subtotal_paise, merchant_deadline_at, cancel_stage"
      )
      .eq("id", validId.data)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json(
        { error: fetchError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const order = orderData as OrderForRespond | null;
    if (!order) {
      return NextResponse.json(
        { error: "Order not found.", code: "ORDER_NOT_FOUND" },
        { status: 404 }
      );
    }

    const { data: restaurant } = await admin
      .from("restaurants")
      .select("id, owner_user_id")
      .eq("id", order.restaurant_id)
      .maybeSingle();

    if (!restaurant || restaurant.owner_user_id !== user.id) {
      return NextResponse.json(
        { error: "Order does not belong to your restaurant.", code: "FORBIDDEN" },
        { status: 403 }
      );
    }

    if (parsed.data.action === "ACCEPT") {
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
      const reasonNote = parsed.data.reject_reason
        ? `Instant wallet refund (out of stock: ${parsed.data.reject_reason}) for order ${order.order_code}`
        : `Instant wallet refund (merchant out of stock) for order ${order.order_code}`;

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
  } catch (error) {
    return authErrorResponse(error);
  }
}
