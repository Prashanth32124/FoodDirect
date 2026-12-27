import type { HandoverMode, OrderStatus } from "@/types/database";

export const DEADLOCK_WAIT_MS = 3 * 60_000;

export interface OtpGateOrderLike {
  customer_id: string;
  status: OrderStatus | string;
  handover_mode?: HandoverMode | string | null;
  otp_unlocked_at?: string | null;
}

/**
 * STRICT SECURITY RULE:
 * The backend MUST withhold `delivery_otp` from all customer order API responses,
 * realtime sockets, and push notifications until the customer completes:
 * - Path 1 (`ALL_ITEMS_CONFIRMED` via single-tick confirmation), OR
 * - Path 2 (`DOORSTEP_ISSUE_OTP` after driver uploads the open-bag dispute photo).
 *
 * `otp_unlocked_at` is strictly server-set when either path finishes unlocking.
 */
export function canRevealDeliveryOtpToCustomer(
  order: OtpGateOrderLike,
  userId: string
): boolean {
  if (!order || order.customer_id !== userId) return false;
  if (order.status !== "OUT_FOR_DELIVERY") return false;
  if (!order.otp_unlocked_at) return false;
  return (
    order.handover_mode === "ALL_ITEMS_CONFIRMED" ||
    order.handover_mode === "DOORSTEP_ISSUE_OTP"
  );
}

export function getDeadlockDeadlineIso(
  driverArrivedAt: string | null | undefined,
  handoverCapturedAt?: string | null | undefined
): string | null {
  const baseIso = driverArrivedAt ?? handoverCapturedAt ?? null;
  if (!baseIso) return null;
  const baseMs = Date.parse(baseIso);
  if (!Number.isFinite(baseMs)) return null;
  return new Date(baseMs + DEADLOCK_WAIT_MS).toISOString();
}
