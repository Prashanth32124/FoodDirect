import { NextResponse } from "next/server";
import { rupeesToPaise } from "@/lib/money";
import { getAppBaseUrl } from "@/lib/payments/provider";
import {
  verifyPayuResponseHash,
  verifyPayuTransaction,
} from "@/lib/payments/payu";
import {
  markPayuOrderFailed,
  settlePayuOrderPayment,
  settlePayuTopupPayment,
} from "@/lib/payments/payu-settlement";

function getField(form: FormData, key: string): string {
  const val = form.get(key);
  return typeof val === "string" ? val.trim() : "";
}

function buildRedirect(requestUrl: string, path: string): NextResponse {
  const reqOrigin = new URL(requestUrl).origin;
  const baseUrl = getAppBaseUrl(reqOrigin);
  return NextResponse.redirect(`${baseUrl}${path}`, { status: 303 });
}

export async function POST(request: Request) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return buildRedirect(request.url, "/app?payment_error=invalid_callback");
  }

  const key = getField(form, "key");
  const txnid = getField(form, "txnid");
  const amount = getField(form, "amount");
  const productinfo = getField(form, "productinfo");
  const firstname = getField(form, "firstname");
  const email = getField(form, "email");
  const status = getField(form, "status");
  const mihpayid = getField(form, "mihpayid");
  const udf1 = getField(form, "udf1");
  const udf2 = getField(form, "udf2");
  const udf3 = getField(form, "udf3");
  const udf4 = getField(form, "udf4");
  const udf5 = getField(form, "udf5");
  const additionalCharges = getField(form, "additionalCharges");
  const hash = getField(form, "hash");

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

  if (!validHash || !txnid) {
    return buildRedirect(request.url, "/app?payment_error=invalid_signature");
  }

  const isTopup = udf2 === "wallet_topup" || udf1.startsWith("topup_");
  const targetId = udf1 || null;
  const returnPath = isTopup
    ? targetId
      ? `/app?wallet_topup_id=${encodeURIComponent(targetId)}`
      : "/app?tab=wallet"
    : targetId
      ? `/app?payment_order_id=${encodeURIComponent(targetId)}`
      : "/app";

  let verified;
  try {
    verified = await verifyPayuTransaction(txnid);
  } catch {
    // Do not trust callback alone; /app retries server-side verify-payment on load.
    return buildRedirect(request.url, returnPath);
  }

  let amountPaise: number | null = verified.order_amount_paise;
  if (amountPaise === null && amount) {
    try {
      amountPaise = rupeesToPaise(amount);
    } catch {
      amountPaise = null;
    }
  }

  if (verified.order_status === "PAID" && amountPaise !== null) {
    if (isTopup) {
      await settlePayuTopupPayment({
        topupOrderId: targetId,
        txnid,
        mihpayid: verified.cf_order_id ?? mihpayid,
        amountPaise,
        currency: verified.order_currency,
      });
    } else {
      await settlePayuOrderPayment({
        orderId: targetId,
        txnid,
        mihpayid: verified.cf_order_id ?? mihpayid,
        amountPaise,
        currency: verified.order_currency,
      });
    }
    return buildRedirect(request.url, returnPath);
  }

  const outcomeParam = new URL(request.url).searchParams
    .get("outcome")
    ?.toLowerCase();
  if (
    verified.order_status === "EXPIRED" ||
    (outcomeParam === "failure" && status.toLowerCase() === "failure")
  ) {
    await markPayuOrderFailed({
      txnid,
      orderId: isTopup ? null : targetId,
      topupOrderId: isTopup ? targetId : null,
      reason: getField(form, "error_Message") || verified.raw_status,
    });
  }

  return buildRedirect(request.url, returnPath);
}
