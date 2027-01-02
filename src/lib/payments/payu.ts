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

export type PayuSettlementStatusNormalized =
  | "PENDING"
  | "IN_PROGRESS"
  | "SETTLED"
  | "FAILED"
  | "API_UNAVAILABLE";

export interface NormalizedPayuSettlementRecord {
  mihpayid: string | null;
  txnid: string | null;
  payu_settlement_id: string | null;
  utr_number: string | null;
  merchant_mid: string | null;
  amount_paise: number | null;
  settlement_status: PayuSettlementStatusNormalized;
  settled_at: string | null;
  raw_status: string;
}

export interface PayuSettlementFetchResult {
  ok: boolean;
  status: "OK" | "API_UNAVAILABLE" | "ERROR";
  http_status: number | null;
  records: NormalizedPayuSettlementRecord[];
  message: string;
}

const NON_NEGATIVE_DECIMAL_REGEX = /^(?:\d+(?:\.\d+)?|\.\d+)$/;

function parseAmountToPaiseSafe(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!text || !NON_NEGATIVE_DECIMAL_REGEX.test(text)) return null;

  const [wholePart = "0", fracPart = ""] = text.split(".");
  const whole = wholePart.length > 0 ? wholePart : "0";
  const frac2 = fracPart.slice(0, 2).padEnd(2, "0");
  let paiseBig = BigInt(whole) * BigInt(100) + BigInt(frac2);
  // Half-up rounding on the 3rd decimal digit using pure integer math (zero floats).
  const thirdDigit = fracPart[2];
  if (thirdDigit && thirdDigit >= "5") {
    paiseBig += BigInt(1);
  }
  if (paiseBig > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(paiseBig);
}

function normalizePayuSettlementStatus(
  rawStatus: string,
  utrNumber: string | null
): PayuSettlementStatusNormalized {
  const s = rawStatus.trim().toLowerCase();
  if (
    s === "settled" ||
    s === "success" ||
    s === "completed" ||
    s === "complete" ||
    s === "processed" ||
    s === "released"
  ) {
    return "SETTLED";
  }
  if (
    s === "failed" ||
    s === "failure" ||
    s === "rejected" ||
    s === "bounced" ||
    s === "cancelled" ||
    s === "canceled"
  ) {
    return "FAILED";
  }
  if (
    s === "in_progress" ||
    s === "in progress" ||
    s === "processing" ||
    s === "initiated" ||
    s === "queued"
  ) {
    return "IN_PROGRESS";
  }
  if (!s && utrNumber) {
    return "SETTLED";
  }
  return "PENDING";
}

function normalizePayuSettledAt(raw: unknown): string | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const text = String(raw).trim();
  if (!text) return null;
  // Date-only (YYYY-MM-DD) -> start of IST day
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const parsed = Date.parse(`${text}T00:00:00+05:30`);
    return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
  }
  // Naive timestamp (YYYY-MM-DD HH:mm:ss) -> assume IST (+05:30)
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(text)) {
    const normalized = text.replace(" ", "T");
    const parsed = Date.parse(`${normalized}+05:30`);
    return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
  }
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

