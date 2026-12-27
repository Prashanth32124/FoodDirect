import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { broadcastOrderEvent } from "@/lib/orders/driver-arrival";
import { createAdminClient } from "@/lib/supabase/admin";
import type { HandoverMode, OrderStatus } from "@/types/database";

const uuidSchema = z.string().uuid();
const waiveSchema = z.object({
  accepted_waiver: z.literal(true, {
    message:
      "You must accept the gate drop waiver before waiving OTP verification.",
  }),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Path 3 — Skip Check & Leave at Gate (`GATE_DROP_WAIVED`):
 * Customer explicitly waives OTP verification & missing/spillage refund claims,
 * allowing the driver to mark DELIVERED using the GPS-locked handover photo.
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

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body.", code: "INVALID_JSON" },
        { status: 400 }
      );
    }

    const parsed = waiveSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Gate drop waiver is required.",
          code: "VALIDATION_ERROR",
        },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: orderData, error: fetchError } = await admin
      .from("orders")
      .select(
        "id, order_code, customer_id, status, handover_photo_url, handover_mode"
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
      handover_mode?: HandoverMode | null;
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
          error: "Order must be OUT_FOR_DELIVERY to waive gate drop.",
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

    if (order.handover_mode === "DOORSTEP_ISSUE_OTP") {
      return NextResponse.json(
        {
          error:
            "Cannot waive gate drop after reporting a doorstep item issue.",
          code: "HANDOVER_MODE_LOCKED",
        },
        { status: 409 }
      );
    }

    const { error: updateError } = await admin
      .from("orders")
      .update({
        handover_mode: "GATE_DROP_WAIVED",
        all_items_confirmed: false,
        otp_unlocked_at: null,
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

    await broadcastOrderEvent(admin, order.id, "gate_drop_waived", {
      order_id: order.id,
      order_code: order.order_code,
      handover_mode: "GATE_DROP_WAIVED",
    });

    return NextResponse.json(
      {
        waived: true,
        handover_mode: "GATE_DROP_WAIVED",
        delivery_otp: null,
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
