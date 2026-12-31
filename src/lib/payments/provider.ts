import "server-only";

import crypto from "node:crypto";
import { assertPositiveInt, paiseToRupees, rupeesToPaise } from "@/lib/money";
import {
  buildPayuCheckoutParams,
  buildPayuTxnId,
  getPayuCredentials,
  PaymentGatewayConfigError,
  type PayuCheckoutFormParams,
  verifyPayuTransaction,
} from "@/lib/payments/payu";

export { PaymentGatewayConfigError };

export type PaymentMode = "mock" | "sandbox" | "live";
export type PaymentProvider = "payu" | "razorpay" | "instamojo" | "cashfree";

export interface CheckoutSessionParams {
  orderId: string;
  orderCode: string;
  amountPaise: number;
  customerId: string;
  customerPhone: string;
  customerName?: string | null;
  customerEmail?: string | null;
  returnUrl?: string;
  notifyUrl?: string;
  purpose?: "order_checkout" | "wallet_topup";
  walletTopupId?: string;
}

export interface CheckoutSessionResult {
  mode: PaymentMode;
  provider?: PaymentProvider;
  payment_session_id: string;
  payment_url: string | null;
  cf_order_id?: string | null;
  payu_bolt?: PayuCheckoutFormParams;
  razorpay_order_id?: string | null;
  razorpay_key_id?: string | null;
  amount_paise?: number;
  currency?: "INR";
}

export interface WalletTopupSessionParams {
  topupOrderId: string;
  amountPaise: number;
  customerId: string;
  customerPhone: string;
  customerName?: string | null;
  customerEmail?: string | null;
  returnUrl?: string;
  notifyUrl?: string;
}

export interface CashfreeOrderStatusResult {
  order_id: string;
  order_status: string;
  order_amount_paise: number | null;
  order_currency: string | null;
  cf_order_id: string | null;
}

export const WEBHOOK_MAX_AGE_MS = 5 * 60 * 1000;
export const WEBHOOK_MAX_FUTURE_MS = 2 * 60 * 1000;

export function getPaymentMode(): PaymentMode {
  const raw = (process.env.PAYMENT_MODE ?? "mock").trim().toLowerCase();
  if (raw === "sandbox" || raw === "live") {
    return raw;
  }
  return "mock";
}

export function getPaymentProvider(): PaymentProvider {
  const gateway = process.env.PAYMENT_GATEWAY?.trim().toLowerCase();
  if (
    gateway === "payu" ||
    gateway === "razorpay" ||
    gateway === "instamojo" ||
    gateway === "cashfree"
  ) {
    return gateway;
  }
  const raw = process.env.PAYMENT_PROVIDER?.trim().toLowerCase();
  if (raw === "payu" || raw === "instamojo" || raw === "cashfree") {
    return raw;
  }
  return "payu";
}

export const WALLET_TOPUP_DISABLED_ERROR =
  "Wallet top-ups are currently disabled; please pay per order at checkout.";

export function isWalletTopupEnabled(): boolean {
  return process.env.ENABLE_WALLET_TOPUP?.trim().toLowerCase() === "true";
}

export function isMockPaymentCompleteAllowed(): boolean {
  return getPaymentMode() === "mock";
}

export function getAppBaseUrl(requestOrigin?: string): string {
  const envUrl = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (envUrl && /^https?:\/\//i.test(envUrl)) {
    return envUrl.replace(/\/+$/, "");
  }
  if (requestOrigin && /^https?:\/\//i.test(requestOrigin)) {
    return requestOrigin.replace(/\/+$/, "");
  }
  return "https://food-direct-rosy.vercel.app";
}

export function formatCashfreePhone(rawPhone: string): string {
  const digits = rawPhone.replace(/\D/g, "");
  if (digits.length >= 10) {
    return digits.slice(-10);
  }
  return digits || "9999999999";
}

function getCashfreeBaseUrl(mode: Exclude<PaymentMode, "mock">): string {
  return mode === "live"
    ? "https://api.cashfree.com/pg"
    : "https://sandbox.cashfree.com/pg";
}

function getCashfreeCredentials(mode: Exclude<PaymentMode, "mock">): {
  appId: string;
  secretKey: string;
} {
  const appId = process.env.CASHFREE_APP_ID?.trim();
  const secretKey = process.env.CASHFREE_SECRET_KEY?.trim();
  if (!appId || !secretKey) {
    throw new Error(
      `Missing CASHFREE_APP_ID or CASHFREE_SECRET_KEY for PAYMENT_MODE=${mode}.`
    );
  }
  return { appId, secretKey };
}

function getInstamojoBaseUrl(mode: Exclude<PaymentMode, "mock">): string {
  return mode === "live"
    ? "https://www.instamojo.com/api/1.1"
    : "https://test.instamojo.com/api/1.1";
}

