import { NextResponse } from "next/server";
import { verifyRazorpayWebhookSignature } from "@/lib/payments/provider";
import {
  markRazorpayPaymentFailed,
  processRazorpayRefundEvent,
  settleRazorpayOrderPayment,
  settleRazorpayTopupPayment,
} from "@/lib/payments/razorpay-settlement";

interface RazorpayWebhookPayload {
  event?: string;
  payload?: {
    payment?: {
      entity?: {
        id?: string;
        order_id?: string | null;
        amount?: number;
        currency?: string;
        status?: string;
        error_description?: string | null;
        notes?: Record<string, string>;
      };
    };
    refund?: {
      entity?: {
        id?: string;
        payment_id?: string | null;
        amount?: number;
        currency?: string;
        status?: string;
        acquirer_data?: {
          rrn?: string | null;
          arn?: string | null;
        } | null;
        notes?: Record<string, string>;
      };
    };
  };
}

export async function POST(request: Request) {
  const rawBody = await request.text();
  const signature = request.headers.get("x-razorpay-signature");

  if (!verifyRazorpayWebhookSignature(rawBody, signature)) {
    return NextResponse.json(
      { error: "Invalid Razorpay webhook signature.", code: "INVALID_SIGNATURE" },
      { status: 401 }
    );
  }

  let body: RazorpayWebhookPayload;
  try {
    body = JSON.parse(rawBody) as RazorpayWebhookPayload;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON webhook payload.", code: "INVALID_JSON" },
      { status: 400 }
    );
  }

  const event = body.event?.trim() ?? "";

  if (event === "payment.captured") {
    const entity = body.payload?.payment?.entity;
    if (!entity?.id || !entity.order_id || typeof entity.amount !== "number") {
      return NextResponse.json(
        { error: "Incomplete payment.captured entity.", code: "INVALID_PAYLOAD" },
        { status: 400 }
      );
    }

    const notes = entity.notes ?? {};
    const currency = String(entity.currency ?? "INR").toUpperCase();
    if (notes.purpose === "wallet_topup" || notes.wallet_topup_id) {
      const res = await settleRazorpayTopupPayment({
        topupOrderId: notes.wallet_topup_id ?? null,
        razorpayOrderId: entity.order_id,
        razorpayPaymentId: entity.id,
        amountPaise: entity.amount,
        currency,
      });
      return NextResponse.json(res.body, { status: res.status });
    }

    const res = await settleRazorpayOrderPayment({
      orderId: notes.order_id ?? null,
      razorpayOrderId: entity.order_id,
      razorpayPaymentId: entity.id,
      amountPaise: entity.amount,
      currency,
    });
    return NextResponse.json(res.body, { status: res.status });
  }

  if (event === "payment.failed") {
    const entity = body.payload?.payment?.entity;
    if (!entity?.order_id) {
      return NextResponse.json(
        { ok: true, ignored: true, event },
        { status: 200 }
      );
    }
    const notes = entity.notes ?? {};
    const res = await markRazorpayPaymentFailed({
      razorpayOrderId: entity.order_id,
      orderId: notes.order_id ?? null,
      topupOrderId: notes.wallet_topup_id ?? null,
      reason: entity.error_description ?? null,
    });
    return NextResponse.json(res.body, { status: res.status });
  }

  if (event === "refund.processed" || event === "refund.failed") {
    const refund = body.payload?.refund?.entity;
    if (!refund?.id) {
      return NextResponse.json(
        { error: "Incomplete refund entity.", code: "INVALID_PAYLOAD" },
        { status: 400 }
      );
    }
    const rrn =
      refund.acquirer_data?.rrn?.trim() ||
      refund.acquirer_data?.arn?.trim() ||
      null;
    const res = await processRazorpayRefundEvent({
      event,
      refundId: refund.id,
      paymentId: refund.payment_id ?? null,
      rrn,
      notes: refund.notes ?? null,
      failureReason:
        event === "refund.failed"
          ? body.payload?.payment?.entity?.error_description ??
            "Bank/acquirer rejected refund"
          : null,
    });
    return NextResponse.json(res.body, { status: res.status });
  }

  return NextResponse.json({ ok: true, ignored: true, event }, { status: 200 });
}
