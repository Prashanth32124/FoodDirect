import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import {
  advanceOrderIfCounterQrPayout,
  isStaleInitiated,
  STALE_INITIATED_MS,
} from "@/lib/payments/retry";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OrderStatus, PayoutStatus } from "@/types/database";

const uuidSchema = z.string().uuid();

// Safeguard #3: strict alphanumeric/hyphen/underscore UTR validation (6-64 chars)
const manualOverrideSchema = z.object({
  external_utr: z
    .string()
    .trim()
    .regex(
      /^[A-Za-z0-9_-]{6,64}$/,
      "external_utr must be 6-64 alphanumeric, hyphen, or underscore characters."
    ),
  note: z.string().trim().max(300).optional(),
});

interface RouteContext {
  params: Promise<{ transferId: string }>;
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const adminUser = await requireRole(request, ["admin"]);

    const { transferId } = await context.params;
    const validId = uuidSchema.safeParse(transferId);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid transferId (must be UUID).", code: "INVALID_ID" },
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

    const parsed = manualOverrideSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid manual override payload.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const normalizedUtr = parsed.data.external_utr.trim().toUpperCase();
    const admin = createAdminClient();
    const { data: existingData, error: fetchError } = await admin
      .from("payout_transfers")
      .select("id, order_id, status, idempotency_key, amount_paise, updated_at")
      .eq("id", validId.data)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json(
        { error: fetchError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const existing = existingData as {
      id: string;
      order_id: string;
      status: PayoutStatus;
      idempotency_key: string;
      amount_paise: number;
      updated_at: string;
    } | null;

    if (!existing) {
      return NextResponse.json(
        { error: "Payout transfer not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    if (existing.status === "SUCCESS" || existing.status === "MANUAL_PAID") {
      return NextResponse.json(
        {
          error: "This payout transfer has already been settled.",
          code: "ALREADY_SETTLED",
        },
        { status: 409 }
      );
    }

    if (existing.status === "VOIDED") {
      return NextResponse.json(
        {
          error: "This payout transfer was voided and cannot be manually settled.",
          code: "TRANSFER_VOIDED",
        },
        { status: 409 }
      );
    }

    const nowMs = Date.now();
    const staleInitiated =
      existing.status === "INITIATED" &&
      isStaleInitiated(existing.updated_at, nowMs);

    if (existing.status === "INITIATED" && !staleInitiated) {
      return NextResponse.json(
        {
          error: "A payout attempt is currently in progress for this transfer.",
          code: "PAYOUT_IN_PROGRESS",
        },
        { status: 409 }
      );
    }

    // Refuse manual override if linked order is unpaid or Stage-1 cancelled
    const { data: orderData } = await admin
      .from("orders")
      .select("id, status")
      .eq("id", existing.order_id)
      .maybeSingle();

    const linkedOrder = orderData as { id: string; status: OrderStatus } | null;
    if (
      linkedOrder &&
      (linkedOrder.status === "CANCELLED_FREE" ||
        linkedOrder.status === "CREATED")
    ) {
      return NextResponse.json(
        {
          error: `Cannot mark payout settled because order is ${linkedOrder.status}.`,
          code: "ORDER_CANCELLED_NO_PAYOUT",
        },
        { status: 409 }
      );
    }

    // Pre-check duplicate UTR among already-settled transfers
    const { data: dupRows } = await admin
      .from("payout_transfers")
      .select("id, pg_transfer_ref, status")
      .in("status", ["SUCCESS", "MANUAL_PAID"])
      .neq("id", existing.id);

    const hasDupUtr = ((dupRows ?? []) as Array<{
      id: string;
      pg_transfer_ref: string | null;
    }>).some(
      (row) =>
        typeof row.pg_transfer_ref === "string" &&
        row.pg_transfer_ref.trim().toUpperCase() === normalizedUtr
    );

    if (hasDupUtr) {
      return NextResponse.json(
        {
          error: `UTR ${normalizedUtr} has already been recorded on another settled payout.`,
          code: "DUPLICATE_UTR",
        },
        { status: 409 }
      );
    }

    const overriddenAtIso = new Date(nowMs).toISOString();
    const staleCutoffIso = new Date(nowMs - STALE_INITIATED_MS).toISOString();

    const updatePayload = {
      status: "MANUAL_PAID" as const,
      pg_transfer_ref: normalizedUtr,
      overridden_by: adminUser.id,
      overridden_at: overriddenAtIso,
      override_note: parsed.data.note ?? null,
    };

    const updateQuery = staleInitiated
      ? admin
          .from("payout_transfers")
          .update(updatePayload)
          .eq("id", existing.id)
          .eq("status", "INITIATED")
          .lt("updated_at", staleCutoffIso)
      : admin
          .from("payout_transfers")
          .update(updatePayload)
          .eq("id", existing.id)
          .in("status", ["RETRY", "FAILED"]);

    const { data: updatedData, error: updateError } = await updateQuery
      .select(
        "id, order_id, status, pg_transfer_ref, last_error, overridden_by, overridden_at, override_note, idempotency_key, amount_paise"
      )
      .maybeSingle();

    if (updateError) {
      const isUniqueUtr =
        updateError.code === "23505" ||
        (updateError.message ?? "").includes("idx_payout_transfers_unique_utr");
      if (isUniqueUtr) {
        return NextResponse.json(
          {
            error: `UTR ${normalizedUtr} has already been recorded on another settled payout.`,
            code: "DUPLICATE_UTR",
          },
          { status: 409 }
        );
      }
      return NextResponse.json(
        { error: updateError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const updated = updatedData as {
      id: string;
      order_id: string;
      status: PayoutStatus;
      pg_transfer_ref: string | null;
      last_error: string | null;
      overridden_by: string | null;
      overridden_at: string | null;
      override_note: string | null;
      idempotency_key: string;
      amount_paise: number;
    } | null;

    if (!updated) {
      return NextResponse.json(
        {
          error: "Transfer state changed concurrently. Refresh and try again.",
          code: "PAYOUT_STATE_CHANGED",
        },
        { status: 409 }
      );
    }

    // Advance linked order ONLY if this is a Counter QR (`payout_`) transfer
    const orderAdvanced = await advanceOrderIfCounterQrPayout(
      admin,
      updated.order_id,
      updated.idempotency_key,
      overriddenAtIso
    );

    return NextResponse.json(
      {
        ok: true,
        transfer: updated,
        order_advanced: orderAdvanced,
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