function getInstamojoCredentials(mode: Exclude<PaymentMode, "mock">): {
  apiKey: string;
  authToken: string;
} {
  const apiKey = process.env.INSTAMOJO_API_KEY?.trim();
  const authToken = process.env.INSTAMOJO_AUTH_TOKEN?.trim();
  if (!apiKey || !authToken) {
    throw new Error(
      `Missing INSTAMOJO_API_KEY or INSTAMOJO_AUTH_TOKEN for PAYMENT_MODE=${mode}.`
    );
  }
  return { apiKey, authToken };
}

function getInstamojoSalt(): string {
  const salt = process.env.INSTAMOJO_SALT?.trim();
  if (!salt) {
    throw new Error("Missing INSTAMOJO_SALT environment variable.");
  }
  return salt;
}

async function createInstamojoPaymentRequest(
  params: CheckoutSessionParams,
  mode: Exclude<PaymentMode, "mock">
): Promise<CheckoutSessionResult> {
  const { apiKey, authToken } = getInstamojoCredentials(mode);
  const endpoint = `${getInstamojoBaseUrl(mode)}/payment-requests/`;
  const amountRupeesStr = paiseToRupees(params.amountPaise);
  const purpose = `FD ${params.orderCode}`.trim().slice(0, 30);

  const form = new URLSearchParams();
  form.set("purpose", purpose);
  form.set("amount", amountRupeesStr);
  form.set("phone", formatCashfreePhone(params.customerPhone));
  if (params.customerName?.trim()) {
    form.set("buyer_name", params.customerName.trim().slice(0, 100));
  }
  if (params.returnUrl) {
    form.set("redirect_url", params.returnUrl);
  }
  if (params.notifyUrl) {
    form.set("webhook", params.notifyUrl);
  }
  form.set("send_email", "False");
  form.set("send_sms", "False");
  form.set("allow_repeated_payments", "False");

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Api-Key": apiKey,
      "X-Auth-Token": authToken,
    },
    body: form.toString(),
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    throw new Error(
      `Instamojo payment request failed (${response.status}): ${errorText.slice(0, 300)}`
    );
  }

  const data = (await response.json()) as {
    success?: boolean;
    message?: unknown;
    payment_request?: {
      id?: string;
      longurl?: string;
      status?: string;
    };
  };

  const pr = data.payment_request;
  if (!data.success || !pr?.id || !pr.longurl) {
    throw new Error(
      `Instamojo response invalid: ${JSON.stringify(data.message ?? data).slice(0, 240)}`
    );
  }

  return {
    mode,
    provider: "instamojo",
    payment_session_id: pr.id,
    payment_url: pr.longurl,
    cf_order_id: pr.id,
  };
}

const RAZORPAY_API_BASE_URL = "https://api.razorpay.com/v1";

function getRazorpayCredentials(): { keyId: string; keySecret: string } {
  const keyId = process.env.RAZORPAY_KEY_ID?.trim();
  const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
  if (!keyId || !keySecret) {
    throw new Error(
      "Missing RAZORPAY_KEY_ID or RAZORPAY_KEY_SECRET environment variable."
    );
  }
  return { keyId, keySecret };
}

function getRazorpayBasicAuthHeader(keyId: string, keySecret: string): string {
  return `Basic ${Buffer.from(`${keyId}:${keySecret}`, "utf8").toString("base64")}`;
}

export interface CreateRazorpayOrderResult {
  razorpay_order_id: string;
  amount: number;
  currency: "INR";
  key_id: string;
}

/**
 * Creates a Razorpay order via direct HTTPS (`POST /v1/orders`).
 * Always sends exact integer paise in `amount` (zero floats).
 */
export async function createRazorpayOrder(params: {
  amountPaise: number;
  receipt: string;
  notes: Record<string, string>;
}): Promise<CreateRazorpayOrderResult> {
  assertPositiveInt(params.amountPaise, "amountPaise");
  const { keyId, keySecret } = getRazorpayCredentials();

  const response = await fetch(`${RAZORPAY_API_BASE_URL}/orders`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: getRazorpayBasicAuthHeader(keyId, keySecret),
    },
    body: JSON.stringify({
      amount: params.amountPaise,
      currency: "INR",
      receipt: params.receipt.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40),
      notes: params.notes,
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    throw new Error(
      `Razorpay order creation failed (${response.status}): ${errorText.slice(0, 300)}`
    );
  }

  const data = (await response.json()) as {
    id?: string;
    amount?: number;
    currency?: string;
  };

  if (!data.id) {
    throw new Error("Razorpay order response missing id.");
  }

  return {
    razorpay_order_id: data.id,
    amount:
      typeof data.amount === "number" && Number.isInteger(data.amount)
        ? data.amount
        : params.amountPaise,
    currency: "INR",
    key_id: keyId,
  };
}

