import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OrderStatus } from "@/types/database";

const uuidSchema = z.string().uuid();

const READY_ELIGIBLE_STATUSES: OrderStatus[] = [
  "CONFIRMED",
  "DRIVER_ASSIGNED",
  "DRIVER_AT_RESTAURANT",
];

interface RouteContext {
  params: Promise<{ id: string }>;
}

interface OrderForReady {
  id: string;
  order_code: string;
  restaurant_id: string;
  status: OrderStatus;
  merchant_ready_at?: string | null;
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

    const admin = createAdminClient();
    const { data: orderData, error: fetchError } = await admin
      .from("orders")
      .select("id, order_code, restaurant_id, status, merchant_ready_at")
      .eq("id", validId.data)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json(
        { error: fetchError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const order = orderData as OrderForReady | null;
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

    return NextResponse.json(
      { order: updated, already_ready: false },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
