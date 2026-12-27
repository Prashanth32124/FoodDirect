import "server-only";

import {
  notifyCustomerDriverArrived,
  scheduleNonBlocking,
} from "@/lib/push-notifications";
import { createAdminClient } from "@/lib/supabase/admin";

export function getMaxHandoverDistanceMeters(): number {
  const parsed = Number(process.env.MAX_HANDOVER_DISTANCE_METERS ?? "50");
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 50;
}

export const ARRIVAL_GEOFENCE_METERS = 50;
export const MAX_HANDOVER_ACCURACY_BUFFER_METERS = 35;

/**
 * Computes the effective doorstep handover geofence radius:
 * `effectiveLimit = 50 + Math.min(Math.max(accuracy_meters || 0, 0), 35)` (max 85m total).
 */
export function computeEffectiveHandoverLimitMeters(
  accuracyMeters?: number | null
): number {
  const base = getMaxHandoverDistanceMeters();
  const safeAccuracy =
    typeof accuracyMeters === "number" &&
    Number.isFinite(accuracyMeters) &&
    accuracyMeters > 0
      ? Math.round(accuracyMeters)
      : 0;
  return base + Math.min(safeAccuracy, MAX_HANDOVER_ACCURACY_BUFFER_METERS);
}

export interface MarkDriverArrivedResult {
  ok: boolean;
  newly_arrived: boolean;
  already_arrived: boolean;
  driver_arrived_at: string | null;
  error?: string;
}

/**
 * Safely emits an ephemeral private Realtime Broadcast on `order-gps:<orderId>`.
 * Defensively strips any `delivery_otp` / `otp_code` / `deliveryOtp` keys so OTPs
 * can NEVER leak through socket broadcasts.
 */
export async function broadcastOrderEvent(
  admin: ReturnType<typeof createAdminClient>,
  orderId: string,
  event: string,
  payload: Record<string, unknown>
): Promise<void> {
  if (typeof admin.channel !== "function") return;

  const sanitized: Record<string, unknown> = { ...payload };
  delete sanitized.delivery_otp;
  delete sanitized.deliveryOtp;
  delete sanitized.otp_code;
  delete sanitized.otpCode;

  const channel = admin.channel(`order-gps:${orderId}`, {
    config: { private: true },
  });
  try {
    await channel.httpSend(event, sanitized);
  } catch (err) {
    console.warn(`[FoodDirect][Realtime] ${event} broadcast failed:`, err);
  } finally {
    if (typeof admin.removeChannel === "function") {
      void admin.removeChannel(channel).catch(() => undefined);
    }
  }
}

/**
 * Atomically stamps `orders.driver_arrived_at = now()` ONLY if the order is
 * currently assigned to `driverId`, in `OUT_FOR_DELIVERY`, and
 * `driver_arrived_at IS NULL`.
 *
 * SECURITY: NEVER leaks `delivery_otp` in broadcasts or push notifications.
 */
export async function markDriverArrivedAtCustomer(params: {
  orderId: string;
  driverId: string;
  source: "manual" | "geofence";
  distanceMeters?: number;
}): Promise<MarkDriverArrivedResult> {
  const admin = createAdminClient();
  const nowIso = new Date().toISOString();

  const { data: stamped, error } = await admin
    .from("orders")
    .update({ driver_arrived_at: nowIso })
    .eq("id", params.orderId)
    .eq("driver_id", params.driverId)
    .eq("status", "OUT_FOR_DELIVERY")
    .is("driver_arrived_at", null)
    .select("id, order_code, customer_id, status, driver_arrived_at")
    .maybeSingle();

  if (error) {
    return {
      ok: false,
      newly_arrived: false,
      already_arrived: false,
      driver_arrived_at: null,
      error: error.message,
    };
  }

  if (!stamped) {
    return {
      ok: true,
      newly_arrived: false,
      already_arrived: true,
      driver_arrived_at: null,
    };
  }

  const arrivedAt =
    (stamped.driver_arrived_at as string | null | undefined) ?? nowIso;
  const orderCode = (stamped.order_code as string | undefined) ?? "";
  const customerId = (stamped.customer_id as string | undefined) ?? null;

  await broadcastOrderEvent(admin, params.orderId, "driver_arrived", {
    order_id: params.orderId,
    order_code: orderCode,
    status: stamped.status ?? "OUT_FOR_DELIVERY",
    driver_arrived_at: arrivedAt,
    source: params.source,
    ...(typeof params.distanceMeters === "number"
      ? { distance_meters: params.distanceMeters }
      : {}),
  });

  if (customerId) {
    scheduleNonBlocking(async () => {
      await notifyCustomerDriverArrived({
        orderId: params.orderId,
        orderCode,
        customerId,
      });
    });
  }

  return {
    ok: true,
    newly_arrived: true,
    already_arrived: false,
    driver_arrived_at: arrivedAt,
  };
}
