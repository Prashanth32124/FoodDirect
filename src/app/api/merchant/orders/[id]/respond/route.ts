import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import {
  executeMerchantOrderRespond,
  type OrderForMerchantRespond,
} from "@/lib/orders/merchant-actions";
import { createAdminClient } from "@/lib/supabase/admin";

const uuidSchema = z.string().uuid();

const respondSchema = z.object({
  action: z.enum(["ACCEPT", "REJECT"]),
  reject_reason: z.string().trim().max(250).optional(),
});

interface RouteContext {
  params: Promise<{ id: string }>;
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

    const order = orderData as OrderForMerchantRespond | null;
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

    return executeMerchantOrderRespond(admin, order, {
      action: parsed.data.action,
      rejectReason: parsed.data.reject_reason,
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
