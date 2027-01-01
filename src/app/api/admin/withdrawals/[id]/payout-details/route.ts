import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { maskBankAccount } from "@/lib/withdrawals";

const uuidSchema = z.string().uuid();
const NO_STORE_CACHE_CONTROL = "no-store, no-cache, must-revalidate, private";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(request: Request, context: RouteContext) {
  try {
    await requireRole(request, ["admin"]);

    const { id } = await context.params;
    const validId = uuidSchema.safeParse(id);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid withdrawal request ID (must be UUID).", code: "INVALID_ID" },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: row, error } = await admin
      .from("withdrawal_requests")
      .select(
        "id, payout_method, upi_id, account_holder_name, bank_account_number, bank_account_number_last4, ifsc_code"
      )
      .eq("id", validId.data)
      .maybeSingle();

    if (error) {
      return NextResponse.json(
        { error: error.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    if (!row) {
      return NextResponse.json(
        { error: "Withdrawal request not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    const last4 =
      (row.bank_account_number_last4 as string | null) ||
      (typeof row.bank_account_number === "string"
        ? row.bank_account_number.slice(-4)
        : null);

    return NextResponse.json(
      {
        payout_details: {
          payout_method: row.payout_method,
          upi_id: row.upi_id ?? null,
          account_holder_name: row.account_holder_name ?? null,
          bank_account_number: row.bank_account_number ?? null,
          bank_account_masked: maskBankAccount(last4),
          ifsc_code: row.ifsc_code ?? null,
        },
      },
      {
        status: 200,
        headers: {
          "Cache-Control": NO_STORE_CACHE_CONTROL,
        },
      }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
