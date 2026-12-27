import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { broadcastOrderEvent } from "@/lib/orders/driver-arrival";
import { createAdminClient } from "@/lib/supabase/admin";
import { creditWalletAtomic } from "@/lib/wallet";
import type { OrderStatus } from "@/types/database";

const uuidSchema = z.string().uuid();
const forceCloseSchema = z.object({
  note: z.string().trim().max(400).optional(),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Path 4 (Admin Action) — Force-close an OTP-deadlocked order (`ADMIN_FORCE_CLOSED`).
 * Marks order DELIVERED, resolves open OTP_DEADLOCK tickets, and credits the driver.
 */
export async function POST(request: Request, context: RouteContext) {
  try {
    const adminUser = await requireRole(request, ["admin"]);

    const { id } = await context.params;
    const validId = uuidSchema.safeParse(id);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid order ID (must be UUID).", code: "INVALID_ID" },
        { status: 400 }
      );
    }

    let note: string | undefined;
    try {
      const raw = await request.json();
      const parsed = forceCloseSchema.safeParse(raw);
      if (parsed.success) note = parsed.data.note;
    } catch {
      // Optional body
    }

    const admin = createAdminClient();
    const { data: orderData, error: fetchError } = await admin
      .from("orders")
      .select(
        "id, order_code, driver_id, status, delivery_base_paise, delivery_fee_paise"
      )
      .eq("id", validId.data)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json(
        { error: fetchError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const order = orderData as {
      id: string;
      order_code: string;
      driver_id: string | null;
      status: OrderStatus;
      delivery_base_paise?: number | null;
      delivery_fee_paise: number;
    } | null;

    if (!order) {
      return NextResponse.json(
        { error: "Order not found.", code: "ORDER_NOT_FOUND" },
        { status: 404 }
      );
    }

    if (
      order.status === "CANCELLED_FREE" ||
      order.status === "CANCELLED_POST_ACCEPT"
    ) {
      return NextResponse.json(
        {
          error: `Cannot force-close a cancelled order (${order.status}).`,
          code: "INVALID_ORDER_STATE",
        },
        { status: 409 }
      );
    }

    const nowIso = new Date().toISOString();
    if (order.status !== "DELIVERED") {
      const { error: updateErr } = await admin
        .from("orders")
        .update({
          status: "DELIVERED",
          handover_mode: "ADMIN_FORCE_CLOSED",
          delivered_at: nowIso,
        })
        .eq("id", order.id);

      if (updateErr) {
        return NextResponse.json(
          { error: updateErr.message, code: "DB_ERROR" },
          { status: 500 }
        );
      }
    }

    // Resolve any open OTP_DEADLOCK tickets for this order
    await admin
      .from("support_tickets")
      .update({
        status: "FORCE_CLOSED",
        resolved_at: nowIso,
        resolved_by: adminUser.id,
        metadata_json: note ? { force_close_note: note } : null,
      })
      .eq("order_id", order.id)
      .eq("category", "OTP_DEADLOCK")
      .in("status", ["OPEN", "IN_PROGRESS"]);

    // Credit full driver earnings idempotently
    const driverEarningPaise =
      typeof order.delivery_base_paise === "number"
        ? order.delivery_base_paise
        : order.delivery_fee_paise;

    if (order.driver_id && driverEarningPaise > 0) {
      await creditWalletAtomic({
        userId: order.driver_id,
        amountPaise: driverEarningPaise,
        entryType: "DRIVER_EARNING",
        orderId: order.id,
        note: `Delivery earning (admin force-close) for order ${order.order_code}`,
        idempotencyKey: `earn_${order.id}`,
      });
    }

    await broadcastOrderEvent(admin, order.id, "admin_force_closed", {
      order_id: order.id,
      order_code: order.order_code,
      status: "DELIVERED",
      handover_mode: "ADMIN_FORCE_CLOSED",
      delivered_at: nowIso,
    });

    return NextResponse.json(
      {
        force_closed: true,
        order_id: order.id,
        order_code: order.order_code,
        status: "DELIVERED",
        handover_mode: "ADMIN_FORCE_CLOSED",
        delivered_at: nowIso,
        driver_earned_paise: order.driver_id ? driverEarningPaise : 0,
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