function normalizePayuSettlementRecord(
  obj: Record<string, unknown>
): NormalizedPayuSettlementRecord | null {
  const mihpayid = pickCleanString(obj, [
    "mihpayid",
    "payuId",
    "payuid",
    "payu_id",
    "payment_id",
  ]);
  const txnid = pickCleanString(obj, [
    "txnid",
    "txnId",
    "merchant_txn_id",
    "order_id",
    "orderId",
  ]);
  const payuSettlementId = pickCleanString(obj, [
    "settlement_id",
    "settlementId",
    "settlementid",
    "payu_settlement_id",
    "settlement_ref",
    "requestid",
    "request_id",
    "id",
  ]);
  // Never copy bank account numbers; only extract explicit UTR/settlement ref fields.
  const rawUtr = pickCleanString(obj, [
    "mer_utr",
    "merUtr",
    "merchant_utr",
    "utrnumber",
    "utr",
    "utr_number",
    "utrNumber",
    "UTR",
    "UTR_no",
    "utr_no",
    "bank_ref_num",
    "bankRefNum",
    "reference_id",
  ]);
  const utrNumber =
    rawUtr && rawUtr.length >= 4 && rawUtr !== mihpayid ? rawUtr : null;
  const merchantMid = pickCleanString(obj, [
    "merchant_mid",
    "merchantMid",
    "childMid",
    "child_mid",
    "mid",
    "sub_merchant_id",
    "merchant_id",
  ]);
  const amountCandidates = [
    obj.mer_net_amount,
    obj.merNetAmount,
    obj.settlement_amount,
    obj.settlementAmount,
    obj.net_amount,
    obj.netAmount,
    obj.merchant_amount,
    obj.transaction_amount,
    obj.amount,
    obj.amt,
  ];
  const amountRaw = amountCandidates.find(
    (v) => v !== null && v !== undefined && String(v).trim() !== ""
  );
  const amountPaise = parseAmountToPaiseSafe(amountRaw);
  const requestAction =
    pickCleanString(obj, ["requestaction", "request_action", "action"])?.toLowerCase() ??
    "";
  const isNonSettlementAction =
    requestAction === "refund" ||
    requestAction === "reversal" ||
    requestAction === "chargeback";
  const rawStatus =
    pickCleanString(obj, [
      "settlement_status",
      "settlementStatus",
      "status",
      "txn_status",
    ]) ?? "";
  const settledAt = normalizePayuSettledAt(
    obj.settlement_date ??
      obj.settlementDate ??
      obj.settled_at ??
      obj.settledAt ??
      obj.completed_date ??
      obj.settlement_completed_date ??
      obj.requestdate ??
      obj.request_date
  );

  if (!mihpayid && !txnid && !payuSettlementId && !utrNumber) {
    return null;
  }

  return {
    mihpayid,
    txnid,
    payu_settlement_id: payuSettlementId,
    utr_number: utrNumber,
    merchant_mid: merchantMid,
    amount_paise: amountPaise,
    settlement_status: normalizePayuSettlementStatus(
      rawStatus,
      isNonSettlementAction ? null : utrNumber
    ),
    settled_at: settledAt,
    raw_status:
      rawStatus ||
      requestAction ||
      (utrNumber && !isNonSettlementAction ? "settled" : "pending"),
  };
}

function collectObjectsFromPayuContainer(
  container: unknown
): Record<string, unknown>[] {
  if (Array.isArray(container)) {
    return container
      .map((item) => asRecord(item))
      .filter((item): item is Record<string, unknown> => item !== null);
  }
  const obj = asRecord(container);
  if (!obj) return [];

  // Single settlement record directly
  if (
    "mihpayid" in obj ||
    "payuId" in obj ||
    "payuid" in obj ||
    "mer_utr" in obj ||
    "txnid" in obj ||
    "utr" in obj ||
    "utr_number" in obj ||
    "UTR_no" in obj ||
    "settlement_id" in obj ||
    "settlementId" in obj
  ) {
    return [obj];
  }

  // Map of id -> record
  return Object.values(obj)
    .map((item) => asRecord(item))
    .filter((item): item is Record<string, unknown> => item !== null);
}

function extractPayuSettlementItems(
  payload: unknown
): Record<string, unknown>[] {
  if (Array.isArray(payload)) {
    return collectObjectsFromPayuContainer(payload);
  }
  const root = asRecord(payload);
  if (!root) return [];

  const candidateKeys = [
    "Txn_details",
    "txn_details",
    "settlement_details",
    "settlementDetails",
    "settlements",
    "transaction_details",
    "records",
    "result",
    "data",
  ];
  for (const key of candidateKeys) {
    if (key in root && root[key] !== null && root[key] !== undefined) {
      const items = collectObjectsFromPayuContainer(root[key]);
      if (items.length > 0) return items;
    }
  }

  return collectObjectsFromPayuContainer(root);
}

function isPayuApiUnavailable(httpStatus: number | null, message: string): boolean {
  if (httpStatus === 401 || httpStatus === 403) return true;
  return /not\s+authori[sz]ed|unauthori[sz]ed|forbidden|access\s+denied|permission|not\s+enabled|disabled|not\s+subscribed|api\s+is\s+not\s+active|not\s+allowed\s+to\s+access/i.test(
    message
  );
}

function isPayuNoRecordsMessage(message: string): boolean {
  return /no\s+(record|settlement|transaction|data)|record.*not.*found|no\s+data\s+found|empty\s+result/i.test(
    message
  );
}

