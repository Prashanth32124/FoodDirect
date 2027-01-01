import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import {
  executeMerchantOrderReady,
  type OrderForMerchantReady,
} from "@/lib/orders/merchant-actions";
import { createAdminClient } from "@/lib/supabase/admin";

const uuidSchema = z.string().uuid();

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

    const order = orderData as OrderForMerchantReady | null;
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

    return executeMerchantOrderReady(admin, order);
  } catch (error) {
    return authErrorResponse(error);
  }
}
