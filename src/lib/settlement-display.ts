import { formatINR } from "@/lib/money";

export type EffectiveSettlementMode = "ledger_manual" | "payu_split";

export interface RestaurantSettlementConfigInput {
  settlement_mode?: string | null;
  payu_child_merchant_key?: string | null;
  has_payu_child_merchant_key?: boolean | null;
  payout_upi_id?: string | null;
  payout_bank_last4?: string | null;
  payout_ifsc?: string | null;
  payout_account_holder?: string | null;
}

export interface SettlementStatusCopyInput extends RestaurantSettlementConfigInput {
  order_status?: string | null;
  qr_scanned_at?: string | null;
  payu_split_ref?: string | null;
  restaurant_status?: string | null;
  settlement_utr?: string | null;
  settled_at?: string | null;
  payout_status?: string | null;
  amount_paise?: number | null;
  restaurant_name?: string | null;
}

const POST_SCAN_ORDER_STATUSES = new Set([
  "QR_SCANNED_PAID",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
]);

const POST_SCAN_SPLIT_STATUSES = new Set([
  "RELEASED_ON_QR_SCAN",
  "PAYU_RELEASE_REQUESTED",
  "SETTLED",
]);

const SETTLED_PAYOUT_STATUSES = new Set(["SUCCESS", "MANUAL_PAID"]);

/**
 * Resolves the effective settlement mode for a restaurant.
 * Returns "payu_split" ONLY when explicitly configured as payu_split AND a
 * verified child merchant key is present. Otherwise ALWAYS returns "ledger_manual".
 */
export function resolveEffectiveSettlementMode(
  input?: RestaurantSettlementConfigInput | null
): EffectiveSettlementMode {
  if (!input || input.settlement_mode !== "payu_split") {
    return "ledger_manual";
  }

  const hasChildKey =
    input.has_payu_child_merchant_key === true ||
    (input.has_payu_child_merchant_key === undefined &&
      Boolean(input.payu_child_merchant_key?.trim()));

  return hasChildKey ? "payu_split" : "ledger_manual";
}

/**
 * True ONLY when a restaurant's effective settlement mode is "payu_split" AND
 * a non-empty PayU split reference (`payu_split_ref`) has been recorded.
 */
export function isPayuSplitReleaseConfirmed(
  input?: SettlementStatusCopyInput | null
): boolean {
  if (!input) return false;
  return (
    resolveEffectiveSettlementMode(input) === "payu_split" &&
    Boolean(input.payu_split_ref?.trim())
  );
}

/**
 * Formats a safe human-readable payout destination label using saved UPI ID
 * or masked bank last-4 + IFSC.
 */
export function formatPayoutDestination(
  input?: RestaurantSettlementConfigInput | null
): string {
  const upi = input?.payout_upi_id?.trim();
  if (upi) {
    return `UPI ${upi}`;
  }
  const last4 = input?.payout_bank_last4?.trim();
  if (last4) {
    const ifsc = input?.payout_ifsc?.trim().toUpperCase();
    return ifsc ? `Bank XXXX${last4} (${ifsc})` : `Bank XXXX${last4}`;
  }
  return "saved payout UPI / bank details";
}

/**
 * Determines whether the pickup QR has already been scanned or the restaurant
 * settlement has already been released/paid, across order, split, and payout states.
 */
export function isQrAlreadyScannedOrPaid(params: {
  orderStatus?: string | null;
  qrScannedAt?: string | null;
  splitStatus?: string | null;
  payoutStatus?: string | null;
}): boolean {
  const orderStatus = params.orderStatus?.trim().toUpperCase() ?? "";
  const splitStatus = params.splitStatus?.trim().toUpperCase() ?? "";
  const payoutStatus = params.payoutStatus?.trim().toUpperCase() ?? "";

  if (POST_SCAN_ORDER_STATUSES.has(orderStatus)) return true;
  if (POST_SCAN_SPLIT_STATUSES.has(splitStatus)) return true;
  if (SETTLED_PAYOUT_STATUSES.has(payoutStatus)) return true;
  if (Boolean(params.qrScannedAt?.trim())) return true;
  return false;
}

export interface PreScanSettlementCopy {
  effectiveMode: EffectiveSettlementMode;
  modeLabel: string;
  destination: string;
  driverSubtitle: string;
  driverCtaLabel: string;
  merchantQrHint: string;
  standeeBadge: string;
  standeeHeading: string;
  standeeStep3: string;
}

