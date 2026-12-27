import type { OrderStatus } from "@/types/database";

export const LIVE_TRACKING_STATUSES: ReadonlySet<OrderStatus> = new Set([
  "DRIVER_ASSIGNED",
  "DRIVER_AT_RESTAURANT",
  "QR_SCANNED_PAID",
  "OUT_FOR_DELIVERY",
]);

export const ACTIVE_BANNER_STATUSES: ReadonlySet<OrderStatus> = new Set([
  "PAID_ESCROW",
  "CONFIRMED",
  "DRIVER_ASSIGNED",
  "DRIVER_AT_RESTAURANT",
  "QR_SCANNED_PAID",
  "OUT_FOR_DELIVERY",
]);

/**
 * Privacy gate: customer name & phone are exposed ONLY to the assigned driver
 * while the order is strictly in OUT_FOR_DELIVERY.
 */
export function canExposeCustomerContactToDriver(
  status: OrderStatus,
  isAssignedDriver: boolean
): boolean {
  return isAssignedDriver && status === "OUT_FOR_DELIVERY";
}

/**
 * Privacy gate: driver name & phone are exposed ONLY to the owning customer
 * while the order is in DRIVER_ASSIGNED, DRIVER_AT_RESTAURANT, QR_SCANNED_PAID,
 * or OUT_FOR_DELIVERY (strictly null after DELIVERED or cancellation).
 */
export function canExposeDriverContactToCustomer(
  status: OrderStatus,
  isOwningCustomer: boolean,
  hasDriver: boolean
): boolean {
  return isOwningCustomer && hasDriver && LIVE_TRACKING_STATUSES.has(status);
}

/**
 * Sanitizes a phone number into a safe `tel:` URI or returns null if invalid.
 */
export function sanitizeTelHref(
  phone: string | null | undefined
): string | null {
  if (!phone) return null;
  const cleaned = phone.replace(/[^\d+]/g, "");
  const digitCount = cleaned.replace(/\D/g, "").length;
  if (digitCount < 7) return null;
  return `tel:${cleaned}`;
}
