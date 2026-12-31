import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import {
  createWalletTopupSession,
  getAppBaseUrl,
  getPaymentMode,
  getPaymentProvider,
  isWalletTopupEnabled,
  PaymentGatewayConfigError,
  WALLET_TOPUP_DISABLED_ERROR,
} from "@/lib/payments/provider";
import { checkRateLimit, rateLimitExceededResponse } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";

const createTopupSchema = z.object({
  amount_paise: z.number().int().min(1000).max(500000),
  client_idempotency_key: z.string().trim().min(1).max(128).optional(),
});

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

    const mode = getPaymentMode();
    if (mode === "mock") {
      return NextResponse.json(
        {
          error: "Use /api/wallet/mock-topup when PAYMENT_MODE=mock.",
          code: "USE_MOCK_TOPUP",
        },
        { status: 400 }
      );
    }

    const limit = checkRateLimit(`wallet-topup:${user.id}`, {
      maxRequests: 10,
      windowMs: 60_000,
    });
    if (!limit.allowed) {
      return rateLimitExceededResponse(limit.retryAfterSeconds);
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

    const parsed = createTopupSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            "amount_paise must be an integer between 1000 (₹10) and 500000 (₹5,000).",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const clientKey = parsed.data.client_idempotency_key;
    const topupOrderId = clientKey
      ? `topup_${crypto
          .createHash("sha256")
          .update(`${user.id}:${clientKey}`)
          .digest("hex")
          .slice(0, 32)}`
      : `topup_${crypto.randomUUID().replace(/-/g, "").toLowerCase()}`;
    const admin = createAdminClient();

    if (clientKey) {
      const { data: existingTopup } = await admin
        .from("wallet_topup_orders")
        .select("id, user_id, amount_paise, status, payment_session_id")
        .eq("id", topupOrderId)
        .eq("user_id", user.id)
        .maybeSingle();

      if (existingTopup && existingTopup.payment_session_id) {
        const provider = getPaymentProvider();
        const isPayu = provider === "payu";
        const isRazorpay = provider === "razorpay";
        const keyId = isRazorpay
          ? process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID?.trim() ||
            process.env.RAZORPAY_KEY_ID?.trim() ||
            null
          : null;
        return NextResponse.json(
          {
            topup_order_id: existingTopup.id,
            amount_paise: existingTopup.amount_paise,
            mode,
            provider,
            payment_session_id: existingTopup.payment_session_id,
            payment_url: isPayu
              ? `${getAppBaseUrl(new URL(request.url).origin)}/pay/payu/${encodeURIComponent(existingTopup.payment_session_id)}`
              : isRazorpay
                ? `${getAppBaseUrl(new URL(request.url).origin)}/pay/razorpay/${encodeURIComponent(existingTopup.payment_session_id)}`
                : null,
            ...(isRazorpay
              ? {
                  razorpay_order_id: existingTopup.payment_session_id,
                  amount: existingTopup.amount_paise,
                  currency: "INR",
                  key_id: keyId,
                }
              : {}),
            idempotent: true,
          },
          { status: 200 }
        );
      }
    }

    const { error: insertError } = await admin
      .from("wallet_topup_orders")
      .insert({
        id: topupOrderId,
        user_id: user.id,
        amount_paise: parsed.data.amount_paise,
        status: "PENDING",
      });

    if (insertError) {
      const isUniqueViolation =
        insertError.code === "23505" ||
        insertError.message.toLowerCase().includes("duplicate key");

      if (clientKey && isUniqueViolation) {
        const { data: existingTopup } = await admin
          .from("wallet_topup_orders")
          .select("id, user_id, amount_paise, status, payment_session_id")
          .eq("id", topupOrderId)
          .eq("user_id", user.id)
          .maybeSingle();

        if (existingTopup) {
          return NextResponse.json(
            {
              topup_order_id: existingTopup.id,
              amount_paise: existingTopup.amount_paise,
              mode,
              provider: getPaymentProvider(),
              payment_session_id: existingTopup.payment_session_id,
              payment_url: null,
              idempotent: true,
            },
            { status: 200 }
          );
        }
      }

      return NextResponse.json(
        { error: insertError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const provider = getPaymentProvider();
    const reqOrigin = new URL(request.url).origin;
    const baseUrl = getAppBaseUrl(reqOrigin);
    const returnUrl =
      provider === "payu" ||
      provider === "instamojo" ||
      provider === "razorpay"
        ? `${baseUrl}/app?wallet_topup_id=${topupOrderId}`
        : `${baseUrl}/app?wallet_topup_id={order_id}`;
    const notifyUrl =
      provider === "payu"
        ? `${baseUrl}/api/webhooks/payu`
        : provider === "razorpay"
          ? `${baseUrl}/api/webhooks/razorpay`
          : provider === "instamojo"
            ? `${baseUrl}/api/webhooks/instamojo`
            : `${baseUrl}/api/webhooks/cashfree`;

    let session;
    try {
      session = await createWalletTopupSession({
        topupOrderId,
        amountPaise: parsed.data.amount_paise,
        customerId: user.id,
        customerPhone: user.phone,
        customerName: user.full_name,
        customerEmail: user.email,
        returnUrl,
        notifyUrl,
      });
    } catch (err) {
      await admin
        .from("wallet_topup_orders")
        .update({ status: "FAILED" })
        .eq("id", topupOrderId);

      if (err instanceof PaymentGatewayConfigError) {
        return NextResponse.json(
          {
            error: err.message,
            code: "PAYMENT_GATEWAY_NOT_CONFIGURED",
          },
          { status: 500 }
        );
      }

      return NextResponse.json(
        {
          error:
            err instanceof Error
              ? err.message
              : "Failed to create payment session for wallet top-up.",
          code: "PAYMENT_INIT_FAILED",
        },
        { status: 502 }
      );
    }

    await admin
      .from("wallet_topup_orders")
      .update({
        payment_session_id: session.payment_session_id,
        cf_order_id: session.cf_order_id ?? null,
      })
      .eq("id", topupOrderId);

    return NextResponse.json(
      {
        topup_order_id: topupOrderId,
        amount_paise: parsed.data.amount_paise,
        mode: session.mode,
        provider: session.provider ?? provider,
        payment_session_id: session.payment_session_id,
        payment_url: session.payment_url,
        ...(session.payu_bolt ? { payu_bolt: session.payu_bolt } : {}),
        ...(session.razorpay_order_id
          ? {
              razorpay_order_id: session.razorpay_order_id,
              amount: session.amount_paise ?? parsed.data.amount_paise,
              currency: session.currency ?? "INR",
              key_id: session.razorpay_key_id ?? null,
            }
          : {}),
      },
      { status: 201 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
