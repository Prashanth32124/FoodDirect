import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";

const uuidSchema = z.string().uuid();

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const user = await requireRole(request, ["driver"]);

    const { id } = await context.params;
    const validId = uuidSchema.safeParse(id);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid order ID (must be UUID).", code: "INVALID_ID" },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: order, error: fetchError } = await admin
      .from("orders")
      .select("id, driver_id, status")
      .eq("id", validId.data)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json(
        { error: fetchError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    if (!order) {
      return NextResponse.json(
        { error: "Order not found.", code: "ORDER_NOT_FOUND" },
        { status: 404 }
      );
    }

    if (order.driver_id !== user.id) {
      return NextResponse.json(
        { error: "This order is not assigned to you.", code: "FORBIDDEN" },
        { status: 403 }
      );
    }

    const { data: updated, error: updateError } = await admin
      .from("orders")
      .update({ status: "DRIVER_AT_RESTAURANT" })
      .eq("id", validId.data)
      .eq("driver_id", user.id)
      .eq("status", "DRIVER_ASSIGNED")
      .select("id, order_code, status, restaurant_id")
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
          error: "Order is not in DRIVER_ASSIGNED state.",
          code: "INVALID_ORDER_STATE",
        },
        { status: 409 }
      );
    }

    return NextResponse.json({ order: updated }, { status: 200 });
  } catch (error) {
    return authErrorResponse(error);
  }
}
