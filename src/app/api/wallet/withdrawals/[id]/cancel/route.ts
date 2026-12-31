import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { releaseWalletHoldAtomic } from "@/lib/wallet";
import {
  sanitizeWithdrawalForUser,
  type RawWithdrawalRow,
} from "@/lib/withdrawals";

const uuidSchema = z.string().uuid();

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const user = await requireRole(request, ["customer", "driver", "merchant", "admin"]);
    const { id } = await context.params;
    const validId = uuidSchema.safeParse(id);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid withdrawal request ID.", code: "INVALID_ID" },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: existing, error: fetchErr } = await admin
      .from("withdrawal_requests")
      .select("*")
      .eq("id", validId.data)
      .maybeSingle();

    if (fetchErr) {
      return NextResponse.json(
        { error: fetchErr.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }
    if (!existing || existing.user_id !== user.id) {
      return NextResponse.json(
        { error: "Withdrawal request not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    const { data: updated, error: updateErr } = await admin
      .from("withdrawal_requests")
      .update({ status: "CANCELLED" })
      .eq("id", validId.data)
      .eq("status", "PENDING")
      .select("*")
      .maybeSingle();

    if (updateErr) {
      return NextResponse.json(
        { error: updateErr.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }
    if (!updated) {
      return NextResponse.json(
        {
          error: "Only PENDING withdrawal requests can be cancelled.",
          code: "CANNOT_CANCEL",
        },
        { status: 409 }
      );
    }

    const row = updated as RawWithdrawalRow;
    const releaseRow = await releaseWalletHoldAtomic({
      userId: row.user_id,
      amountPaise: row.amount_paise,
      orderId: row.source_order_id ?? null,
      note: "User cancelled pending withdrawal request",
      idempotencyKey: `wd_release_${row.id}`,
    });

    const { data: finalRow } = await admin
      .from("withdrawal_requests")
      .update({ settlement_ledger_entry_id: releaseRow.id })
      .eq("id", row.id)
      .select("*")
      .single();

    return NextResponse.json({
      withdrawal: sanitizeWithdrawalForUser(
        (finalRow ?? row) as RawWithdrawalRow
      ),
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