export function getPreScanSettlementCopy(
  input?: RestaurantSettlementConfigInput & { amount_paise?: number | null }
): PreScanSettlementCopy {
  const effectiveMode = resolveEffectiveSettlementMode(input);
  const destination = formatPayoutDestination(input);
  const hasAmount =
    typeof input?.amount_paise === "number" &&
    Number.isFinite(input.amount_paise) &&
    input.amount_paise > 0;
  const amountText = hasAmount ? formatINR(Math.trunc(input!.amount_paise!)) : null;

  if (effectiveMode === "payu_split") {
    return {
      effectiveMode,
      modeLabel: "PayU Split Settlement",
      destination,
      driverSubtitle: `Verifies pickup and requests PayU Split settlement for ${amountText ?? "the food subtotal"} (split ref recorded after scan).`,
      driverCtaLabel: amountText ? `Scan Pickup QR (${amountText})` : "Scan Pickup QR",
      merchantQrHint:
        "Driver scans at pickup to verify handover and request PayU Split settlement (tracked by split ref / UTR).",
      standeeBadge: "0% Commission • PayU Split Pickup QR",
      standeeHeading: "How Pickup Verification & PayU Split Works",
      standeeStep3:
        "Exact dine-in food subtotal requests PayU Split release upon verified scan (tracked by split ref and UTR in /admin/finance).",
    };
  }

  return {
    effectiveMode: "ledger_manual",
    modeLabel: "Ledger Manual (UTR)",
    destination,
    driverSubtitle: `Verifies pickup and queues ${amountText ?? "the food subtotal"} for manual settlement in /admin/finance to ${destination} (UTR pending).`,
    driverCtaLabel: amountText ? `Scan Pickup QR (${amountText})` : "Scan Pickup QR",
    merchantQrHint: `Driver scans at pickup to verify handover and queue manual settlement to ${destination} (UTR pending in /admin/finance).`,
    standeeBadge: "0% Commission • Verified Pickup QR",
    standeeHeading: "How Pickup Verification & Settlement Works",
    standeeStep3: `Exact dine-in food subtotal is queued for manual settlement in /admin/finance to your ${destination} (UTR recorded on payout).`,
  };
}

export interface SettlementStatusCopy {
  effectiveMode: EffectiveSettlementMode;
  isSplitReleaseConfirmed: boolean;
  destination: string;
  badgeLabel: string;
  headline: string;
  detail: string;
  refLabel: string | null;
  isPendingUtr: boolean;
}

export function getSettlementStatusCopy(
  input: SettlementStatusCopyInput
): SettlementStatusCopy {
  const effectiveMode = resolveEffectiveSettlementMode(input);
  const destination = formatPayoutDestination(input);
  const splitReleaseConfirmed = isPayuSplitReleaseConfirmed(input);
  const restaurantStatus = input.restaurant_status?.trim().toUpperCase() ?? "";
  const payoutStatus = input.payout_status?.trim().toUpperCase() ?? "";
  const utr = input.settlement_utr?.trim() || null;
  const splitRef = input.payu_split_ref?.trim() || null;

  if (
    restaurantStatus === "SETTLED" ||
    payoutStatus === "MANUAL_PAID" ||
    payoutStatus === "SUCCESS"
  ) {
    return {
      effectiveMode,
      isSplitReleaseConfirmed: splitReleaseConfirmed,
      destination,
      badgeLabel: "Settled",
      headline: "Settlement Recorded",
      detail: `Settled to ${destination}${utr ? ` (UTR: ${utr})` : ""}.`,
      refLabel: utr ? `UTR: ${utr}` : null,
      isPendingUtr: false,
    };
  }

  if (restaurantStatus === "REFUNDED_REVERSED") {
    return {
      effectiveMode,
      isSplitReleaseConfirmed: false,
      destination,
      badgeLabel: "Refunded / Reversed",
      headline: "Settlement Reversed",
      detail: "Order was refunded/reversed; no restaurant payout due.",
      refLabel: null,
      isPendingUtr: false,
    };
  }

  const alreadyScanned = isQrAlreadyScannedOrPaid({
    orderStatus: input.order_status,
    qrScannedAt: input.qr_scanned_at,
    splitStatus: restaurantStatus,
    payoutStatus,
  });

  if (restaurantStatus === "HELD_PENDING_PICKUP" && !alreadyScanned) {
    return {
      effectiveMode,
      isSplitReleaseConfirmed: false,
      destination,
      badgeLabel: "Held Pending Pickup",
      headline: "Awaiting Pickup QR Scan",
      detail: "Held until the assigned rider scans the restaurant's pickup QR.",
      refLabel: null,
      isPendingUtr: false,
    };
  }

  if (restaurantStatus === "PAYU_RELEASE_REQUESTED" && !splitRef) {
    return {
      effectiveMode, isSplitReleaseConfirmed: false, destination,
      badgeLabel: "PayU verification required", headline: "Check PayU status",
      detail: "Release unconfirmed. Check the parent transaction in PayU before moving funds.",
      refLabel: null, isPendingUtr: false,
    };
  }

  if (splitReleaseConfirmed && splitRef) {
    return {
      effectiveMode,
      isSplitReleaseConfirmed: true,
      destination,
      badgeLabel: "PayU Split Release Requested",
      headline: "PayU Split Release Requested",
      detail: `PayU split release requested (Split Ref: ${splitRef}).`,
      refLabel: `Split Ref: ${splitRef}`,
      isPendingUtr: false,
    };
  }

  return {
    effectiveMode,
    isSplitReleaseConfirmed: false,
    destination,
    badgeLabel: "Queued for Manual Settlement",
    headline: "QR Verified — Queued for Manual Settlement",
    detail: `Queued for manual settlement in /admin/finance to ${destination} (UTR pending).`,
    refLabel: "UTR pending",
    isPendingUtr: true,
  };
}
