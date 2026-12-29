import { NextResponse } from "next/server";
import { authErrorResponse, requireRole } from "@/lib/auth";
import {
  getPaymentMode,
  getPaymentProvider,
  isMockPaymentCompleteAllowed,
  isWalletTopupEnabled,
} from "@/lib/payments/provider";
import { createAdminClient } from "@/lib/supabase/admin";
import type { WalletLedgerRow } from "@/types/database";

export async function GET(request: Request) {
  try {
    const user = await requireRole(request, [
      "customer",
      "driver",
      "merchant",
      "admin",
    ]);

    const admin = createAdminClient();

    await admin
      .from("wallet_accounts")
      .upsert(
        { user_id: user.id },
        { onConflict: "user_id", ignoreDuplicates: true }
      );

    const { data: wallet, error: walletError } = await admin
      .from("wallet_accounts")
      .select("id, cached_balance_paise, held_balance_paise, updated_at")
      .eq("user_id", user.id)
      .maybeSingle();

    if (walletError) {
      return NextResponse.json(
        { error: walletError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    if (!wallet) {
      return NextResponse.json({
        cached_balance_paise: 0,
        held_balance_paise: 0,
        mock_mode: isMockPaymentCompleteAllowed(),
        payment_mode: getPaymentMode(),
        payment_provider: getPaymentProvider(),
        wallet_topup_enabled: isWalletTopupEnabled(),
        ledger: [],
      });
    }

    const { data: ledgerRows, error: ledgerError } = await admin
      .from("wallet_ledger")
      .select(
        "id, order_id, entry_type, amount_paise, balance_after_paise, note, idempotency_key, created_at"
      )
      .eq("wallet_id", wallet.id as string)
      .order("created_at", { ascending: false })
      .limit(50);

    if (ledgerError) {
      return NextResponse.json(
        { error: ledgerError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    return NextResponse.json({
      cached_balance_paise: wallet.cached_balance_paise as number,
      held_balance_paise: wallet.held_balance_paise as number,
      mock_mode: isMockPaymentCompleteAllowed(),
      payment_mode: getPaymentMode(),
      payment_provider: getPaymentProvider(),
      wallet_topup_enabled: isWalletTopupEnabled(),
      ledger: (ledgerRows ?? []) as WalletLedgerRow[],
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
