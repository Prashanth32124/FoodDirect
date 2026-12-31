import crypto from "node:crypto";
import { paiseToRupees } from "@/lib/money";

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

/**
 * Defaults strictly to false until PayU activates Split Settlements on the merchant MID.
 */
export function isPayuSplitEnabled(): boolean {
  return process.env.PAYU_SPLIT_ENABLED?.trim().toLowerCase() === "true";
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
  if (!childKey) {
    throw new Error("childMerchantKey is required for PayU payment_split.");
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
 * Builds PayU `release_payment` (Split Settlement release) POST payload & SHA-512 hash.
 * Hash formula: sha512(key|command|var1|SALT)
 */
export function buildPayuReleaseSettlementPayload(params: {
  key: string;
  salt: string;
  mihpayid: string;
  splitTxnid: string;
  amountPaise: number;
  mode?: "live" | "test";
}): PayuReleaseSettlementPayload {
  const key = params.key.trim();
  const salt = params.salt.trim();
  const command = "release_payment";
  const var1 = params.mihpayid.trim();
  const mode = params.mode ?? (process.env.PAYU_MODE === "test" ? "test" : "live");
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
      var2: params.splitTxnid.trim(),
      var3: paiseToRupees(params.amountPaise),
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
 * Executes PayU Split release ONLY when PAYU_SPLIT_ENABLED=true AND the restaurant
 * is configured for `settlement_mode === "payu_split"` with a child merchant key & mihpayid.
 */
export async function triggerPayuSplitReleaseIfEnabled(params: {
  orderCode: string;
  settlementMode: string | null | undefined;
  childMerchantKey: string | null | undefined;
  mihpayid: string | null | undefined;
  restaurantAmountPaise: number;
}): Promise<PayuSplitReleaseResult> {
  if (!isPayuSplitEnabled()) {
    return { enabled: false, triggered: false, ok: true };
  }
  if (params.settlementMode !== "payu_split") {
    return { enabled: true, triggered: false, ok: true };
  }
  const childKey = params.childMerchantKey?.trim();
  const mihpayid = params.mihpayid?.trim();
  const key = process.env.PAYU_MERCHANT_KEY?.trim();
  const salt = process.env.PAYU_MERCHANT_SALT?.trim();
  if (!childKey || !mihpayid || !key || !salt) {
    return {
      enabled: true,
      triggered: false,
      ok: false,
      error: "Missing PayU split credentials or mihpayid.",
    };
  }

  const splitTxnid = `${params.orderCode}_REST`;
  const payload = buildPayuReleaseSettlementPayload({
    key,
    salt,
    mihpayid,
    splitTxnid,
    amountPaise: params.restaurantAmountPaise,
  });

  try {
    const res = await fetch(payload.url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(payload.form).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { raw: text.slice(0, 300), http_status: res.status };
    }
    return {
      enabled: true,
      triggered: true,
      ok: res.ok && parsed.status === 1,
      ref: splitTxnid,
      response: parsed,
    };
  } catch (err) {
    return {
      enabled: true,
      triggered: true,
      ok: false,
      ref: splitTxnid,
      error: err instanceof Error ? err.message : "PayU split release failed.",
    };
  }
}
