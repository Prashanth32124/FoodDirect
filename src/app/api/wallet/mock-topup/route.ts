import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { isMockPaymentCompleteAllowed } from "@/lib/payments/provider";
import { creditWalletAtomic, WalletError } from "@/lib/wallet";

const mockTopUpSchema = z.object({
  amount_paise: z.number().int().min(1000).max(500000),
  client_idempotency_key: z.string().trim().min(1).max(128).optional(),
});

export async function POST(request: Request) {
  if (!isMockPaymentCompleteAllowed() || process.env.NODE_ENV === "production") {
    return NextResponse.json(
      {
        error: "Mock wallet top-up is disabled in this environment.",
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

    const parsed = mockTopUpSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "amount_paise must be an integer between 1000 (₹10) and 500000 (₹5,000).",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const idempotencyKey = parsed.data.client_idempotency_key
      ? `mock_topup_${user.id}_${parsed.data.client_idempotency_key}`
      : `mock_topup_${crypto.randomUUID()}`;

    const ledgerEntry = await creditWalletAtomic({
      userId: user.id,
      amountPaise: parsed.data.amount_paise,
      entryType: "CREDIT",
      orderId: null,
      note: "Mock pilot test credit",
      idempotencyKey,
    });

    return NextResponse.json(
      {
        ok: true,
        ledger_entry: ledgerEntry,
        cached_balance_paise: ledgerEntry.balance_after_paise,
      },
      { status: 200 }
    );
  } catch (error) {
    if (error instanceof WalletError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: 400 }
      );
    }
    return authErrorResponse(error);
  }
}
