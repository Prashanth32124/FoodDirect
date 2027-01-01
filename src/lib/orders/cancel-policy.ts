import "server-only";

import { formatINR } from "@/lib/money";
import type { OrderStatus } from "@/types/database";

export type CancelPolicyStage = "STAGE_1_FREE" | "STAGE_2_PENALTY" | "LOCKED";

export const FREE_CANCEL_GRACE_MS = 60_000;
export const DELAY_PROTECTION_CANCEL_MS = 90 * 60_000;

export interface CancelPolicy {
  can_cancel: boolean;
  stage: CancelPolicyStage;
  estimated_refund_paise: number;
  cancellation_fee_paise: number;
  driver_travel_comp_paise: number;
  restaurant_food_retained_paise: number;
  free_window_reason?: string | null;
  delay_90m_unlocked?: boolean;
  summary: string;
}

export interface CancelPolicyOrderInput {
  status: OrderStatus;
  driver_id: string | null;
  food_base_paise?: number | null;
  food_subtotal_paise: number;
  delivery_base_paise?: number | null;
  delivery_fee_paise: number;
  wallet_used_paise: number;
  total_paise: number;
  created_at?: string | null;
  accepted_at?: string | null;
}

const ACTIVE_DELAY_ELIGIBLE_STATUSES: ReadonlySet<OrderStatus> = new Set([
  "PAID_ESCROW",
  "CONFIRMED",
  "DRIVER_ASSIGNED",
  "DRIVER_AT_RESTAURANT",
  "QR_SCANNED_PAID",
  "OUT_FOR_DELIVERY",
]);

/**
 * Computes the authoritative server-side cancellation policy using pure integer paise.
 * Enforces:
 * 1. Free cancel window before restaurant accepts OR within 60 seconds of placing order.
 * 2. Exact post-acceptance fee calculation (up to 100% of order value).
 * 3. 90-minute delay protection: unlocks 100% penalty-free cancel/refund.
 */
