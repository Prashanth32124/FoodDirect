import "server-only";

import crypto from "node:crypto";
import { assertPositiveInt, paiseToRupees, rupeesToPaise } from "@/lib/money";

export type PayuMode = "live" | "test";

export class PaymentGatewayConfigError extends Error {
  readonly status = 500 as const;
  readonly code = "PAYMENT_GATEWAY_NOT_CONFIGURED" as const;

  constructor(message: string) {
    super(message);
    this.name = "PaymentGatewayConfigError";
  }
}

export interface PayuEndpoints {
  mode: PayuMode;
  paymentUrl: string;
  verifyUrl: string;
  sdkUrl: string;
}

export interface PayuCredentials {
  key: string;
  salt: string;
}

export interface PayuOAuthCredentials {
  clientId: string;
  clientSecret: string;
}

export interface PayuHashInput {
  key: string;
  txnid: string;
  amount: string;
  productinfo: string;
  firstname: string;
  email: string;
  udf1?: string;
  udf2?: string;
  udf3?: string;
  udf4?: string;
  udf5?: string;
}

export interface PayuResponseHashInput {
  key: string;
  txnid: string;
  amount: string;
  productinfo: string;
  firstname: string;
  email: string;
  status: string;
  udf1?: string;
  udf2?: string;
  udf3?: string;
  udf4?: string;
  udf5?: string;
  additionalCharges?: string;
}

export interface PayuCheckoutFormParams {
  actionUrl: string;
  sdkUrl: string;
  mode: PayuMode;
  key: string;
  txnid: string;
  amount: string;
  productinfo: string;
  firstname: string;
  email: string;
  phone: string;
  surl: string;
  furl: string;
  udf1: string;
  udf2: string;
  udf3: string;
  udf4: string;
  udf5: string;
  hash: string;
}

export interface PayuVerifyResult {
  order_id: string;
  order_status: "PAID" | "ACTIVE" | "EXPIRED";
  order_amount_paise: number | null;
  order_currency: "INR";
  cf_order_id: string | null;
  raw_status: string;
  bank_ref_num: string | null;
  unmappedstatus: string | null;
}

function sha512Hex(value: string): string {
  return crypto.createHash("sha512").update(value, "utf8").digest("hex").toLowerCase();
}

function safeTimingEqualHex(expectedHex: string, providedHex: string): boolean {
  const normalizedProvided = providedHex.trim().toLowerCase();
  if (!normalizedProvided || !/^[a-f0-9]+$/.test(normalizedProvided)) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex.toLowerCase(), "utf8");
  const providedBuf = Buffer.from(normalizedProvided, "utf8");
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

