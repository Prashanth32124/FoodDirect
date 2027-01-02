import { NextResponse } from "next/server";
import { rupeesToPaise } from "@/lib/money";
import {
  normalizePayuSettlementWebhookRecords,
  verifyPayuResponseHash,
  verifyPayuSettlementWebhookSignature,
  verifyPayuTransaction,
} from "@/lib/payments/payu";
import { syncWithdrawalWithPayuStatus } from "@/lib/payments/payu-refund-sync";
import { runPayuSettlementSync } from "@/lib/payments/payu-settlement-sync";
import {
  markPayuOrderFailed,
  settlePayuOrderPayment,
  settlePayuTopupPayment,
} from "@/lib/payments/payu-settlement";

async function parsePayuWebhookBody(request: Request): Promise<{
  rawBody: string;
  rawPayload: unknown;
  fields: Record<string, string>;
} | null> {
  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
  const rawBody = await request.text();
  if (!rawBody.trim()) return null;

  if (contentType.includes("application/json")) {
    try {
      const parsed = JSON.parse(rawBody) as unknown;
      const out: Record<string, string> = {};
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (v !== null && v !== undefined) out[k] = String(v);
        }
      }
      return { rawBody, rawPayload: parsed, fields: out };
    } catch {
      return null;
    }
  }

  try {
    const params = new URLSearchParams(rawBody);
    const out: Record<string, string> = {};
    for (const [k, v] of params.entries()) {
      out[k] = v;
    }
    return { rawBody, rawPayload: out, fields: out };
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  const parsedBody = await parsePayuWebhookBody(request);
  if (!parsedBody) {
    return NextResponse.json(
      { error: "Invalid PayU webhook payload.", code: "INVALID_PAYLOAD" },
      { status: 400 }
    );
  }

  const { rawBody, rawPayload, fields } = parsedBody;

  // Handle PayU Settlement webhook events (strict signature check required)
  const actionField = (fields.action ?? "").trim().toLowerCase();
  const eventField = (fields.event ?? "").trim().toLowerCase();
  const isSettlementWebhook =
    eventField.includes("settlement") ||
    actionField === "settlement" ||
    Boolean(fields.settlement_id || fields.settlementId || fields.utr_number || fields.UTR_no);

  if (isSettlementWebhook && !fields.productinfo) {
    const validSettlementSig = verifyPayuSettlementWebhookSignature({
      rawBody,
      headers: request.headers,
      parsedFields:
        rawPayload && typeof rawPayload === "object" && !Array.isArray(rawPayload)
          ? (rawPayload as Record<string, unknown>)
          : fields,
    });
    if (!validSettlementSig) {
      return NextResponse.json(
        {
          error: "Invalid PayU settlement webhook signature.",
          code: "INVALID_SIGNATURE",
        },
        { status: 401 }
      );
    }

    const records = normalizePayuSettlementWebhookRecords(rawPayload);
    if (records.length === 0) {
      return NextResponse.json(
        {
          ok: true,
          kind: "settlement_webhook",
          ignored: true,
        },
        { status: 200 }
      );
    }

    const syncRes = await runPayuSettlementSync({
      triggerSource: "WEBHOOK",
      preFetchedRecords: records,
    });

    return NextResponse.json(
      {
        ok: syncRes.ok,
        kind: "settlement_webhook",
        status: syncRes.status,
        fetched_count: syncRes.fetched_count,
        matched_orders_count: syncRes.matched_orders_count,
        gateway_utrs_recorded: syncRes.gateway_utrs_recorded,
        merchant_utrs_recorded: syncRes.merchant_utrs_recorded,
        message: syncRes.message,
      },
      { status: syncRes.ok ? 200 : 500 }
    );
  }

  // Handle PayU Refund status webhook events strictly server-to-server via check_action_status
  const refundRequestId = (
    fields.request_id ??
    fields.refund_id ??
    ""
  ).trim();
  const isRefundWebhook =
    actionField === "refund" ||
    eventField.includes("refund") ||
    (Boolean(refundRequestId) && !fields.productinfo);

  if (isRefundWebhook && refundRequestId) {
    const syncRes = await syncWithdrawalWithPayuStatus({
      payuRequestId: refundRequestId,
    });
    if (syncRes.not_found) {
      return NextResponse.json(
        { ok: true, kind: "refund_webhook", ignored: true, request_id: refundRequestId },
        { status: 200 }
      );
    }
    if (!syncRes.ok) {
      return NextResponse.json(
        {
          error: syncRes.error ?? "Failed to reconcile PayU refund webhook.",
          code: syncRes.code ?? "PAYU_REFUND_SYNC_FAILED",
        },
        { status: syncRes.status }
      );
    }
    return NextResponse.json(
      {
        ok: true,
        kind: "refund_webhook",
        request_id: refundRequestId,
        withdrawal_status: syncRes.withdrawal?.status ?? null,
        payu_raw_status: syncRes.payu_status?.raw_status ?? null,
        payu_refund_status: syncRes.payu_status?.refund_status ?? null,
        best_ref: syncRes.payu_status?.best_ref ?? null,
        idempotent: Boolean(syncRes.idempotent),
      },
      { status: 200 }
    );
  }

  const key = (fields.key ?? "").trim();
  const txnid = (fields.txnid ?? "").trim();
  const amount = (fields.amount ?? "").trim();
  const productinfo = (fields.productinfo ?? "").trim();
  const firstname = (fields.firstname ?? "").trim();
  const email = (fields.email ?? "").trim();
  const status = (fields.status ?? "").trim();
  const mihpayid = (fields.mihpayid ?? "").trim();
  const udf1 = (fields.udf1 ?? "").trim();
  const udf2 = (fields.udf2 ?? "").trim();
  const udf3 = (fields.udf3 ?? "").trim();
  const udf4 = (fields.udf4 ?? "").trim();
  const udf5 = (fields.udf5 ?? "").trim();
  const additionalCharges = (fields.additionalCharges ?? "").trim();
  const hash = (fields.hash ?? "").trim();

  const validHash = verifyPayuResponseHash(
    {
      key,
      txnid,
      amount,
      productinfo,
      firstname,
      email,
      status,
      udf1,
      udf2,
      udf3,
      udf4,
      udf5,
      additionalCharges: additionalCharges || undefined,
    },
    hash
  );

  if (!validHash) {
    return NextResponse.json(
      { error: "Invalid PayU webhook signature.", code: "INVALID_SIGNATURE" },
      { status: 401 }
    );
  }

  if (!txnid) {
    return NextResponse.json(
      { error: "Missing PayU txnid.", code: "INVALID_PAYLOAD" },
      { status: 400 }
    );
  }

  let verified;
  try {
    verified = await verifyPayuTransaction(txnid);
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "PayU server-to-server verification failed.",
        code: "PAYU_VERIFY_FAILED",
      },
      { status: 502 }
    );
  }

  const isTopup = udf2 === "wallet_topup" || udf1.startsWith("topup_");
  const targetId = udf1 || null;

  if (verified.order_status === "PAID") {
    let amountPaise = verified.order_amount_paise;
    if (amountPaise === null && amount) {
      try {
        amountPaise = rupeesToPaise(amount);
      } catch {
        amountPaise = null;
      }
    }
    if (amountPaise === null) {
      return NextResponse.json(
        { error: "Missing or invalid PayU amount.", code: "INVALID_AMOUNT" },
        { status: 400 }
      );
    }

    const res = isTopup
      ? await settlePayuTopupPayment({
          topupOrderId: targetId,
          txnid,
          mihpayid: verified.cf_order_id ?? mihpayid,
          amountPaise,
          currency: verified.order_currency,
        })
      : await settlePayuOrderPayment({
          orderId: targetId,
          txnid,
          mihpayid: verified.cf_order_id ?? mihpayid,
          amountPaise,
          currency: verified.order_currency,
        });

    return NextResponse.json(res.body, { status: res.status });
  }

  if (verified.order_status === "EXPIRED") {
    const res = await markPayuOrderFailed({
      txnid,
      orderId: isTopup ? null : targetId,
      topupOrderId: isTopup ? targetId : null,
      reason: fields.error_Message || verified.raw_status,
    });
    return NextResponse.json(res.body, { status: res.status });
  }

  return NextResponse.json(
    {
      ok: true,
      pending: true,
      txnid,
      status: verified.raw_status,
    },
    { status: 200 }
  );
}
