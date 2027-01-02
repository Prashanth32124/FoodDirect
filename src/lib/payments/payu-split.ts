import crypto from "node:crypto";
import { paiseToRupees, rupeesToPaise } from "@/lib/money";

export interface OrderForSplitCalculation {
  food_base_paise?: number | null;
  food_subtotal_paise: number;
  delivery_base_paise?: number | null;
  delivery_fee_paise: number;
  platform_fee_paise: number;
  tip_paise?: number | null;
  total_paise: number;
}

export interface ComputedOrderSettlementSplit {
  gross_total_paise: number;
  restaurant_amount_paise: number;
  driver_delivery_paise: number;
  driver_tip_paise: number;
  platform_fee_paise: number;
}

/**
 * Pure integer-paise 3-way split invariant:
 *   restaurant_amount_paise + driver_delivery_paise + driver_tip_paise + platform_fee_paise
 *   === gross_total_paise (exact paise equality, zero float math).
 *
 * Platform bucket captures platform_fee_paise plus any GST reserves (food GST + delivery GST)
 * collected from the customer so the split balances exactly to order.total_paise.
 */
export function computeOrderSettlementSplit(
  order: OrderForSplitCalculation
): ComputedOrderSettlementSplit {
  const grossTotalPaise = Math.trunc(order.total_paise);
  const restaurantAmountPaise =
    typeof order.food_base_paise === "number" && order.food_base_paise > 0
      ? Math.trunc(order.food_base_paise)
      : Math.trunc(order.food_subtotal_paise);
  const driverDeliveryPaise =
    typeof order.delivery_base_paise === "number"
      ? Math.trunc(order.delivery_base_paise)
      : Math.trunc(order.delivery_fee_paise);
  const driverTipPaise = Math.max(0, Math.trunc(order.tip_paise ?? 0));
  const platformFeePaise =
    grossTotalPaise -
    restaurantAmountPaise -
    driverDeliveryPaise -
    driverTipPaise;

  if (
    grossTotalPaise <= 0 ||
    restaurantAmountPaise < 0 ||
    driverDeliveryPaise < 0 ||
    driverTipPaise < 0 ||
    platformFeePaise < 0
  ) {
    throw new Error(
      `Invalid 3-way settlement split invariant for gross=${grossTotalPaise} (rest=${restaurantAmountPaise}, deliv=${driverDeliveryPaise}, tip=${driverTipPaise}, plat=${platformFeePaise}).`
    );
  }

  return {
    gross_total_paise: grossTotalPaise,
    restaurant_amount_paise: restaurantAmountPaise,
    driver_delivery_paise: driverDeliveryPaise,
    driver_tip_paise: driverTipPaise,
    platform_fee_paise: platformFeePaise,
  };
}

const PAYU_CHILD_KEY_REGEX = /^[A-Za-z0-9_-]{4,120}$/;

/**
 * Defaults strictly to false until PayU activates Split Settlements on the merchant MID.
 */
export function isPayuSplitEnabled(): boolean {
  return process.env.PAYU_SPLIT_ENABLED?.trim().toLowerCase() === "true";
}

/**
 * Validates that a PayU child merchant key has a sane non-empty identifier shape.
 */
export function isValidPayuChildMerchantKey(
  key: string | null | undefined
): boolean {
  if (typeof key !== "string") return false;
  return PAYU_CHILD_KEY_REGEX.test(key.trim());
}

/**
 * Returns true ONLY when PayU Split Settlements are explicitly enabled AND
 * server-side PayU merchant credentials (key + salt) are configured.
 */
export function isPayuSplitServerConfigured(): boolean {
  return (
    isPayuSplitEnabled() &&
    Boolean(process.env.PAYU_MERCHANT_KEY?.trim()) &&
    Boolean(process.env.PAYU_MERCHANT_SALT?.trim())
  );
}

/**
 * Single authoritative gate for enabling or executing `payu_split` across
 * all routes and helpers.
 */