function cleanPayuField(value: string | null | undefined, maxLen: number): string {
  return String(value ?? "")
    .replaceAll("|", " ")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function normalizePayuPhone(rawPhone: string): string {
  const digits = rawPhone.replace(/\D/g, "");
  if (digits.length >= 10) {
    return digits.slice(-10);
  }
  return digits || "9999999999";
}

function normalizePayuEmail(rawEmail: string | null | undefined): string {
  const cleaned = cleanPayuField(rawEmail, 100);
  if (cleaned && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
    return cleaned;
  }
  return "customer@fooddirect.in";
}

export function getPayuMode(): PayuMode {
  const raw = process.env.PAYU_MODE?.trim().toLowerCase();
  if (raw === "test") return "test";
  return "live";
}

export function getPayuEndpoints(mode: PayuMode = getPayuMode()): PayuEndpoints {
  if (mode === "live") {
    return {
      mode: "live",
      paymentUrl: "https://secure.payu.in/_payment",
      verifyUrl: "https://info.payu.in/merchant/postservice?form=2",
      sdkUrl: "https://jssdk.payu.in/bolt/bolt.min.js",
    };
  }
  return {
    mode: "test",
    paymentUrl: "https://test.payu.in/_payment",
    verifyUrl: "https://test.payu.in/merchant/postservice?form=2",
    sdkUrl: "https://jssdk-uat.payu.in/bolt/bolt.min.js",
  };
}

function sanitizeEnvValue(raw: string | undefined): string {
  let cleaned = (raw ?? "").trim();
  if (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

export function getPayuCredentials(): PayuCredentials {
  const key = sanitizeEnvValue(process.env.PAYU_MERCHANT_KEY);
  const salt = sanitizeEnvValue(process.env.PAYU_MERCHANT_SALT);
  if (!key || !salt) {
    throw new PaymentGatewayConfigError(
      "PayU India payment gateway is not configured on the server (missing PAYU_MERCHANT_KEY or PAYU_MERCHANT_SALT)."
    );
  }
  return { key, salt };
}

export function getPayuOAuthCredentials(): PayuOAuthCredentials | null {
  const clientId = sanitizeEnvValue(process.env.PAYU_CLIENT_ID);
  const clientSecret = sanitizeEnvValue(process.env.PAYU_CLIENT_SECRET);
  if (!clientId || !clientSecret) {
    return null;
  }
  return { clientId, clientSecret };
}

/**
 * Generates a PayU-safe alphanumeric transaction ID (max 25 chars).
 */
export function buildPayuTxnId(orderCode: string, orderId: string): string {
  const cleanCode = orderCode.replace(/[^A-Za-z0-9]/g, "").slice(0, 10);
  const cleanId = orderId.replace(/[^A-Za-z0-9]/g, "").slice(0, 12);
  const suffix = cleanId.padEnd(8, "0");
  const base = cleanCode.startsWith("FD") ? cleanCode : `FD${cleanCode}`;
  return `${base}${suffix}`.slice(0, 25);
}

/**
 * Computes PayU India Hosted Checkout forward SHA-512 hash:
 * sha512(key|txnid|amount|productinfo|firstname|email|udf1|udf2|udf3|udf4|udf5||||||SALT)
 * (When udf1..udf5 are empty, there are 11 consecutive pipes between email and SALT.)
 */
export function generatePayuRequestHash(
  input: PayuHashInput,
  salt: string
): string {
  const hashString = [
    input.key,
    input.txnid,
    input.amount,
    input.productinfo,
    input.firstname,
    input.email,
    input.udf1 ?? "",
    input.udf2 ?? "",
    input.udf3 ?? "",
    input.udf4 ?? "",
    input.udf5 ?? "",
    "",
    "",
    "",
    "",
    "",
    salt,
  ].join("|");
  return sha512Hex(hashString);
}

/**
 * Computes PayU India Hosted Checkout reverse SHA-512 hash:
 * Standard: sha512(SALT|status||||||udf5|udf4|udf3|udf2|udf1|email|firstname|productinfo|amount|txnid|key)
 * With additionalCharges: sha512(additionalCharges|SALT|status||||||udf5|udf4|udf3|udf2|udf1|email|firstname|productinfo|amount|txnid|key)
 */
export function generatePayuResponseHash(
  input: PayuResponseHashInput,
  salt: string
): string {
  const fields = [
    salt,
    input.status,
    "",
    "",
    "",
    "",
    "",
    input.udf5 ?? "",
    input.udf4 ?? "",
    input.udf3 ?? "",
    input.udf2 ?? "",
    input.udf1 ?? "",
    input.email,
    input.firstname,
    input.productinfo,
    input.amount,
    input.txnid,
    input.key,
  ];

  const additionalCharges = input.additionalCharges?.trim();
  const hashString = additionalCharges
    ? `${additionalCharges}|${fields.join("|")}`
    : fields.join("|");

  return sha512Hex(hashString);
}

/**
 * Validates PayU merchant key and reverse SHA-512 signature using constant-time comparison.
 * Never throws on malformed input.
 */
export function verifyPayuResponseHash(
  params: PayuResponseHashInput,
  providedHash: string | null | undefined
): boolean {
  if (!providedHash) return false;
  let creds: PayuCredentials;
  try {
    creds = getPayuCredentials();
  } catch {
    return false;
  }

  if (!params.key || params.key.trim() !== creds.key) {
    return false;
  }

  const expectedHash = generatePayuResponseHash(params, creds.salt);
  return safeTimingEqualHex(expectedHash, providedHash);
}

/**
 * Builds server-signed PayU Hosted Checkout form POST parameters.
 * NEVER includes PAYU_MERCHANT_SALT in the returned object.
 */
export function buildPayuCheckoutParams(params: {
  txnid: string;
  amountPaise: number;
  productinfo: string;
  firstname: string;
  email?: string | null;
  phone: string;
  baseUrl: string;
  orderId: string;
  purpose: "order_checkout" | "wallet_topup";
}): PayuCheckoutFormParams {
  assertPositiveInt(params.amountPaise, "amountPaise");
  const { key, salt } = getPayuCredentials();
  const endpoints = getPayuEndpoints();
  const normalizedBase = params.baseUrl.replace(/\/+$/, "");

  const txnid = cleanPayuField(params.txnid, 25);
  const amount = paiseToRupees(params.amountPaise);
  const productinfo = cleanPayuField(params.productinfo, 100) || "Food Direct Order";
  const firstname = cleanPayuField(params.firstname, 60) || "Customer";
  const email = normalizePayuEmail(params.email);
  const phone = normalizePayuPhone(params.phone);
  const udf1 = cleanPayuField(params.orderId, 100);
  const udf2 = cleanPayuField(params.purpose, 40);
  const udf3 = "";
  const udf4 = "";
  const udf5 = "";

  const hash = generatePayuRequestHash(
    {
      key,
      txnid,
      amount,
      productinfo,
      firstname,
      email,
      udf1,
      udf2,
      udf3,
      udf4,
      udf5,
    },
    salt
  );

  return {
    actionUrl: endpoints.paymentUrl,
    sdkUrl: endpoints.sdkUrl,
    mode: endpoints.mode,
    key,
    txnid,
    amount,
    productinfo,
    firstname,
    email,
    phone,
    surl: `${normalizedBase}/api/payments/payu/callback?outcome=success`,
    furl: `${normalizedBase}/api/payments/payu/callback?outcome=failure`,
    udf1,
    udf2,
    udf3,
    udf4,
    udf5,
    hash,
  };
}

/**
 * Reconciles a PayU transaction server-to-server using PayU's `verify_payment` postservice API.
 * Command hash formula: sha512(key|verify_payment|txnid|SALT)
 */
export async function verifyPayuTransaction(
  txnid: string
): Promise<PayuVerifyResult> {
  const cleanTxnId = txnid.trim();
  if (!cleanTxnId) {
    throw new Error("Missing PayU txnid for verification.");
  }

  const { key, salt } = getPayuCredentials();
  const { verifyUrl } = getPayuEndpoints();
  const command = "verify_payment";
  const hash = sha512Hex(`${key}|${command}|${cleanTxnId}|${salt}`);

  const form = new URLSearchParams();
  form.set("key", key);
  form.set("command", command);
  form.set("var1", cleanTxnId);
  form.set("hash", hash);

  const response = await fetch(verifyUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: form.toString(),
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    throw new Error(
      `PayU verify_payment failed (${response.status}): ${errorText.slice(0, 300)}`
    );
  }

  const data = (await response.json()) as {
    status?: number;
    msg?: string;
    transaction_details?: Record<
      string,
      {
        mihpayid?: string | number | null;
        status?: string | null;
        unmappedstatus?: string | null;
        amt?: string | number | null;
        transaction_amount?: string | number | null;
        bank_ref_num?: string | null;
        txnid?: string | null;
      }
    >;
  };

  const details =
    data.transaction_details?.[cleanTxnId] ??
    (data.transaction_details
      ? Object.values(data.transaction_details)[0]
      : undefined);

  const rawStatus = String(details?.status ?? "").trim().toLowerCase();
  const unmapped = details?.unmappedstatus
    ? String(details.unmappedstatus).trim().toLowerCase()
    : null;

  let orderStatus: "PAID" | "ACTIVE" | "EXPIRED" = "ACTIVE";
  if (rawStatus === "success") {
    orderStatus = "PAID";
  } else if (
    rawStatus === "failure" ||
    rawStatus === "failed" ||
    unmapped === "bounced" ||
    unmapped === "dropped" ||
    unmapped === "failed" ||
    unmapped === "usercancelled" ||
    unmapped === "cancelled"
  ) {
    orderStatus = "EXPIRED";
  }

  const rawAmount = details?.transaction_amount ?? details?.amt;
  let orderAmountPaise: number | null = null;
  if (rawAmount !== undefined && rawAmount !== null && String(rawAmount).trim() !== "") {
    try {
      orderAmountPaise = rupeesToPaise(String(rawAmount));
    } catch {
      orderAmountPaise = null;
    }
  }

  const mihpayid =
    details?.mihpayid !== undefined && details?.mihpayid !== null
      ? String(details.mihpayid).trim() || null
      : null;

  return {
    order_id: details?.txnid?.trim() || cleanTxnId,
    order_status: orderStatus,
    order_amount_paise: orderAmountPaise,
    order_currency: "INR",
    cf_order_id: mihpayid,
    raw_status: rawStatus || "pending",
    bank_ref_num: details?.bank_ref_num?.trim() || null,
    unmappedstatus: unmapped,
  };
}

export interface PayuRefundResult {
  ok: boolean;
  request_id: string | null;
  bank_ref_num: string | null;
  raw_msg: string;
  error?: string;
}

/**
 * Generates standard PayU command post-service SHA-512 hash:
 * sha512(key|command|var1|SALT)
 */
export function generatePayuCommandHash(
  key: string,
  command: string,
  var1: string,
  salt: string
): string {
  return sha512Hex(`${key}|${command}|${var1}|${salt}`);
}

/**
 * Triggers a PayU India `cancel_refund_transaction` refund back to the customer's
 * original payment source using `mihpayid` + unique merchant `refundToken`.
 */
export async function initiatePayuRefund(params: {
  mihpayid: string;
  refundToken: string;
  amountPaise: number;
}): Promise<PayuRefundResult> {
  assertPositiveInt(params.amountPaise, "amountPaise");
  const cleanMihpayid = params.mihpayid.trim();
  const cleanToken = params.refundToken.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
  if (!cleanMihpayid || !cleanToken) {
    return {
      ok: false,
      request_id: null,
      bank_ref_num: null,
      raw_msg: "",
      error: "Missing PayU mihpayid or refund token.",
    };
  }

  const { key, salt } = getPayuCredentials();
  const { verifyUrl } = getPayuEndpoints();
  const command = "cancel_refund_transaction";
  const amountStr = paiseToRupees(params.amountPaise);
  const hash = generatePayuCommandHash(key, command, cleanMihpayid, salt);

  const form = new URLSearchParams();
  form.set("key", key);
  form.set("command", command);
  form.set("var1", cleanMihpayid);
  form.set("var2", cleanToken);
  form.set("var3", amountStr);
  form.set("hash", hash);

  let response: Response;
  try {
    response = await fetch(verifyUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: form.toString(),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    return {
      ok: false,
      request_id: null,
      bank_ref_num: null,
      raw_msg: "",
      error:
        err instanceof Error
          ? `PayU refund network error: ${err.message}`
          : "PayU refund network error.",
    };
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    return {
      ok: false,
      request_id: null,
      bank_ref_num: null,
      raw_msg: errText.slice(0, 300),
      error: `PayU refund API failed (${response.status}).`,
    };
  }

  const data = (await response.json().catch(() => ({}))) as {
    status?: number;
    msg?: string;
    request_id?: string | number | null;
    bank_ref_num?: string | null;
  };
  const msg = String(data.msg ?? "").trim();
  const requestId =
    data.request_id !== undefined && data.request_id !== null
      ? String(data.request_id).trim() || null
      : null;
  const bankRef = data.bank_ref_num?.trim() || null;

  if (Number(data.status) === 1) {
    return {
      ok: true,
      request_id: requestId,
      bank_ref_num: bankRef,
      raw_msg: msg || "Refund initiated successfully.",
    };
  }

  return {
    ok: false,
    request_id: requestId,
    bank_ref_num: bankRef,
    raw_msg: msg,
    error: msg || "PayU refund was not accepted; process manually with UTR.",
  };
}

export interface PayuActionStatusResult {
  ok: boolean;
  request_id: string;
  refund_status: "success" | "failure" | "pending";
  bank_arn: string | null;
  bank_ref_num: string | null;
  utr_no: string | null;
  best_ref: string | null;
  raw_status: string;
  raw_msg: string;
  error?: string;
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function pickCleanString(
  obj: Record<string, unknown> | null,
  keys: string[]
): string | null {
  if (!obj) return null;
  for (const key of keys) {
    const raw = obj[key];
    if (typeof raw === "string" && raw.trim()) return raw.trim();
    if (typeof raw === "number" && Number.isFinite(raw)) return String(raw);
  }
  return null;
}

function unwrapPayuActionDetail(
  transactionDetails: unknown,
  requestId: string
): Record<string, unknown> | null {
  const root = asRecord(transactionDetails);
  if (!root) return null;
  const direct = asRecord(root[requestId]);
  const candidate = direct ?? asRecord(Object.values(root)[0]);
  if (!candidate) return null;
  if (
    "status" in candidate ||
    "bank_arn" in candidate ||
    "bank_ref_num" in candidate ||
    "UTR_no" in candidate ||
    "utr_no" in candidate
  ) {
    return candidate;
  }
  const nested = asRecord(Object.values(candidate)[0]);
  return nested ?? candidate;
}

function normalizePayuRefundStatus(
  rawStatus: string
): "success" | "failure" | "pending" {
  const s = rawStatus.trim().toLowerCase();
  if (s === "success" || s === "captured" || s === "settled") return "success";
  if (
    s === "failure" ||
    s === "failed" ||
    s === "dropped" ||
    s === "bounced" ||
    s === "cancelled" ||
    s === "canceled"
  ) {
    return "failure";
  }
  return "pending";
}

/**
 * Checks a PayU refund/action status server-to-server using `check_action_status`.
 * Command hash formula: sha512(key|check_action_status|request_id|SALT)
 */
export async function checkPayuActionStatus(
  payuRequestId: string
): Promise<PayuActionStatusResult> {
  const requestId = payuRequestId.trim();
  if (!requestId) {
    return {
      ok: false,
      request_id: "",
      refund_status: "pending",
      bank_arn: null,
      bank_ref_num: null,
      utr_no: null,
      best_ref: null,
      raw_status: "",
      raw_msg: "",
      error: "Missing PayU request_id.",
    };
  }

  const { key, salt } = getPayuCredentials();
  const { verifyUrl } = getPayuEndpoints();
  const command = "check_action_status";
  const hash = generatePayuCommandHash(key, command, requestId, salt);

  const form = new URLSearchParams();
  form.set("key", key);
  form.set("command", command);
  form.set("var1", requestId);
  form.set("hash", hash);

  let response: Response;
  try {
    response = await fetch(verifyUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: form.toString(),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    return {
      ok: false,
      request_id: requestId,
      refund_status: "pending",
      bank_arn: null,
      bank_ref_num: null,
      utr_no: null,
      best_ref: null,
      raw_status: "",
      raw_msg: "",
      error:
        err instanceof Error
          ? `PayU status check network error: ${err.message}`
          : "PayU status check network error.",
    };
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    return {
      ok: false,
      request_id: requestId,
      refund_status: "pending",
      bank_arn: null,
      bank_ref_num: null,
      utr_no: null,
      best_ref: null,
      raw_status: "",
      raw_msg: errText.slice(0, 300),
      error: `PayU check_action_status failed (${response.status}).`,
    };
  }

  const data = (await response.json().catch(() => ({}))) as {
    status?: number;
    msg?: string;
    transaction_details?: unknown;
  };
  const detail = unwrapPayuActionDetail(data.transaction_details, requestId);
  const rawStatus = pickCleanString(detail, ["status"]) ?? "";
  const rawMsg =
    pickCleanString(detail, ["msg", "message", "error_Message", "field9"]) ??
    String(data.msg ?? "").trim();
  const bankArn = pickCleanString(detail, ["bank_arn"]);
  const bankRefNum = pickCleanString(detail, ["bank_ref_num"]);
  const utrNo = pickCleanString(detail, ["UTR_no", "utr_no", "utr"]);
  const bestRef = bankArn || bankRefNum || utrNo || null;

  if (!detail && Number(data.status) !== 1) {
    return {
      ok: false,
      request_id: requestId,
      refund_status: "pending",
      bank_arn: null,
      bank_ref_num: null,
      utr_no: null,
      best_ref: null,
      raw_status: rawStatus,
      raw_msg: rawMsg,
      error: rawMsg || "PayU did not return details for this request_id.",
    };
  }

  return {
    ok: true,
    request_id: requestId,
    refund_status: normalizePayuRefundStatus(rawStatus),
    bank_arn: bankArn,
    bank_ref_num: bankRefNum,
    utr_no: utrNo,
    best_ref: bestRef,
    raw_status: rawStatus || "pending",
    raw_msg: rawMsg,
  };
}
