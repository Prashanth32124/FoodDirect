import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedUser } from "@/lib/auth";
import {
  fetchRazorpayPayment,
  verifyRazorpayCheckoutSignature,
} from "@/lib/payments/provider";
import {
  settleRazorpayOrderPayment,
  settleRazorpayTopupPayment,
} from "@/lib/payments/razorpay-settlement";
import { createAdminClient } from "@/lib/supabase/admin";

const verifySchema = z.object({
  razorpay_order_id: z.string().trim().min(5).max(128),
  razorpay_payment_id: z.string().trim().min(5).max(128),
  razorpay_signature: z.string().trim().min(10).max(256),
  order_id: z.string().uuid().optional(),
  topup_order_id: z
    .string()
    .regex(/^topup_[a-f0-9]{32}$/)
    .optional(),
});

export async function POST(request: Request) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body.", code: "INVALID_JSON" },
      { status: 400 }
    );
  }

  const parsed = verifySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid Razorpay verification payload.",
        code: "VALIDATION_ERROR",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  // 1. Strictly verify checkout HMAC-SHA256 signature using constant-time comparison
  const sigValid = verifyRazorpayCheckoutSignature({
    razorpay_order_id: parsed.data.razorpay_order_id,
    razorpay_payment_id: parsed.data.razorpay_payment_id,
    razorpay_signature: parsed.data.razorpay_signature,
  });

  if (!sigValid) {
    return NextResponse.json(
      { error: "Invalid Razorpay checkout signature.", code: "INVALID_SIGNATURE" },
      { status: 401 }
    );
  }

  // 2. Confirm captured/authorized payment status directly with Razorpay server-side
  let payment;
  try {
    payment = await fetchRazorpayPayment(parsed.data.razorpay_payment_id);
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Could not verify payment with Razorpay.",
        code: "RAZORPAY_LOOKUP_FAILED",
      },
      { status: 502 }
    );
  }

  if (
    payment.order_id &&
    payment.order_id !== parsed.data.razorpay_order_id
  ) {
    return NextResponse.json(
      {
        error: "Razorpay payment does not belong to this order.",
        code: "ORDER_ID_MISMATCH",
      },
      { status: 400 }
    );
  }

  if (payment.status !== "captured" && payment.status !== "authorized") {
    return NextResponse.json(
      {
        error: `Payment is not captured yet (status: ${payment.status}).`,
        code: "PAYMENT_NOT_CAPTURED",
        payment_status: payment.status,
      },
      { status: 409 }
    );
  }

  const currency = String(payment.currency ?? "INR").toUpperCase();
  if (currency !== "INR") {
    return NextResponse.json(
      { error: "Payment currency must be INR.", code: "CURRENCY_MISMATCH" },
      { status: 400 }
    );
  }

  // 3. Determine whether this payment is for a Wallet Top-Up or Order Checkout
  const notesTopupId = payment.notes?.wallet_topup_id ?? null;
  const notesOrderId = payment.notes?.order_id ?? null;
  const isTopupHint =
    Boolean(parsed.data.topup_order_id) ||
    Boolean(notesTopupId) ||
    payment.notes?.purpose === "wallet_topup";

  const admin = createAdminClient();
  const sessionUser = await getAuthenticatedUser(request).catch(() => null);

  let isTopup = isTopupHint;
  if (!isTopup && !parsed.data.order_id && !notesOrderId) {
    const { data: topupCheck } = await admin
      .from("wallet_topup_orders")
      .select("id, user_id")
      .eq("payment_session_id", parsed.data.razorpay_order_id)
      .maybeSingle();
    if (topupCheck) {
      isTopup = true;
    }
  }

  if (isTopup) {
    const topupId = parsed.data.topup_order_id ?? notesTopupId;
    if (sessionUser) {
      let ownershipQuery = admin
        .from("wallet_topup_orders")
        .select("user_id");
      ownershipQuery = topupId
        ? ownershipQuery.eq("id", topupId)
        : ownershipQuery.eq("payment_session_id", parsed.data.razorpay_order_id);
      const { data: ownerRow } = await ownershipQuery.maybeSingle();
      if (ownerRow && ownerRow.user_id !== sessionUser.id) {
        return NextResponse.json(
          { error: "Not authorized to verify this top-up.", code: "FORBIDDEN" },
          { status: 403 }
        );
      }
    }

    const result = await settleRazorpayTopupPayment({
      topupOrderId: topupId,
      razorpayOrderId: parsed.data.razorpay_order_id,
      razorpayPaymentId: parsed.data.razorpay_payment_id,
      amountPaise: payment.amount,
      currency,
    });
    return NextResponse.json(result.body, { status: result.status });
  }

  const orderId = parsed.data.order_id ?? notesOrderId;
  if (sessionUser) {
    let ownershipQuery = admin.from("orders").select("customer_id");
    ownershipQuery = orderId
      ? ownershipQuery.eq("id", orderId)
      : ownershipQuery.eq("pg_payment_session_id", parsed.data.razorpay_order_id);
    const { data: ownerRow } = await ownershipQuery.maybeSingle();
    if (ownerRow && ownerRow.customer_id !== sessionUser.id) {
      return NextResponse.json(
        { error: "Not authorized to verify this order.", code: "FORBIDDEN" },
        { status: 403 }
      );
    }
  }

  const result = await settleRazorpayOrderPayment({
    orderId,
    razorpayOrderId: parsed.data.razorpay_order_id,
    razorpayPaymentId: parsed.data.razorpay_payment_id,
    amountPaise: payment.amount,
    currency,
  });
  return NextResponse.json(result.body, { status: result.status });
}
