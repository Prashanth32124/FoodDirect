import "server-only";

import crypto from "node:crypto";
import { assertPositiveInt, paiseToRupees } from "@/lib/money";
import { getPaymentMode } from "@/lib/payments/provider";

const TRANSFER_ID_REGEX = /^[A-Za-z0-9_]{1,40}$/;
const REF_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/**
 * Formats a Cashfree Payouts V2-compliant transfer_id / idempotency_key:
 * `"payout_" + orderId.replace(/-/g, "")` (39 chars, strictly alphanumeric + underscore).
 */
export function formatOrderPayoutIdempotencyKey(orderId: string): string {
  const key = `payout_${orderId.replace(/-/g, "").toLowerCase()}`;
  if (!TRANSFER_ID_REGEX.test(key)) {
    throw new RangeError(`Invalid payout idempotency key generated: ${key}`);
  }
  return key;
}

/**
 * Formats a Cashfree Payouts V2-compliant transfer_id / idempotency_key for
 * Stage 2 post-accept cancellation restaurant food-prep compensation:
 * `"cancel_" + orderId.replace(/-/g, "")` (39 chars, strictly alphanumeric + underscore).
 */
export function formatCancelPayoutIdempotencyKey(orderId: string): string {
  const key = `cancel_${orderId.replace(/-/g, "").toLowerCase()}`;
  if (!TRANSFER_ID_REGEX.test(key)) {
    throw new RangeError(`Invalid cancel payout idempotency key generated: ${key}`);
  }
  return key;
}

export interface DisbursePayoutParams {
  beneficiaryId: string;
  amountPaise: number;
  idempotencyKey: string;
  orderCode: string;
  restaurantName: string;
}

export type DisbursePayoutResult =
  | {
      ok: true;
      pg_transfer_ref: string;
      status: "SUCCESS";
    }
  | {
      ok: false;
      error: string;
      status: "RETRY" | "FAILED";
    };

function generateMockUtr(): string {
  let suffix = "";
  for (let i = 0; i < 8; i += 1) {
    suffix += REF_ALPHABET[crypto.randomInt(0, REF_ALPHABET.length)];
  }
  return `MOCK_UTR_${suffix}`;
}

/**
 * Disburses an instant payout to a merchant beneficiary.
 * - mock mode: returns immediate deterministic success with MOCK_UTR_* reference
 * - sandbox / live mode: calls Cashfree Payouts V2 Standard Transfer API using
 *   server-only credentials and exact paiseToRupees(amountPaise) string (zero floats).
 */
export async function disburseInstantPayout(
  params: DisbursePayoutParams
): Promise<DisbursePayoutResult> {
  assertPositiveInt(params.amountPaise, "amountPaise");

  if (!params.beneficiaryId || params.beneficiaryId.trim().length === 0) {
    return {
      ok: false,
      error: "Merchant payout beneficiary ID is missing.",
      status: "FAILED",
    };
  }

  if (!TRANSFER_ID_REGEX.test(params.idempotencyKey)) {
    return {
      ok: false,
      error: "transfer_id must be 1–40 alphanumeric/underscore characters.",
      status: "FAILED",
    };
  }

  const mode = getPaymentMode();
  if (mode === "mock") {
    return {
      ok: true,
      pg_transfer_ref: generateMockUtr(),
      status: "SUCCESS",
    };
  }

  const payoutMode = (process.env.PAYOUT_MODE ?? "auto").trim().toLowerCase();
  const clientId = process.env.CASHFREE_PAYOUT_CLIENT_ID?.trim();
  const clientSecret = process.env.CASHFREE_PAYOUT_CLIENT_SECRET?.trim();
  if (payoutMode === "manual" || !clientId || !clientSecret) {
    return {
      ok: false,
      error:
        "Manual payout mode active — queued for UTR settlement in /admin/finance.",
      status: "RETRY",
    };
  }

  const baseUrl =
    mode === "live"
      ? "https://api.cashfree.com/payout"
      : "https://sandbox.cashfree.com/payout";

  try {
    const response = await fetch(`${baseUrl}/transfers`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-version": "2024-01-01",
        "x-client-id": clientId,
        "x-client-secret": clientSecret,
      },
      body: JSON.stringify({
        transfer_id: params.idempotencyKey,
        transfer_amount: paiseToRupees(params.amountPaise),
        transfer_mode: "upi",
        beneficiary_details: {
          beneficiary_id: params.beneficiaryId.trim(),
        },
        transfer_remarks: `Food Direct ${params.orderCode}`.slice(0, 70),
      }),
      signal: AbortSignal.timeout(10_000),
    });

    const rawText = await response.text().catch(() => "");
    if (!response.ok) {
      return {
        ok: false,
        error: `Cashfree payout failed (${response.status}): ${rawText.slice(0, 240)}`,
        status: "RETRY",
      };
    }

    let parsed: {
      cf_transfer_id?: string | number;
      transfer_utr?: string;
      reference_id?: string | number;
      status?: string;
    } = {};
    try {
      parsed = rawText ? (JSON.parse(rawText) as typeof parsed) : {};
    } catch {
      parsed = {};
    }

    const ref =
      parsed.transfer_utr ??
      (parsed.cf_transfer_id !== undefined
        ? String(parsed.cf_transfer_id)
        : undefined) ??
      (parsed.reference_id !== undefined
        ? String(parsed.reference_id)
        : undefined) ??
      params.idempotencyKey;

    return {
      ok: true,
      pg_transfer_ref: ref,
      status: "SUCCESS",
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `Payout network/timeout error: ${err.message}`
          : "Unknown payout network error",
      status: "RETRY",
    };
  }
}
