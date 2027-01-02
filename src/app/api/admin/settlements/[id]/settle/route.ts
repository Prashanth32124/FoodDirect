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
      .select("id, restaurant_status, payu_split_ref")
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

    const nowIso = new Date().toISOString();
    const { data: updated, error: updateErr } = await admin
      .from("order_settlement_splits")
      .update({
        restaurant_status: "SETTLED",
        settled_at: nowIso,
        settlement_utr: parsed.data.settlement_utr,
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
