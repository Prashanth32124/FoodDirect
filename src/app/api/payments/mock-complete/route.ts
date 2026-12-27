import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { paiseToRupees } from "@/lib/money";
import {
  isMockPaymentCompleteAllowed,
  signWebhookPayload,
} from "@/lib/payments/provider";
import { processSignedCashfreeWebhook } from "@/lib/payments/webhook-handler";
import { createAdminClient } from "@/lib/supabase/admin";

const mockCompleteSchema = z.object({
  order_id: z.string().uuid(),
  outcome: z.enum(["SUCCESS", "FAILED"]),
});

export async function POST(request: Request) {
  if (!isMockPaymentCompleteAllowed()) {
    return NextResponse.json(
      {
        error: "Mock payment completion is disabled in this environment.",
        code: "MOCK_DISABLED",
      },
      { status: 403 }
    );
  }

  try {
    const user = await requireRole(request, ["customer"]);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body.", code: "INVALID_JSON" },
        { status: 400 }
      );
    }

    const parsed = mockCompleteSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid mock-complete payload.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: order, error } = await admin
      .from("orders")
      .select("id, customer_id, upi_paid_paise, status")
      .eq("id", parsed.data.order_id)
      .maybeSingle();

    if (error) {
      return NextResponse.json(
        { error: error.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    if (!order || order.customer_id !== user.id) {
      return NextResponse.json(
        { error: "Order not found.", code: "ORDER_NOT_FOUND" },
        { status: 404 }
      );
    }

    const upiPaise = order.upi_paid_paise as number;
    const amountStr = paiseToRupees(upiPaise);
    const webhookPayload = JSON.stringify({
      type:
        parsed.data.outcome === "SUCCESS"
          ? "PAYMENT_SUCCESS_WEBHOOK"
          : "PAYMENT_FAILED_WEBHOOK",
      data: {
        order: {
          order_id: order.id,
          order_amount: amountStr,
        },
        payment: {
          payment_amount: amountStr,
          payment_status: parsed.data.outcome,
        },
      },
    });

    const timestamp = String(Date.now());
    const signature = signWebhookPayload(webhookPayload, timestamp);

    const result = await processSignedCashfreeWebhook({
      rawBody: webhookPayload,
      timestamp,
      signature,
    });

    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    return authErrorResponse(error);
  }
}