export function canExecutePayuSplit(params: {
  settlementMode: string | null | undefined;
  childMerchantKey: string | null | undefined;
  mihpayid?: string | null | undefined;
  requireMihpayid?: boolean;
}): { allowed: boolean; reason?: string } {
  if (params.settlementMode !== "payu_split") {
    return {
      allowed: false,
      reason: "Restaurant settlement_mode is not payu_split.",
    };
  }
  if (!isPayuSplitEnabled()) {
    return {
      allowed: false,
      reason: "PayU Split Settlements are disabled (PAYU_SPLIT_ENABLED is not true).",
    };
  }
  if (
    !process.env.PAYU_MERCHANT_KEY?.trim() ||
    !process.env.PAYU_MERCHANT_SALT?.trim()
  ) {
    return {
      allowed: false,
      reason:
        "Server-side PayU credentials (PAYU_MERCHANT_KEY / PAYU_MERCHANT_SALT) are not configured.",
    };
  }
  if (!isValidPayuChildMerchantKey(params.childMerchantKey)) {
    return {
      allowed: false,
      reason:
        "A valid payu_child_merchant_key (4-120 alphanumeric, hyphen, or underscore characters) is required for payu_split.",
    };
  }
  if (!getPayuChildMid(params.childMerchantKey!)) {
    return { allowed: false, reason: "Configure the verified PayU child MID for this child key." };
  }
  if (params.requireMihpayid && !params.mihpayid?.trim()) {
    return {
      allowed: false,
      reason: "Missing PayU mihpayid for split release.",
    };
  }
  return { allowed: true };
}

export interface PayuPaymentSplitRequest {
  api_version: "7";
  splitRequest: {
    type: "absolute";
    splitInfo: Record<
      string,
      {
        aggregatorSubTxnId: string;
        aggregatorSubAmt: string;
        aggregatorCharges: string;
      }
    >;
  };
}

/**
 * Builds PayU Split Settlements (`api_version=7`) payload JSON in exact 2-decimal rupee strings.
 */
export function buildPayuPaymentSplitRequest(params: {
  childMerchantKey: string;
  restaurantAmountPaise: number;
  platformAmountPaise: number;
  orderCode: string;
}): PayuPaymentSplitRequest {
  const childKey = params.childMerchantKey.trim();
  if (!isValidPayuChildMerchantKey(childKey)) {
    throw new Error(
      "A valid childMerchantKey is required for PayU payment_split."
    );
  }
  const safeSubTxnId = `${params.orderCode.replace(/[^A-Za-z0-9_-]/g, "")}_REST`.slice(
    0,
    40
  );
  return {
    api_version: "7",
    splitRequest: {
      type: "absolute",
      splitInfo: {
        [childKey]: {
          aggregatorSubTxnId: safeSubTxnId,
          aggregatorSubAmt: paiseToRupees(params.restaurantAmountPaise),
          aggregatorCharges: paiseToRupees(Math.max(0, params.platformAmountPaise)),
        },
      },
    },
  };
}

export interface PayuReleaseSettlementPayload {
  url: string;
  form: Record<string, string>;
}

/**
 * Builds PayU `release_settlement` (Split Settlement release) POST payload & SHA-512 hash.
 * Hash formula: sha512(key|command|var1|SALT)
 */
export function buildPayuReleaseSettlementPayload(params: {
  key: string;
  salt: string;
  mihpayid: string;
  childMid: string;
  mode?: "live" | "test";
}): PayuReleaseSettlementPayload {
  const key = params.key.trim();
  const salt = params.salt.trim();
  const command = "release_settlement";
  const var1 = params.mihpayid.trim();
  const mode = params.mode ?? (process.env.PAYU_MODE?.trim().toLowerCase() === "test" ? "test" : "live");
  const url =
    mode === "test"
      ? "https://test.payu.in/merchant/postservice?form=2"
      : "https://info.payu.in/merchant/postservice?form=2";
  const hash = crypto
    .createHash("sha512")
    .update(`${key}|${command}|${var1}|${salt}`, "utf8")
    .digest("hex");

  return {
    url,
    form: {
      key,
      command,
      var1,
      var2: params.childMid.trim(),
      hash,
    },
  };
}

export interface PayuSplitReleaseResult {
  enabled: boolean;
  triggered: boolean;
  ok: boolean;
  ref?: string;
  response?: Record<string, unknown>;
  error?: string;
}

