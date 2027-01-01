import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import {
  executeMerchantOrderReady,
  executeMerchantOrderRespond,
  type OrderForMerchantRespond,
} from "@/lib/orders/merchant-actions";
import { createAdminClient } from "@/lib/supabase/admin";

const uuidSchema = z.string().uuid();

const merchantActionSchema = z.object({
  action: z.enum(["accept", "reject", "mark_ready"]),
  prep_mins: z.number().int().min(5).max(120).optional(),
  reject_reason: z.string().trim().max(250).optional(),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Admin merchant-action override (`ADMIN` / `SUPER_ADMIN`).
 * Executes accept / reject / mark_ready on behalf of a restaurant using the exact
 * same transition, deadline auto-expire, and refund helpers as merchant routes,
 * without altering `restaurants.owner_user_id`.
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

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body.", code: "INVALID_JSON" },
        { status: 400 }
      );
    }

    const parsed = merchantActionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid merchant override action.",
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
        "id, order_code, customer_id, restaurant_id, status, total_paise, food_subtotal_paise, merchant_deadline_at, merchant_ready_at, cancel_stage"
      )
      .eq("id", validId.data)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json(
        { error: fetchError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const order = orderData as
      | (OrderForMerchantRespond & { merchant_ready_at?: string | null })
      | null;

    if (!order) {
      return NextResponse.json(
        { error: "Order not found.", code: "ORDER_NOT_FOUND" },
        { status: 404 }
      );
    }

    if (parsed.data.action === "accept") {
      return executeMerchantOrderRespond(admin, order, {
        action: "ACCEPT",
        prepMins: parsed.data.prep_mins,
        actedByAdminId: adminUser.id,
      });
    }

    if (parsed.data.action === "reject") {
      return executeMerchantOrderRespond(admin, order, {
        action: "REJECT",
        rejectReason: parsed.data.reject_reason,
        actedByAdminId: adminUser.id,
      });
    }

    return executeMerchantOrderReady(admin, order, {
      actedByAdminId: adminUser.id,
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