export function signRazorpayCheckoutPayload(
  razorpayOrderId: string,
  razorpayPaymentId: string
): string {
  const { keySecret } = getRazorpayCredentials();
  return crypto
    .createHmac("sha256", keySecret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`, "utf8")
    .digest("hex")
    .toLowerCase();
}

export function verifyRazorpayCheckoutSignature(params: {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}): boolean {
  if (!process.env.RAZORPAY_KEY_SECRET?.trim()) {
    return false;
  }
  const orderId = params.razorpay_order_id.trim();
  const paymentId = params.razorpay_payment_id.trim();
  const providedSig = params.razorpay_signature.trim().toLowerCase();
  if (!orderId || !paymentId || !/^[a-f0-9]+$/.test(providedSig)) {
    return false;
  }

  let expectedSig: string;
  try {
    expectedSig = signRazorpayCheckoutPayload(orderId, paymentId);
  } catch {
    return false;
  }

  const expectedBuf = Buffer.from(expectedSig, "utf8");
  const providedBuf = Buffer.from(providedSig, "utf8");
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export function signRazorpayWebhookPayload(rawBody: string): string {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim();
  if (!secret) {
    throw new Error("Missing RAZORPAY_WEBHOOK_SECRET environment variable.");
  }
  return crypto
    .createHmac("sha256", secret)
    .update(rawBody, "utf8")
    .digest("hex")
    .toLowerCase();
}

export function verifyRazorpayWebhookSignature(
  rawBody: string,
  signature: string | null
): boolean {
  if (!process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || !signature) {
    return false;
  }
  const providedSig = signature.trim().toLowerCase();
  if (!/^[a-f0-9]+$/.test(providedSig)) {
    return false;
  }
  let expectedSig: string;
  try {
    expectedSig = signRazorpayWebhookPayload(rawBody);
  } catch {
    return false;
  }
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  const providedBuf = Buffer.from(providedSig, "utf8");
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export interface RazorpayPaymentEntity {
  id: string;
  order_id: string | null;
  amount: number;
  currency: string;
  status: string;
  captured?: boolean;
  notes?: Record<string, string>;
}

export async function fetchRazorpayPayment(
  razorpayPaymentId: string
): Promise<RazorpayPaymentEntity> {
  const { keyId, keySecret } = getRazorpayCredentials();
  const response = await fetch(
    `${RAZORPAY_API_BASE_URL}/payments/${encodeURIComponent(razorpayPaymentId)}`,
    {
      method: "GET",
      headers: {
        Authorization: getRazorpayBasicAuthHeader(keyId, keySecret),
      },
      signal: AbortSignal.timeout(10_000),
    }
  );

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    throw new Error(
      `Razorpay payment lookup failed (${response.status}): ${errorText.slice(0, 300)}`
    );
  }

  return (await response.json()) as RazorpayPaymentEntity;
}

export async function fetchRazorpayOrderStatus(
  razorpayOrderId: string
): Promise<CashfreeOrderStatusResult> {
  const { keyId, keySecret } = getRazorpayCredentials();
  const authHeader = getRazorpayBasicAuthHeader(keyId, keySecret);

  const [orderRes, paymentsRes] = await Promise.all([
    fetch(
      `${RAZORPAY_API_BASE_URL}/orders/${encodeURIComponent(razorpayOrderId)}`,
      {
        method: "GET",
        headers: { Authorization: authHeader },
        signal: AbortSignal.timeout(10_000),
      }
    ),
    fetch(
      `${RAZORPAY_API_BASE_URL}/orders/${encodeURIComponent(razorpayOrderId)}/payments`,
      {
        method: "GET",
        headers: { Authorization: authHeader },
        signal: AbortSignal.timeout(10_000),
      }
    ),
  ]);

  if (!orderRes.ok) {
    const errorText = await orderRes.text().catch(() => "");
    throw new Error(
      `Razorpay order lookup failed (${orderRes.status}): ${errorText.slice(0, 300)}`
    );
  }

  const orderData = (await orderRes.json()) as {
    id?: string;
    amount?: number;
    amount_paid?: number;
    currency?: string;
    status?: string;
  };

  let items: RazorpayPaymentEntity[] = [];
  if (paymentsRes.ok) {
    const payJson = (await paymentsRes.json()) as {
      items?: RazorpayPaymentEntity[];
    };
    if (Array.isArray(payJson.items)) {
      items = payJson.items;
    }
  }

  const paidPayment = items.find(
    (p) => p.status === "captured" || p.status === "authorized"
  );
  const allFailed =
    items.length > 0 && items.every((p) => p.status === "failed");

  let orderStatus = "ACTIVE";
  if (orderData.status === "paid" || paidPayment) {
    orderStatus = "PAID";
  } else if (allFailed && orderData.status === "attempted") {
    orderStatus = "ACTIVE";
  }

  return {
    order_id: orderData.id ?? razorpayOrderId,
    order_status: orderStatus,
    order_amount_paise:
      typeof paidPayment?.amount === "number"
        ? paidPayment.amount
        : typeof orderData.amount === "number"
          ? orderData.amount
          : null,
    order_currency: String(
      paidPayment?.currency ?? orderData.currency ?? "INR"
    )
      .trim()
      .toUpperCase(),
    cf_order_id: paidPayment?.id ?? null,
  };
}

/**
 * Creates a checkout session via the active provider (Razorpay, Instamojo, or Cashfree),
 * or returns a deterministic mock session in mock mode.
 * Converts integer paise to an exact 2-decimal rupee string via paiseToRupees (zero floats).
 */
export async function createEscrowCheckoutSession(
  params: CheckoutSessionParams
): Promise<CheckoutSessionResult> {
  assertPositiveInt(params.amountPaise, "amountPaise");

  const mode = getPaymentMode();
  const provider = getPaymentProvider();
  if (mode === "mock") {
    return {
      mode: "mock",
      provider,
      payment_session_id: `mock_sess_${params.orderId}`,
      payment_url: null,
      cf_order_id: null,
    };
  }

  if (provider === "payu") {
    // Fail fast with PaymentGatewayConfigError if PayU credentials are missing;
    // never fall back to Razorpay or another provider.
    getPayuCredentials();

    const txnid = buildPayuTxnId(params.orderCode, params.orderId);
    const baseOrigin = params.returnUrl
      ? new URL(params.returnUrl).origin
      : getAppBaseUrl();
    const paymentUrl = `${baseOrigin}/pay/payu/${encodeURIComponent(txnid)}`;
    const purpose = params.purpose ?? "order_checkout";
    const payuBolt = buildPayuCheckoutParams({
      txnid,
      amountPaise: params.amountPaise,
      productinfo:
        purpose === "wallet_topup"
          ? `Food Direct Top-Up ${params.orderId.slice(0, 14)}`
          : `Food Direct Order ${params.orderCode}`,
      firstname: params.customerName?.trim() || "Customer",
      email: params.customerEmail ?? null,
      phone: params.customerPhone,
      baseUrl: baseOrigin,
      orderId: purpose === "wallet_topup" ? (params.walletTopupId ?? params.orderId) : params.orderId,
      purpose,
    });

    return {
      mode,
      provider: "payu",
      payment_session_id: txnid,
      payment_url: paymentUrl,
      cf_order_id: txnid,
      payu_bolt: payuBolt,
      amount_paise: params.amountPaise,
      currency: "INR",
    };
  }

  if (provider === "razorpay") {
    if (process.env.PAYMENT_GATEWAY?.trim().toLowerCase() !== "razorpay") {
      throw new PaymentGatewayConfigError(
        "Razorpay checkout is disabled; PayU India is the active payment gateway."
      );
    }
    const purpose = params.purpose ?? "order_checkout";
    const notes: Record<string, string> =
      purpose === "wallet_topup"
        ? {
            wallet_topup_id: params.walletTopupId ?? params.orderId,
            customer_id: params.customerId,
            purpose: "wallet_topup",
          }
        : {
            order_id: params.orderId,
            order_code: params.orderCode,
            customer_id: params.customerId,
            purpose: "order_checkout",
          };

    const rzp = await createRazorpayOrder({
      amountPaise: params.amountPaise,
      receipt: params.orderCode || params.orderId,
      notes,
    });

    const baseOrigin = params.returnUrl
      ? new URL(params.returnUrl).origin
      : getAppBaseUrl();
    const paymentUrl = `${baseOrigin}/pay/razorpay/${encodeURIComponent(
      rzp.razorpay_order_id
    )}`;

    return {
      mode,
      provider: "razorpay",
      payment_session_id: rzp.razorpay_order_id,
      payment_url: paymentUrl,
      cf_order_id: rzp.razorpay_order_id,
      razorpay_order_id: rzp.razorpay_order_id,
      razorpay_key_id: rzp.key_id,
      amount_paise: rzp.amount,
      currency: "INR",
    };
  }

  if (provider === "instamojo") {
    return createInstamojoPaymentRequest(params, mode);
  }

  const { appId, secretKey } = getCashfreeCredentials(mode);
  const endpoint = `${getCashfreeBaseUrl(mode)}/orders`;
  const amountRupeesStr = paiseToRupees(params.amountPaise);

  const orderMeta: Record<string, string> = {};
  if (params.returnUrl) {
    orderMeta.return_url = params.returnUrl;
  }
  if (params.notifyUrl) {
    orderMeta.notify_url = params.notifyUrl;
  }

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-version": "2023-08-01",
      "x-client-id": appId,
      "x-client-secret": secretKey,
    },
    body: JSON.stringify({
      order_id: params.orderId,
      order_amount: amountRupeesStr,
      order_currency: "INR",
      order_note: `Food Direct order ${params.orderCode}`,
      customer_details: {
        customer_id: params.customerId,
        customer_phone: formatCashfreePhone(params.customerPhone),
        ...(params.customerName ? { customer_name: params.customerName } : {}),
      },
      ...(Object.keys(orderMeta).length > 0 ? { order_meta: orderMeta } : {}),
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    throw new Error(
      `Cashfree order creation failed (${response.status}): ${errorText.slice(0, 300)}`
    );
  }

  const data = (await response.json()) as {
    cf_order_id?: string | number;
    payment_session_id?: string;
    payment_link?: string;
    payments?: { url?: string };
  };

  if (!data.payment_session_id) {
    throw new Error("Cashfree response missing payment_session_id.");
  }

  return {
    mode,
    provider: "cashfree",
    payment_session_id: data.payment_session_id,
    payment_url: data.payment_link ?? data.payments?.url ?? null,
    cf_order_id:
      data.cf_order_id !== undefined ? String(data.cf_order_id) : null,
  };
}

/**
 * Creates a real Cashfree PG order for a customer Wallet Top-Up.
 * Strictly requires PAYMENT_MODE=sandbox or live.
 */
export async function createWalletTopupSession(
  params: WalletTopupSessionParams
): Promise<CheckoutSessionResult> {
  assertPositiveInt(params.amountPaise, "amountPaise");

  const mode = getPaymentMode();
  if (mode === "mock") {
    throw new Error("createWalletTopupSession is unavailable when PAYMENT_MODE=mock.");
  }

  return createEscrowCheckoutSession({
    orderId: params.topupOrderId,
    orderCode: `WALLET ${params.topupOrderId.slice(0, 14)}`,
    amountPaise: params.amountPaise,
    customerId: params.customerId,
    customerPhone: params.customerPhone,
    customerName: params.customerName,
    customerEmail: params.customerEmail,
    returnUrl: params.returnUrl,
    notifyUrl: params.notifyUrl,
    purpose: "wallet_topup",
    walletTopupId: params.topupOrderId,
  });
}

/**
 * Queries Cashfree PG Get Order API to verify payment status server-side
 * upon browser/mobile return redirect. Zero client trust.
 */
export async function fetchCashfreeOrderStatus(
  orderId: string
): Promise<CashfreeOrderStatusResult> {
  const mode = getPaymentMode();
  if (mode === "mock") {
    throw new Error("fetchCashfreeOrderStatus is unavailable when PAYMENT_MODE=mock.");
  }

  const { appId, secretKey } = getCashfreeCredentials(mode);
  const endpoint = `${getCashfreeBaseUrl(mode)}/orders/${encodeURIComponent(orderId)}`;

  const response = await fetch(endpoint, {
    method: "GET",
    headers: {
      "x-api-version": "2023-08-01",
      "x-client-id": appId,
      "x-client-secret": secretKey,
    },
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    throw new Error(
      `Cashfree order status lookup failed (${response.status}): ${errorText.slice(0, 300)}`
    );
  }

  const data = (await response.json()) as {
    order_id?: string;
    order_status?: string;
    order_amount?: string | number;
    order_currency?: string;
    cf_order_id?: string | number;
  };

  let orderAmountPaise: number | null = null;
  if (data.order_amount !== undefined && data.order_amount !== null) {
    try {
      orderAmountPaise = rupeesToPaise(String(data.order_amount));
    } catch {
      orderAmountPaise = null;
    }
  }

  return {
    order_id: data.order_id ?? orderId,
    order_status: String(data.order_status ?? "ACTIVE").toUpperCase(),
    order_amount_paise: orderAmountPaise,
    order_currency:
      typeof data.order_currency === "string"
        ? data.order_currency.trim().toUpperCase()
        : null,
    cf_order_id:
      data.cf_order_id !== undefined ? String(data.cf_order_id) : null,
  };
}

/**
 * Resolves the HMAC secret for Cashfree webhook verification.
 * Prefers CASHFREE_WEBHOOK_SECRET; falls back to CASHFREE_SECRET_KEY since
 * Cashfree PG signs webhooks using the Client Secret when no separate secret is set.
 */
function getWebhookSecret(): string {
  const secret =
    process.env.CASHFREE_WEBHOOK_SECRET?.trim() ||
    process.env.CASHFREE_SECRET_KEY?.trim();
  if (!secret) {
    throw new Error(
      "Missing CASHFREE_WEBHOOK_SECRET or CASHFREE_SECRET_KEY environment variable."
    );
  }
  return secret;
}

/**
 * Computes Cashfree HMAC-SHA256 webhook signature:
 * Base64(HMAC-SHA256(timestamp + rawBody, secret))
 */
export function signWebhookPayload(rawBody: string, timestamp: string): string {
  const secret = getWebhookSecret();
  return crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}${rawBody}`, "utf8")
    .digest("base64");
}