/**
 * Executes PayU Split release ONLY when PAYU_SPLIT_ENABLED=true, server PayU
 * credentials are configured, settlement_mode === "payu_split", and a valid
 * child merchant key + mihpayid are present.
 */
export async function triggerPayuSplitReleaseIfEnabled(params: {
  orderCode: string;
  settlementMode: string | null | undefined;
  childMerchantKey: string | null | undefined;
  mihpayid: string | null | undefined;
  restaurantAmountPaise: number;
  paidPaise?: number;
}): Promise<PayuSplitReleaseResult> {
  const enabled = isPayuSplitEnabled();
  if (!enabled) {
    return { enabled: false, triggered: false, ok: true };
  }
  if (params.settlementMode !== "payu_split") {
    return { enabled: true, triggered: false, ok: true };
  }
  const gate = canExecutePayuSplit({
    settlementMode: params.settlementMode,
    childMerchantKey: params.childMerchantKey,
    mihpayid: params.mihpayid,
    requireMihpayid: true,
  });
  if (!gate.allowed) {
    return {
      enabled: true,
      triggered: false,
      ok: false,
      error: gate.reason ?? "Missing PayU split credentials or mihpayid.",
    };
  }

  const mihpayid = params.mihpayid!.trim();
  const key = process.env.PAYU_MERCHANT_KEY!.trim();
  const salt = process.env.PAYU_MERCHANT_SALT!.trim();


  const childKey = params.childMerchantKey!.trim();
  const childMid = getPayuChildMid(childKey);
  const paid = params.paidPaise ?? 0;
  if (!childMid || !/^\d+$/.test(mihpayid) || !Number.isSafeInteger(paid) ||
      !Number.isSafeInteger(params.restaurantAmountPaise) ||
      params.restaurantAmountPaise <= 0 || paid < params.restaurantAmountPaise) {
    return { enabled, triggered: false, ok: false, error: "Invalid child MID, PayU ID or captured amount." };
  }

  const { splitRequest } = buildPayuPaymentSplitRequest({
    childMerchantKey: childKey,
    orderCode: params.orderCode,
    restaurantAmountPaise: params.restaurantAmountPaise,
    platformAmountPaise: paid - params.restaurantAmountPaise,
  });
  const ref = splitRequest.splitInfo[childKey].aggregatorSubTxnId;
  const release = buildPayuReleaseSettlementPayload({ key, salt, mihpayid, childMid });
  const command = "payment_split";
  const var1 = JSON.stringify({ type: "absolute", payuId: mihpayid, splitInfo: splitRequest.splitInfo });
  const hash = crypto.createHash("sha512").update([key, command, var1, salt].join("|")).digest("hex");

  async function post(url: string, form: Record<string, string>) {
    const response = await fetch(url, {
      method: "POST", redirect: "error",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error("PayU HTTP failure");
    return await response.json();
  }

  let stage = "payment_split";
  try {
    const split = await post(release.url.replace("postservice?", "postservice.php?"), { key, command, var1, hash });
    const segment = split?.splitSegments?.[0];
    if (split.status !== 1 || split.splitStatus !== "success" ||
        !Array.isArray(split.splitSegments) || split.splitSegments.length !== 1 ||
        segment?.merchantKey !== childKey || segment.txnId !== ref ||
        rupeesToPaise(String(segment.amount)) !== params.restaurantAmountPaise) {
      throw new Error("Unconfirmed split");
    }
    stage = "release_settlement";
    const result = await post(release.url, release.form);
    const accepted = (result.status === 0 && result.msg === "Release request is accepted") ||
      (result.status === 1 && result.msg === "Release request is already accepted");
    if (!accepted) throw new Error("Unconfirmed release");
    return { enabled, triggered: true, ok: true, ref,
      response: { stage, status: result.status, accepted: true } };
  } catch {
    // Never store raw gateway responses or retry an uncertain transfer as manual.
    return { enabled, triggered: true, ok: false,
      response: { stage, attempted_ref: ref, review_required: true } };
  }
}

export function getPayuChildMid(key: string): string | null {
  try {
    const mid = JSON.parse(process.env.PAYU_CHILD_MIDS ?? "{}")?.[key.trim()];
    return typeof mid === "string" && /^[1-9]\d*$/.test(mid) ? mid : null;
  } catch {
    return null;
  }
}
