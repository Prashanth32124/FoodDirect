import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import {
  fetchPaymentOrderStatus,
  getPaymentMode,
  getPaymentProvider,
  isWalletTopupEnabled,
  WALLET_TOPUP_DISABLED_ERROR,
} from "@/lib/payments/provider";
import { verifyPayuResponseHash } from "@/lib/payments/payu";
import { createAdminClient } from "@/lib/supabase/admin";
import { creditWalletAtomic } from "@/lib/wallet";
import type { WalletTopupStatus } from "@/types/database";

const verifyTopupSchema = z.object({
  topup_order_id: z.string().regex(/^topup_[a-f0-9]{32}$/),
  payu_response: z.record(z.string(), z.unknown()).optional(),
});

interface TopupRow {
  id: string;
  user_id: string;
  amount_paise: number;
  status: WalletTopupStatus;
  payment_session_id: string | null;
  cf_order_id: string | null;
}

export async function POST(request: Request) {
  if (!isWalletTopupEnabled()) {
    return NextResponse.json(
      {
        error: WALLET_TOPUP_DISABLED_ERROR,
        code: "WALLET_TOPUP_DISABLED",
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

    const parsed = verifyTopupSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid topup_order_id.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: topupData, error: fetchError } = await admin
      .from("wallet_topup_orders")
      .select("id, user_id, amount_paise, status, payment_session_id, cf_order_id")
      .eq("id", parsed.data.topup_order_id)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json(
        { error: fetchError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const topup = topupData as TopupRow | null;
    if (!topup) {
      return NextResponse.json(
        { error: "Wallet top-up order not found.", code: "TOPUP_NOT_FOUND" },
        { status: 404 }
      );
    }

    if (topup.user_id !== user.id) {
      return NextResponse.json(
        { error: "Not authorized to verify this top-up.", code: "FORBIDDEN" },
        { status: 403 }
      );
    }

    // Already paid: crash-heal idempotent credit safely and return
    if (topup.status === "PAID") {
      await creditWalletAtomic({
        userId: topup.user_id,
        amountPaise: topup.amount_paise,
        entryType: "CREDIT",
        orderId: null,
        note: `Wallet top-up via Cashfree (${topup.id})`,
        idempotencyKey: `cf_topup_${topup.id}`,
      });

      return NextResponse.json(
        {
          topup_order_id: topup.id,
          status: "PAID",
          credited: true,
          amount_paise: topup.amount_paise,
        },
        { status: 200 }
      );
    }

    if (topup.status === "FAILED") {
      return NextResponse.json(
        {
          topup_order_id: topup.id,
          status: "FAILED",
          credited: false,
          amount_paise: topup.amount_paise,
        },
        { status: 200 }
      );
    }

    if (getPaymentMode() === "mock") {
      return NextResponse.json(
        {
          topup_order_id: topup.id,
          status: topup.status,
          credited: false,
          amount_paise: topup.amount_paise,
        },
        { status: 200 }
      );
    }

    const activeProvider = getPaymentProvider();
    const resp = parsed.data.payu_response;
    if (
      activeProvider === "payu" &&
      resp &&
      typeof resp.hash === "string" &&
      resp.hash.trim()
    ) {
      const validHash = verifyPayuResponseHash(
        {
          key: String(resp.key ?? "").trim(),
          txnid: String(resp.txnid ?? "").trim(),
          amount: String(resp.amount ?? "").trim(),
          productinfo: String(resp.productinfo ?? "").trim(),
          firstname: String(resp.firstname ?? "").trim(),
          email: String(resp.email ?? "").trim(),
          status: String(resp.status ?? "").trim(),
          udf1: String(resp.udf1 ?? "").trim(),
          udf2: String(resp.udf2 ?? "").trim(),
          udf3: String(resp.udf3 ?? "").trim(),
          udf4: String(resp.udf4 ?? "").trim(),
          udf5: String(resp.udf5 ?? "").trim(),
          additionalCharges: resp.additionalCharges
            ? String(resp.additionalCharges).trim()
            : undefined,
        },
        resp.hash
      );
      if (!validHash) {
        return NextResponse.json(
          {
            error: "Invalid PayU payment response signature.",
            code: "INVALID_SIGNATURE",
          },
          { status: 400 }
        );
      }
    }

    const providerLabel =
      activeProvider === "payu"
        ? "PayU"
        : activeProvider === "razorpay"
          ? "Razorpay"
          : activeProvider === "instamojo"
            ? "Instamojo"
            : "Cashfree";
    const cfStatus = await fetchPaymentOrderStatus(
      topup.id,
      topup.payment_session_id ?? topup.cf_order_id
    );

    if (cfStatus.order_status === "PAID") {
      if (
        cfStatus.order_amount_paise !== null &&
        cfStatus.order_amount_paise !== topup.amount_paise
      ) {
        return NextResponse.json(
          {
            error: `${providerLabel} paid amount does not match top-up amount.`,
            code: "AMOUNT_MISMATCH",
          },
          { status: 400 }
        );
      }

      await admin
        .from("wallet_topup_orders")
        .update({
          status: "PAID",
          ...(cfStatus.cf_order_id ? { cf_order_id: cfStatus.cf_order_id } : {}),
        })
        .eq("id", topup.id)
        .eq("status", "PENDING");

      // Same idempotency key `cf_topup_<id>` as webhook -> zero double-credit
      await creditWalletAtomic({
        userId: topup.user_id,
        amountPaise: topup.amount_paise,
        entryType: "CREDIT",
        orderId: null,
        note: `Wallet top-up via ${providerLabel} (${topup.id})`,
        idempotencyKey: `cf_topup_${topup.id}`,
      });

      return NextResponse.json(
        {
          topup_order_id: topup.id,
          status: "PAID",
          credited: true,
          amount_paise: topup.amount_paise,
        },
        { status: 200 }
      );
    }

    if (
      cfStatus.order_status === "EXPIRED" ||
      cfStatus.order_status === "TERMINATED"
    ) {
      await admin
        .from("wallet_topup_orders")
        .update({ status: "FAILED" })
        .eq("id", topup.id)
        .eq("status", "PENDING");

      return NextResponse.json(
        {
          topup_order_id: topup.id,
          status: "FAILED",
          credited: false,
          amount_paise: topup.amount_paise,
        },
        { status: 200 }
      );
    }

    return NextResponse.json(
      {
        topup_order_id: topup.id,
        status: "PENDING",
        credited: false,
        amount_paise: topup.amount_paise,
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