/**
 * Verifies a Cashfree HMAC-SHA256 webhook signature using constant-time comparison.
 * Explicitly checks buffer length equality BEFORE crypto.timingSafeEqual so
 * malformed or mismatched-length signatures return false (HTTP 401) instead of throwing.
 */
export function verifyCashfreeWebhookSignature(
  rawBody: string,
  timestamp: string | null,
  signature: string | null,
  nowMs: number = Date.now()
): boolean {
  if (
    !timestamp ||
    !signature ||
    (!process.env.CASHFREE_WEBHOOK_SECRET?.trim() &&
      !process.env.CASHFREE_SECRET_KEY?.trim())
  ) {
    return false;
  }

  // Enforce replay-protection freshness window on x-webhook-timestamp
  const trimmedTs = timestamp.trim();
  if (!/^\d{10,16}$/.test(trimmedTs)) {
    return false;
  }
  const numericTs = Number(trimmedTs);
  if (!Number.isFinite(numericTs) || numericTs <= 0) {
    return false;
  }
  // Support both Unix epoch seconds (10 digits) and milliseconds (13+ digits)
  const tsMs = trimmedTs.length <= 10 ? numericTs * 1000 : numericTs;
  if (
    tsMs < nowMs - WEBHOOK_MAX_AGE_MS ||
    tsMs > nowMs + WEBHOOK_MAX_FUTURE_MS
  ) {
    return false;
  }

  let expected: string;
  try {
    expected = signWebhookPayload(rawBody, timestamp);
  } catch {
    return false;
  }

  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(signature.trim(), "utf8");

  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Queries Instamojo v1.1 Payment Request API to verify payment status server-side
 * upon browser/mobile return redirect. Zero client trust.
 */
export async function fetchInstamojoPaymentRequestStatus(
  paymentRequestId: string
): Promise<CashfreeOrderStatusResult> {
  const mode = getPaymentMode();
  if (mode === "mock") {
    throw new Error(
      "fetchInstamojoPaymentRequestStatus is unavailable when PAYMENT_MODE=mock."
    );
  }

  const { apiKey, authToken } = getInstamojoCredentials(mode);
  const endpoint = `${getInstamojoBaseUrl(mode)}/payment-requests/${encodeURIComponent(
    paymentRequestId
  )}/`;

  const response = await fetch(endpoint, {
    method: "GET",
    headers: {
      "X-Api-Key": apiKey,
      "X-Auth-Token": authToken,
    },
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    throw new Error(
      `Instamojo payment request lookup failed (${response.status}): ${errorText.slice(0, 300)}`
    );
  }

  const data = (await response.json()) as {
    success?: boolean;
    payment_request?: {
      id?: string;
      amount?: string | number;
      status?: string;
      payments?: Array<{
        payment_id?: string;
        status?: string;
        currency?: string;
        amount?: string | number;
      }>;
    };
  };

  const pr = data.payment_request;
  if (!data.success || !pr) {
    throw new Error("Instamojo status response missing payment_request.");
  }

  const payments = Array.isArray(pr.payments) ? pr.payments : [];
  const creditPayment = payments.find(
    (p) => String(p.status ?? "").trim().toLowerCase() === "credit"
  );
  const prStatus = String(pr.status ?? "").trim().toLowerCase();

  let orderStatus = "ACTIVE";
  if (prStatus === "completed" || creditPayment) {
    orderStatus = "PAID";
  } else if (
    prStatus === "expired" ||
    prStatus === "terminated" ||
    prStatus === "failed"
  ) {
    orderStatus = "EXPIRED";
  }

  const rawAmount = creditPayment?.amount ?? pr.amount;
  let orderAmountPaise: number | null = null;
  if (rawAmount !== undefined && rawAmount !== null) {
    try {
      orderAmountPaise = rupeesToPaise(String(rawAmount));
    } catch {
      orderAmountPaise = null;
    }
  }

  const rawCurrency = creditPayment?.currency ?? "INR";

  return {
    order_id: pr.id ?? paymentRequestId,
    order_status: orderStatus,
    order_amount_paise: orderAmountPaise,
    order_currency: String(rawCurrency).trim().toUpperCase(),
    cf_order_id: creditPayment?.payment_id ?? pr.id ?? null,
  };
}

/**
 * Provider-agnostic server-side payment status lookup.
 * Uses Instamojo payment_request.id when PAYMENT_PROVIDER=instamojo,
 * otherwise falls back to Cashfree Get Order API.
 */
export async function fetchPaymentOrderStatus(
  orderId: string,
  gatewayRefId?: string | null
): Promise<CashfreeOrderStatusResult> {
  const provider = getPaymentProvider();
  if (provider === "payu") {
    const refId = gatewayRefId?.trim();
    if (!refId) {
      throw new Error(`Missing PayU txnid for order ${orderId}.`);
    }
    const verified = await verifyPayuTransaction(refId);
    return {
      order_id: verified.order_id,
      order_status: verified.order_status,
      order_amount_paise: verified.order_amount_paise,
      order_currency: verified.order_currency,
      cf_order_id: verified.cf_order_id,
    };
  }
  if (provider === "razorpay") {
    const refId = gatewayRefId?.trim();
    if (!refId) {
      throw new Error(`Missing Razorpay order_id for order ${orderId}.`);
    }
    return fetchRazorpayOrderStatus(refId);
  }
  if (provider === "instamojo") {
    const refId = gatewayRefId?.trim();
    if (!refId) {
      throw new Error(
        `Missing Instamojo payment_request_id for order ${orderId}.`
      );
    }
    return fetchInstamojoPaymentRequestStatus(refId);
  }
  return fetchCashfreeOrderStatus(orderId);
}

function buildInstamojoMacMessage(fields: Record<string, string>): string {
  const keys = Object.keys(fields)
    .filter((k) => k.toLowerCase() !== "mac")
    .sort((a, b) => {
      const ak = a.toLowerCase();
      const bk = b.toLowerCase();
      if (ak < bk) return -1;
      if (ak > bk) return 1;
      return 0;
    });

  return keys.map((k) => fields[k] ?? "").join("|");
}

/**
 * Computes Instamojo v1.1 webhook HMAC-SHA1 MAC (lowercase hex digest)
 * over values sorted case-insensitively alphabetically by key (excluding `mac`),
 * joined with "|".
 */
export function signInstamojoWebhook(fields: Record<string, string>): string {
  const salt = getInstamojoSalt();
  const message = buildInstamojoMacMessage(fields);
  return crypto
    .createHmac("sha1", salt)
    .update(message, "utf8")
    .digest("hex")
    .toLowerCase();
}

/**
 * Verifies an Instamojo v1.1 webhook form payload MAC using constant-time comparison.
 * Checks buffer length equality BEFORE crypto.timingSafeEqual so malformed MACs
 * return false (HTTP 401) instead of throwing.
 */
export function verifyInstamojoWebhookMac(rawFormBody: string): boolean {
  if (!process.env.INSTAMOJO_SALT?.trim()) {
    return false;
  }

  let params: URLSearchParams;
  try {
    params = new URLSearchParams(rawFormBody);
  } catch {
    return false;
  }

  const providedMac = params.get("mac")?.trim().toLowerCase();
  if (!providedMac || !/^[a-f0-9]+$/.test(providedMac)) {
    return false;
  }

  const fields: Record<string, string> = {};
  for (const [key, value] of params.entries()) {
    if (key.toLowerCase() === "mac") continue;
    fields[key] = value;
  }

  let expectedMac: string;
  try {
    expectedMac = signInstamojoWebhook(fields);
  } catch {
    return false;
  }

  const expectedBuf = Buffer.from(expectedMac, "utf8");
  const providedBuf = Buffer.from(providedMac, "utf8");

  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export interface GatewayRefundParams {
  orderId: string;
  pgPaymentSessionId: string | null;
  pgPaymentId?: string | null;
  refundTicketId?: string | null;
  amountPaise: number;
  idempotencyKey: string;
  reason: string;
}

export type GatewayRefundResult =
  | {
      ok: true;
      provider: PaymentProvider;
      gateway_refund_id: string;
      rrn_number: string | null;
      gateway_status?: string | null;
    }
  | {
      ok: false;
      manual_required: true;
      reason: string;
    };

/**
 * Initiates a real programmatic refund against the active payment gateway
 * (Razorpay, Instamojo v1.1, or Cashfree PG) using integer paise.
 * Never fabricates fake RRNs — returns `rrn_number: null` when Razorpay awaits
 * async `refund.processed` acquirer RRN, or `manual_required: true` when unavailable.
 */
export async function initiateGatewayRefund(
  params: GatewayRefundParams
): Promise<GatewayRefundResult> {
  assertPositiveInt(params.amountPaise, "amountPaise");

  const mode = getPaymentMode();
  const provider = getPaymentProvider();

  if (mode === "mock") {
    return {
      ok: false,
      manual_required: true,
      reason:
        "Programmatic refund unavailable in PAYMENT_MODE=mock; manual RRN entry required.",
    };
  }

  if (provider === "payu") {
    return {
      ok: false,
      manual_required: true,
      reason:
        "PayU refunds require manual settlement via the PayU Dashboard; enter the real RRN/refund reference manually.",
    };
  }

  if (provider === "razorpay") {
    try {
      let paymentId = params.pgPaymentId?.trim() || "";
      if (!paymentId && params.pgPaymentSessionId?.trim()) {
        const orderStatus = await fetchRazorpayOrderStatus(
          params.pgPaymentSessionId.trim()
        );
        if (orderStatus.cf_order_id) {
          paymentId = orderStatus.cf_order_id;
        }
      }
      if (!paymentId || !paymentId.startsWith("pay_")) {
        return {
          ok: false,
          manual_required: true,
          reason:
            "Missing Razorpay payment_id (pay_xxx); manual RRN entry required.",
        };
      }

      const { keyId, keySecret } = getRazorpayCredentials();
      const response = await fetch(
        `${RAZORPAY_API_BASE_URL}/payments/${encodeURIComponent(paymentId)}/refund`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: getRazorpayBasicAuthHeader(keyId, keySecret),
          },
          body: JSON.stringify({
            amount: params.amountPaise,
            speed: "normal",
            receipt: params.idempotencyKey
              .replace(/[^A-Za-z0-9_-]/g, "")
              .slice(0, 40),
            notes: {
              ...(params.refundTicketId
                ? { refund_ticket_id: params.refundTicketId }
                : {}),
              order_id: params.orderId,
              reason: params.reason.slice(0, 200),
            },
          }),
          signal: AbortSignal.timeout(10_000),
        }
      );

      if (!response.ok) {
        const errText = await response.text().catch(() => "");
        return {
          ok: false,
          manual_required: true,
          reason: `Razorpay refund API failed (${response.status}): ${errText.slice(0, 200)}`,
        };
      }

      const data = (await response.json()) as {
        id?: string;
        status?: string;
        acquirer_data?: { rrn?: string | null; arn?: string | null } | null;
      };
      const refundId = data.id?.trim();
      if (!refundId) {
        return {
          ok: false,
          manual_required: true,
          reason:
            "Razorpay refund API returned no refund id; manual RRN entry required.",
        };
      }

      const realRrn =
        data.acquirer_data?.rrn?.trim() ||
        data.acquirer_data?.arn?.trim() ||
        null;

      return {
        ok: true,
        provider: "razorpay",
        gateway_refund_id: refundId,
        rrn_number: realRrn,
        gateway_status: data.status ?? "pending",
      };
    } catch (err) {
      return {
        ok: false,
        manual_required: true,
        reason:
          err instanceof Error
            ? `Razorpay refund error: ${err.message}`
            : "Razorpay refund error.",
      };
    }
  }

  const amountRupeesStr = paiseToRupees(params.amountPaise);

  if (provider === "instamojo") {
    if (!params.pgPaymentSessionId?.trim()) {
      return {
        ok: false,
        manual_required: true,
        reason:
          "Missing Instamojo payment request reference; manual RRN entry required.",
      };
    }

    try {
      const status = await fetchInstamojoPaymentRequestStatus(
        params.pgPaymentSessionId.trim()
      );
      const paymentId = status.cf_order_id;
      if (
        status.order_status !== "PAID" ||
        !paymentId ||
        paymentId === params.pgPaymentSessionId.trim()
      ) {
        return {
          ok: false,
          manual_required: true,
          reason:
            "Instamojo payment_id not found on completed payment request; manual RRN entry required.",
        };
      }

      const { apiKey, authToken } = getInstamojoCredentials(mode);
      const form = new URLSearchParams();
      form.set("transaction_id", params.idempotencyKey.slice(0, 40));
      form.set("payment_id", paymentId);
      form.set("type", "QFL");
      form.set("body", params.reason.slice(0, 200));
      form.set("refund_amount", amountRupeesStr);

      const response = await fetch(`${getInstamojoBaseUrl(mode)}/refunds/`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "X-Api-Key": apiKey,
          "X-Auth-Token": authToken,
        },
        body: form.toString(),
        signal: AbortSignal.timeout(10_000),
      });

      if (!response.ok) {
        const errText = await response.text().catch(() => "");
        return {
          ok: false,
          manual_required: true,
          reason: `Instamojo refund API failed (${response.status}): ${errText.slice(0, 200)}`,
        };
      }

      const data = (await response.json()) as {
        success?: boolean;
        refund?: { id?: string };
      };
      const refundId = data.refund?.id?.trim();
      if (!data.success || !refundId) {
        return {
          ok: false,
          manual_required: true,
          reason:
            "Instamojo refund API returned no refund ID; manual RRN entry required.",
        };
      }

      return {
        ok: true,
        provider: "instamojo",
        gateway_refund_id: refundId,
        rrn_number: refundId,
      };
    } catch (err) {
      return {
        ok: false,
        manual_required: true,
        reason:
          err instanceof Error
            ? `Instamojo refund error: ${err.message}`
            : "Instamojo refund error.",
      };
    }
  }

  // Cashfree PG refund API
  try {
    const { appId, secretKey } = getCashfreeCredentials(mode);
    const refundId = params.idempotencyKey
      .replace(/[^A-Za-z0-9_-]/g, "")
      .slice(0, 40);
    const response = await fetch(
      `${getCashfreeBaseUrl(mode)}/orders/${encodeURIComponent(params.orderId)}/refunds`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-version": "2023-08-01",
          "x-client-id": appId,
          "x-client-secret": secretKey,
        },
        body: JSON.stringify({
          refund_amount: amountRupeesStr,
          refund_id: refundId,
          refund_note: params.reason.slice(0, 200),
        }),
        signal: AbortSignal.timeout(10_000),
      }
    );

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      return {
        ok: false,
        manual_required: true,
        reason: `Cashfree refund API failed (${response.status}): ${errText.slice(0, 200)}`,
      };
    }

    const data = (await response.json()) as {
      cf_refund_id?: string | number;
      refund_arn?: string | null;
      refund_id?: string;
    };
    const rrn =
      data.refund_arn?.trim() ||
      (data.cf_refund_id !== undefined ? String(data.cf_refund_id) : null) ||
      data.refund_id?.trim() ||
      null;
    if (!rrn) {
      return {
        ok: false,
        manual_required: true,
        reason:
          "Cashfree refund API returned no ARN/refund ID; manual RRN entry required.",
      };
    }

    return {
      ok: true,
      provider: "cashfree",
      gateway_refund_id:
        data.cf_refund_id !== undefined ? String(data.cf_refund_id) : rrn,
      rrn_number: rrn,
    };
  } catch (err) {
    return {
      ok: false,
      manual_required: true,
      reason:
        err instanceof Error
          ? `Cashfree refund error: ${err.message}`
          : "Cashfree refund error.",
    };
  }
}
