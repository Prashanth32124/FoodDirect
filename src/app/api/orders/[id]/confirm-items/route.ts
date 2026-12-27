import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { broadcastOrderEvent } from "@/lib/orders/driver-arrival";
import { createAdminClient } from "@/lib/supabase/admin";
import type { HandoverMode, OrderStatus } from "@/types/database";

const uuidSchema = z.string().uuid();

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Path 1 — Clean Delivery (`ALL_ITEMS_CONFIRMED`):
 * Customer ticks the single checkbox after inspecting their order & handover photo.
 * Only AFTER this call commits does the backend unlock and return the 4-digit OTP.
 */
export async function POST(request: Request, context: RouteContext) {
  try {
    const user = await requireRole(request, ["customer"]);

    const { id } = await context.params;
    const validId = uuidSchema.safeParse(id);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid order ID (must be UUID).", code: "INVALID_ID" },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: orderData, error: fetchError } = await admin
      .from("orders")
      .select(
        "id, order_code, customer_id, status, handover_photo_url, all_items_confirmed, handover_mode, otp_unlocked_at"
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
      customer_id: string;
      status: OrderStatus;
      handover_photo_url?: string | null;
      all_items_confirmed?: boolean;
      handover_mode?: HandoverMode | null;
      otp_unlocked_at?: string | null;
    } | null;

    if (!order) {
      return NextResponse.json(
        { error: "Order not found.", code: "ORDER_NOT_FOUND" },
        { status: 404 }
      );
    }

    if (order.customer_id !== user.id) {
      return NextResponse.json(
        { error: "Order not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    if (order.status !== "OUT_FOR_DELIVERY") {
      return NextResponse.json(
        {
          error: "Order must be OUT_FOR_DELIVERY before confirming items.",
          code: "INVALID_ORDER_STATE",
        },
        { status: 409 }
      );
    }

    if (!order.handover_photo_url) {
      return NextResponse.json(
        {
          error:
            "Waiting for your delivery partner to upload the doorstep handover photo first.",
          code: "HANDOVER_PHOTO_REQUIRED",
        },
        { status: 409 }
      );
    }

    if (
      order.handover_mode === "GATE_DROP_WAIVED" ||
      order.handover_mode === "DOORSTEP_ISSUE_OTP"
    ) {
      return NextResponse.json(
        {
          error: `Order handover mode is already set to ${order.handover_mode}.`,
          code: "HANDOVER_MODE_LOCKED",
        },
        { status: 409 }
      );
    }

    const unlockedAtIso = order.otp_unlocked_at ?? new Date().toISOString();

    const { error: updateError } = await admin
      .from("orders")
      .update({
        all_items_confirmed: true,
        handover_mode: "ALL_ITEMS_CONFIRMED",
        otp_unlocked_at: unlockedAtIso,
      })
      .eq("id", order.id)
      .eq("customer_id", user.id)
      .eq("status", "OUT_FOR_DELIVERY");

    if (updateError) {
      return NextResponse.json(
        { error: updateError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const { data: otpRow, error: otpError } = await admin
      .from("order_delivery_otps")
      .select("otp_code, otp_type")
      .eq("order_id", order.id)
      .maybeSingle();

    if (otpError || !otpRow) {
      return NextResponse.json(
        {
          error: otpError?.message ?? "Delivery OTP unavailable for this order.",
          code: "OTP_UNAVAILABLE",
        },
        { status: 500 }
      );
    }

    // Never include OTP in Realtime broadcast
    await broadcastOrderEvent(admin, order.id, "otp_unlocked", {
      order_id: order.id,
      order_code: order.order_code,
      handover_mode: "ALL_ITEMS_CONFIRMED",
      all_items_confirmed: true,
      otp_unlocked_at: unlockedAtIso,
    });

    return NextResponse.json(
      {
        confirmed: true,
        all_items_confirmed: true,
        handover_mode: "ALL_ITEMS_CONFIRMED",
        otp_unlocked_at: unlockedAtIso,
        delivery_otp: (otpRow as { otp_code: string }).otp_code,
        otp_type:
          (otpRow as { otp_type?: string | null }).otp_type ?? "DELIVERY",
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