/**
 * Fetches PayU settlement details for a single IST date (YYYY-MM-DD) using
 * PayU's `get_settlement_details` postservice command.
 * Hash formula: sha512(key|get_settlement_details|date|SALT)
 *
 * - Retries transient 5xx / network errors up to maxRetries (default 2) with backoff.
 * - Does NOT retry 400/401/403/404.
 * - Treats 401/403 and permission-disabled API responses as API_UNAVAILABLE.
 * - Never logs or returns raw credentials or bank account numbers.
 */
export async function fetchPayuSettlementDetails(
  dateIst: string,
  options?: { maxRetries?: number; retryDelayMs?: number }
): Promise<PayuSettlementFetchResult> {
  const cleanDate = dateIst.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
    return {
      ok: false,
      status: "ERROR",
      http_status: null,
      records: [],
      message: "Invalid date_ist format (expected YYYY-MM-DD).",
    };
  }

  let creds: PayuCredentials;
  try {
    creds = getPayuCredentials();
  } catch {
    return {
      ok: false,
      status: "API_UNAVAILABLE",
      http_status: null,
      records: [],
      message:
        "PayU credentials are not configured on the server; ledger_manual continues safely.",
    };
  }

  const { verifyUrl } = getPayuEndpoints();
  const command = "get_settlement_details";
  const hash = generatePayuCommandHash(creds.key, command, cleanDate, creds.salt);

  const form = new URLSearchParams();
  form.set("key", creds.key);
  form.set("command", command);
  form.set("var1", cleanDate);
  form.set("hash", hash);

  const maxRetries = Math.max(0, options?.maxRetries ?? 2);
  const baseDelayMs = Math.max(0, options?.retryDelayMs ?? 300);

  let lastHttpStatus: number | null = null;
  let lastError = "PayU settlement details request failed.";

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetch(verifyUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: form.toString(),
        signal: AbortSignal.timeout(10_000),
      });
      lastHttpStatus = response.status;

      if (!response.ok) {
        const errText = await response.text().catch(() => "");
        const safeSnippet = errText.replace(/\s+/g, " ").trim().slice(0, 140);

        if (isPayuApiUnavailable(response.status, safeSnippet)) {
          return {
            ok: false,
            status: "API_UNAVAILABLE",
            http_status: response.status,
            records: [],
            message: `PayU settlement API returned HTTP ${response.status} (access unavailable or pending activation). Manual ledger continues safely.`,
          };
        }

        if (response.status >= 400 && response.status < 500) {
          return {
            ok: false,
            status: "ERROR",
            http_status: response.status,
            records: [],
            message: `PayU get_settlement_details rejected (${response.status}).`,
          };
        }

        lastError = `PayU get_settlement_details server error (${response.status}).`;
        if (attempt < maxRetries && baseDelayMs > 0) {
          await new Promise((resolve) =>
            setTimeout(resolve, baseDelayMs * 2 ** attempt)
          );
        }
        continue;
      }

      const data = (await response.json().catch(() => null)) as Record<
        string,
        unknown
      > | null;
      if (!data) {
        return {
          ok: false,
          status: "ERROR",
          http_status: response.status,
          records: [],
          message: "PayU get_settlement_details returned an unreadable payload.",
        };
      }

      const msg = String(data.msg ?? data.message ?? "").trim();
      const statusFlag =
        typeof data.status === "number"
          ? data.status
          : typeof data.status === "string"
            ? Number(data.status)
            : null;

      if (statusFlag === 0) {
        if (isPayuApiUnavailable(response.status, msg)) {
          return {
            ok: false,
            status: "API_UNAVAILABLE",
            http_status: response.status,
            records: [],
            message:
              "PayU settlement API access is not enabled for this MID yet. Manual ledger continues safely.",
          };
        }
        if (isPayuNoRecordsMessage(msg)) {
          return {
            ok: true,
            status: "OK",
            http_status: response.status,
            records: [],
            message: `No PayU settlements reported for ${cleanDate}.`,
          };
        }
        return {
          ok: false,
          status: "ERROR",
          http_status: response.status,
          records: [],
          message: msg
            ? `PayU get_settlement_details returned: ${msg.slice(0, 140)}`
            : "PayU get_settlement_details returned status 0.",
        };
      }

      const rawItems = extractPayuSettlementItems(data);
      const records = rawItems
        .map((item) => normalizePayuSettlementRecord(item))
        .filter((r): r is NormalizedPayuSettlementRecord => r !== null);

      return {
        ok: true,
        status: "OK",
        http_status: response.status,
        records,
        message: `Fetched ${records.length} settlement record(s) for ${cleanDate}.`,
      };
    } catch (err) {
      lastError =
        err instanceof Error
          ? `PayU settlement sync network error: ${err.message.slice(0, 120)}`
          : "PayU settlement sync network error.";
      if (attempt < maxRetries && baseDelayMs > 0) {
        await new Promise((resolve) =>
          setTimeout(resolve, baseDelayMs * 2 ** attempt)
        );
      }
    }
  }

  return {
    ok: false,
    status: "ERROR",
    http_status: lastHttpStatus,
    records: [],
    message: lastError,
  };
}