export function computeCancelPolicy(
  order: CancelPolicyOrderInput,
  nowMs: number = Date.now()
): CancelPolicy {
  const foodBasePaise =
    typeof order.food_base_paise === "number" && order.food_base_paise > 0
      ? order.food_base_paise
      : order.food_subtotal_paise;
  const deliveryBasePaise =
    typeof order.delivery_base_paise === "number"
      ? order.delivery_base_paise
      : order.delivery_fee_paise;

  const createdMs = order.created_at ? Date.parse(order.created_at) : Number.NaN;
  const elapsedMs = Number.isFinite(createdMs) ? Math.max(0, nowMs - createdMs) : 0;

  // Rule 5: 90-minute delay protection unlocks 100% penalty-free cancel/refund
  if (
    ACTIVE_DELAY_ELIGIBLE_STATUSES.has(order.status) &&
    Number.isFinite(createdMs) &&
    elapsedMs >= DELAY_PROTECTION_CANCEL_MS
  ) {
    return {
      can_cancel: true,
      stage: "STAGE_1_FREE",
      estimated_refund_paise: order.total_paise,
      cancellation_fee_paise: 0,
      driver_travel_comp_paise: 0,
      restaurant_food_retained_paise: 0,
      free_window_reason: "DELAY_90M_PROTECTION",
      delay_90m_unlocked: true,
      summary: `Your order has been delayed past 90 minutes. You are eligible for a 100% penalty-free cancellation and full refund (${formatINR(order.total_paise)}).`,
    };
  }

  // Rule 1: Within 60-second grace window after placing order (when no driver assigned)
  if (
    order.status === "CONFIRMED" &&
    order.driver_id === null &&
    order.accepted_at &&
    Number.isFinite(createdMs) &&
    elapsedMs <= FREE_CANCEL_GRACE_MS
  ) {
    return {
      can_cancel: true,
      stage: "STAGE_1_FREE",
      estimated_refund_paise: order.total_paise,
      cancellation_fee_paise: 0,
      driver_travel_comp_paise: 0,
      restaurant_food_retained_paise: 0,
      free_window_reason: "WITHIN_60S_WINDOW",
      delay_90m_unlocked: false,
      summary: `Free cancellation within the 60-second grace window. 100% (${formatINR(order.total_paise)}) will be refunded with ₹0 fee.`,
    };
  }

  switch (order.status) {
    case "CREATED":
      return {
        can_cancel: true,
        stage: "STAGE_1_FREE",
        estimated_refund_paise: order.wallet_used_paise,
        cancellation_fee_paise: 0,
        driver_travel_comp_paise: 0,
        restaurant_food_retained_paise: 0,
        free_window_reason: "PRE_PAYMENT",
        delay_90m_unlocked: false,
        summary:
          order.wallet_used_paise > 0
            ? `Free cancellation. Your held refund credits (${formatINR(order.wallet_used_paise)}) will be released immediately.`
            : "Free cancellation. No payment has been captured yet.",
      };

    case "PAID_ESCROW":
      return {
        can_cancel: true,
        stage: "STAGE_1_FREE",
        estimated_refund_paise: order.total_paise,
        cancellation_fee_paise: 0,
        driver_travel_comp_paise: 0,
        restaurant_food_retained_paise: 0,
        free_window_reason: "BEFORE_RESTAURANT_ACCEPT",
        delay_90m_unlocked: false,
        summary: `Free cancellation before restaurant confirmation. 100% (${formatINR(order.total_paise)}) will be refunded instantly (₹0 cancellation fee).`,
      };

    case "CONFIRMED":
      if (order.driver_id === null) {
        const feePaise = Math.max(0, order.total_paise - order.delivery_fee_paise);
        return {
          can_cancel: true,
          stage: "STAGE_2_PENALTY",
          estimated_refund_paise: order.delivery_fee_paise,
          cancellation_fee_paise: feePaise,
          driver_travel_comp_paise: 0,
          restaurant_food_retained_paise: foodBasePaise,
          delay_90m_unlocked: false,
          summary: `Restaurant has already accepted your order. Cancellation fee: ${formatINR(feePaise)} (covers freshly prepared food). Unused delivery fee (${formatINR(order.delivery_fee_paise)}) will be refunded.`,
        };
      }
      return {
        can_cancel: true,
        stage: "STAGE_2_PENALTY",
        estimated_refund_paise: 0,
        cancellation_fee_paise: order.total_paise,
        driver_travel_comp_paise: deliveryBasePaise,
        restaurant_food_retained_paise: foodBasePaise,
        delay_90m_unlocked: false,
        summary: `Restaurant is preparing your order and a delivery partner is on the way. Cancellation fee: ${formatINR(order.total_paise)} (100% of order value — protects food prep and driver travel).`,
      };

    case "DRIVER_ASSIGNED":
    case "DRIVER_AT_RESTAURANT":
      return {
        can_cancel: true,
        stage: "STAGE_2_PENALTY",
        estimated_refund_paise: 0,
        cancellation_fee_paise: order.total_paise,
        driver_travel_comp_paise: deliveryBasePaise,
        restaurant_food_retained_paise: foodBasePaise,
        delay_90m_unlocked: false,
        summary: `Restaurant is preparing your order and a delivery partner is already on the way. Cancellation fee: ${formatINR(order.total_paise)} (100% of order value — food total ${formatINR(foodBasePaise)} protects restaurant and ${formatINR(deliveryBasePaise)} compensates driver travel).`,
      };

    case "QR_SCANNED_PAID":
    case "OUT_FOR_DELIVERY":
    case "DELIVERED":
      return {
        can_cancel: false,
        stage: "LOCKED",
        estimated_refund_paise: 0,
        cancellation_fee_paise: order.total_paise,
        driver_travel_comp_paise: 0,
        restaurant_food_retained_paise: 0,
        delay_90m_unlocked: false,
        summary: "Order cannot be cancelled after counter QR pickup verification.",
      };

    case "CANCELLED_FREE":
    case "CANCELLED_POST_ACCEPT":
      return {
        can_cancel: false,
        stage: "LOCKED",
        estimated_refund_paise: 0,
        cancellation_fee_paise: 0,
        driver_travel_comp_paise: 0,
        restaurant_food_retained_paise: 0,
        delay_90m_unlocked: false,
        summary: "This order has already been cancelled.",
      };
  }
}
