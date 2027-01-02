import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";

const uuidSchema = z.string().uuid();
const settleSchema = z.object({
  settlement_utr: z
    .string()
    .trim()
    .min(4, "Enter a valid UTR / bank reference number (min 4 characters).")
    .max(80),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, context: RouteContext) {
  try {
    await requireRole(request, ["admin"]);

    const { id } = await context.params;
    const validId = uuidSchema.safeParse(id);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid settlement ID.", code: "INVALID_ID" },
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

    const parsed = settleSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid UTR.",
          code: "VALIDATION_ERROR",
        },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: existing, error: fetchErr } = await admin
      .from("order_settlement_splits")
      .select(
        "id, order_id, restaurant_status, payu_split_ref, gateway_payment_id, gateway_settlement_utr"
      )
      .eq("id", validId.data)
      .maybeSingle();

    if (fetchErr || !existing) {
      return NextResponse.json(
        { error: fetchErr?.message ?? "Settlement split not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    if (existing.restaurant_status === "SETTLED") {
      return NextResponse.json(
        {
          error: "This settlement split has already been marked as SETTLED.",
          code: "ALREADY_SETTLED",
        },
        { status: 409 }
      );
    }

    if (
      existing.restaurant_status !== "RELEASED_ON_QR_SCAN" &&
      (existing.restaurant_status !== "PAYU_RELEASE_REQUESTED" || !existing.payu_split_ref)
    ) {
      return NextResponse.json(
        {
          error: `Cannot mark settlement as SETTLED from status ${existing.restaurant_status}.`,
          code: "INVALID_STATE",
        },
        { status: 409 }
      );
    }

    // Prevent confusing the customer's PayU payment ID or inbound gateway settlement UTR
    // with the outgoing bank payout UTR sent to the restaurant.
    let orderPgPaymentId: string | null = null;
    if (typeof existing.order_id === "string" && existing.order_id) {
      try {
        const { data: ord } = await admin
          .from("orders")
          .select("pg_payment_id")
          .eq("id", existing.order_id)
          .maybeSingle();
        if (typeof ord?.pg_payment_id === "string" && ord.pg_payment_id.trim()) {
          orderPgPaymentId = ord.pg_payment_id.trim();
        }
      } catch {
        orderPgPaymentId = null;
      }
    }

    const providedUtr = parsed.data.settlement_utr.trim();
    const blockedRefs = [
      typeof existing.gateway_payment_id === "string"
        ? existing.gateway_payment_id.trim()
        : "",
      orderPgPaymentId ?? "",
      typeof existing.gateway_settlement_utr === "string"
        ? existing.gateway_settlement_utr.trim()
        : "",
    ].filter(Boolean);

    if (blockedRefs.some((ref) => ref.toLowerCase() === providedUtr.toLowerCase())) {
      return NextResponse.json(
        {
          error:
            "This reference matches the customer's PayU payment ID or inbound gateway settlement UTR. Enter the outgoing bank payout UTR sent to the restaurant instead.",
          code: "UTR_MATCHES_CUSTOMER_OR_GATEWAY_REF",
        },
        { status: 400 }
      );
    }

    const nowIso = new Date().toISOString();
    const { data: updated, error: updateErr } = await admin
      .from("order_settlement_splits")
      .update({
        restaurant_status: "SETTLED",
        settled_at: nowIso,
        settlement_utr: providedUtr,
        outgoing_utr_source: "MANUAL_ADMIN",
        outgoing_utr_matches_customer_ref: false,
      })
      .eq("id", validId.data)
      .in("restaurant_status", ["RELEASED_ON_QR_SCAN", "PAYU_RELEASE_REQUESTED"])
      .select("*")
      .maybeSingle();

    if (updateErr || !updated) {
      return NextResponse.json(
        { error: updateErr?.message ?? "Settlement state changed concurrently.", code: "CONFLICT" },
        { status: 409 }
      );
    }

    return NextResponse.json({ settlement: updated }, { status: 200 });
  } catch (error) {
    return authErrorResponse(error);
  }
}