/**
 * Verifies a PayU settlement webhook using:
 * 1. HMAC-SHA256 header (`x-payu-settlement-signature` or `x-webhook-signature`)
 *    signed with `PAYU_SETTLEMENT_WEBHOOK_SECRET`, OR
 * 2. Constant-time shared secret header (`x-payu-settlement-secret`) matching
 *    `PAYU_SETTLEMENT_WEBHOOK_SECRET`, OR
 * 3. PayU reverse SHA-512 `hash` field when standard response fields are present.
 *
 * Fails closed when no valid signature matches.
 */
export function verifyPayuSettlementWebhookSignature(params: {
  rawBody: string;
  headers: Headers;
  parsedFields?: Record<string, unknown> | null;
}): boolean {
  const webhookSecret = sanitizeEnvValue(
    process.env.PAYU_SETTLEMENT_WEBHOOK_SECRET
  );

  if (webhookSecret) {
    const providedSigHeader = (
      params.headers.get("x-payu-settlement-signature") ??
      params.headers.get("x-webhook-signature") ??
      ""
    )
      .trim()
      .replace(/^sha256=/i, "");
    if (providedSigHeader) {
      const expectedHmac = crypto
        .createHmac("sha256", webhookSecret)
        .update(params.rawBody, "utf8")
        .digest("hex");
      if (safeTimingEqualHex(expectedHmac, providedSigHeader)) {
        return true;
      }
    }

    const providedSecretHeader = (
      params.headers.get("x-payu-settlement-secret") ?? ""
    ).trim();
    if (providedSecretHeader) {
      const expectedBuf = Buffer.from(webhookSecret, "utf8");
      const providedBuf = Buffer.from(providedSecretHeader, "utf8");
      if (
        expectedBuf.length === providedBuf.length &&
        crypto.timingSafeEqual(expectedBuf, providedBuf)
      ) {
        return true;
      }
    }
  }

  const fields = params.parsedFields ?? null;
  if (fields) {
    const hash = pickCleanString(fields, ["hash"]);
    const key = pickCleanString(fields, ["key"]);
    const txnid = pickCleanString(fields, ["txnid"]);
    const amount = pickCleanString(fields, ["amount"]);
    const status = pickCleanString(fields, ["status"]);
    if (hash && key && txnid && amount && status) {
      const valid = verifyPayuResponseHash(
        {
          key,
          txnid,
          amount,
          productinfo: pickCleanString(fields, ["productinfo"]) ?? "",
          firstname: pickCleanString(fields, ["firstname"]) ?? "",
          email: pickCleanString(fields, ["email"]) ?? "",
          status,
          udf1: pickCleanString(fields, ["udf1"]) ?? "",
          udf2: pickCleanString(fields, ["udf2"]) ?? "",
          udf3: pickCleanString(fields, ["udf3"]) ?? "",
          udf4: pickCleanString(fields, ["udf4"]) ?? "",
          udf5: pickCleanString(fields, ["udf5"]) ?? "",
          additionalCharges:
            pickCleanString(fields, ["additionalCharges"]) ?? undefined,
        },
        hash
      );
      if (valid) return true;
    }
  }

  return false;
}

/**
 * Normalizes a PayU settlement webhook JSON/form payload into safe records
 * (never retaining bank account numbers or credentials).
 */
export function normalizePayuSettlementWebhookRecords(
  payload: unknown
): NormalizedPayuSettlementRecord[] {
  return extractPayuSettlementItems(payload)
    .map((item) => normalizePayuSettlementRecord(item))
    .filter((r): r is NormalizedPayuSettlementRecord => r !== null);
}
