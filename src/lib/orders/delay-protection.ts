import "server-only";

import { haversineDistanceMeters } from "@/lib/geo";
import { DELAY_PROTECTION_CANCEL_MS } from "@/lib/orders/cancel-policy";
import { broadcastOrderEvent } from "@/lib/orders/driver-arrival";
import { createAdminClient } from "@/lib/supabase/admin";

export const NO_MOVEMENT_REASSIGN_MS = 15 * 60_000;
const STILL_AWAY_METERS = 300;

interface AssignedOrderCandidate {
  id: string;
  order_code: string;
  customer_id: string;
  restaurant_id: string;
  driver_id: string | null;
  status: string;
  driver_assigned_at?: string | null;
  updated_at?: string | null;
}

export interface ReassignStaleResult {
  reassigned_order_ids: string[];
}

/**
 * Rule 5 (Delay & No-Movement Protection):
 * Auto-reassigns a driver if the order stays in `DRIVER_ASSIGNED` with no
 * movement toward the restaurant for >15 minutes (GPS stale/missing or still >300m away).
 */
export async function checkAndReassignStaleDriver(
  admin: ReturnType<typeof createAdminClient>,
  options?: { orderId?: string; nowMs?: number }
): Promise<ReassignStaleResult> {
  const nowMs = options?.nowMs ?? Date.now();
  const cutoffIso = new Date(nowMs - NO_MOVEMENT_REASSIGN_MS).toISOString();
  const reassigned: string[] = [];

  try {
    let query = admin
      .from("orders")
      .select(
        "id, order_code, customer_id, restaurant_id, driver_id, status, driver_assigned_at, updated_at"
      )
      .eq("status", "DRIVER_ASSIGNED");

    if (options?.orderId) {
      query = query.eq("id", options.orderId);
    }

    const { data, error } = await query;
    if (error || !Array.isArray(data) || data.length === 0) {
      return { reassigned_order_ids: [] };
    }

    const candidates = (data as AssignedOrderCandidate[]).filter((order) => {
      if (!order.driver_id) return false;
      const assignedIso = order.driver_assigned_at ?? order.updated_at ?? null;
      if (!assignedIso) return false;
      const assignedMs = Date.parse(assignedIso);
      return Number.isFinite(assignedMs) && assignedMs < Date.parse(cutoffIso);
    });

    for (const order of candidates) {
      if (!order.driver_id) continue;

      let shouldReassign = true;

      const [{ data: profile }, { data: restaurant }] = await Promise.all([
        admin
          .from("driver_profiles")
          .select("current_lat, current_lng, location_updated_at, last_ping_at")
          .eq("user_id", order.driver_id)
          .maybeSingle(),
        admin
          .from("restaurants")
          .select("lat, lng")
          .eq("id", order.restaurant_id)
          .maybeSingle(),
      ]);

      if (
        profile &&
        restaurant &&
        typeof profile.current_lat === "number" &&
        typeof profile.current_lng === "number" &&
        typeof restaurant.lat === "number" &&
        typeof restaurant.lng === "number"
      ) {
        const lastPingIso =
          (profile.location_updated_at as string | null) ??
          (profile.last_ping_at as string | null) ??
          null;
        const lastPingMs = lastPingIso ? Date.parse(lastPingIso) : Number.NaN;
        const isFreshPing =
          Number.isFinite(lastPingMs) &&
          nowMs - lastPingMs < NO_MOVEMENT_REASSIGN_MS;
        const distToRest = haversineDistanceMeters(
          profile.current_lat,
          profile.current_lng,
          restaurant.lat,
          restaurant.lng
        );

        // If driver recently pinged and is already near the restaurant, keep them assigned
        if (isFreshPing && distToRest <= STILL_AWAY_METERS) {
          shouldReassign = false;
        }
      }

      if (!shouldReassign) continue;

      const { data: updated, error: updateErr } = await admin
        .from("orders")
        .update({
          driver_id: null,
          driver_assigned_at: null,
          status: "CONFIRMED",
        })
        .eq("id", order.id)
        .eq("status", "DRIVER_ASSIGNED")
        .eq("driver_id", order.driver_id)
        .select("id")
        .maybeSingle();

      if (!updateErr && updated) {
        reassigned.push(order.id);
        await admin
          .from("support_tickets")
          .insert({
            order_id: order.id,
            user_id: order.customer_id,
            reporter_role: "admin",
            category: "LIVE_DELAY",
            priority: 2,
            status: "OPEN",
            summary: `Auto-reassigned driver on ${order.order_code} after 15+ minutes without movement toward restaurant.`,
            metadata_json: {
              previous_driver_id: order.driver_id,
              reason: "NO_MOVEMENT_15M",
            },
          })
          .then(
            () => undefined,
            () => undefined
          );
      }
    }
  } catch (err) {
    console.warn(
      "[FoodDirect][DelayProtection] skipped:",
      err instanceof Error ? err.message : String(err)
    );
  }

  return { reassigned_order_ids: reassigned };
}

const DELAY_ACTIVE_STATUSES = [
  "PAID_ESCROW",
  "CONFIRMED",
  "DRIVER_ASSIGNED",
  "DRIVER_AT_RESTAURANT",
  "QR_SCANNED_PAID",
  "OUT_FOR_DELIVERY",
] as const;

export interface FlagDelayed90mResult {
  flagged_order_ids: string[];
}

/**
 * Rule 5 (90-Minute Delay Threshold):
 * Finds active pre-delivery orders older than 90 minutes, idempotently logs a
 * Priority 1 LIVE_DELAY support ticket noting that 100% penalty-free cancel is
 * unlocked, and emits a realtime `delay_90m_unlocked` broadcast.
 */
export async function flagOrdersExceeding90MinDelay(
  admin: ReturnType<typeof createAdminClient>,
  options?: { orderId?: string; nowMs?: number }
): Promise<FlagDelayed90mResult> {
  const nowMs = options?.nowMs ?? Date.now();
  const flagged: string[] = [];

  try {
    let query = admin
      .from("orders")
      .select("id, order_code, customer_id, status, created_at")
      .in("status", [...DELAY_ACTIVE_STATUSES]);

    if (options?.orderId) {
      query = query.eq("id", options.orderId);
    }

    const { data, error } = await query;
    if (error || !Array.isArray(data) || data.length === 0) {
      return { flagged_order_ids: [] };
    }

    const overdue = (
      data as Array<{
        id: string;
        order_code: string;
        customer_id: string;
        status: string;
        created_at: string;
      }>
    ).filter((order) => {
      const createdMs = Date.parse(order.created_at);
      return (
        Number.isFinite(createdMs) &&
        nowMs - createdMs >= DELAY_PROTECTION_CANCEL_MS
      );
    });

    for (const order of overdue) {
      const { data: existing } = await admin
        .from("support_tickets")
        .select("id, metadata_json")
        .eq("order_id", order.id)
        .eq("category", "LIVE_DELAY")
        .in("status", ["OPEN", "IN_PROGRESS"])
        .limit(10);

      const alreadyFlagged = (
        (existing ?? []) as Array<{ metadata_json?: Record<string, unknown> | null }>
      ).some((row) => row.metadata_json?.reason === "DELAY_OVER_90_MINS");

      if (alreadyFlagged) {
        continue;
      }

      const elapsedMins = Math.round(
        (nowMs - Date.parse(order.created_at)) / 60_000
      );

      await admin
        .from("support_tickets")
        .insert({
          order_id: order.id,
          user_id: order.customer_id,
          reporter_role: "admin",
          category: "LIVE_DELAY",
          priority: 1,
          status: "OPEN",
          summary: `Priority 1 Delay Protection on ${order.order_code}: ${elapsedMins} mins elapsed — 100% penalty-free cancellation unlocked.`,
          metadata_json: {
            reason: "DELAY_OVER_90_MINS",
            elapsed_mins: elapsedMins,
            penalty_free_cancel_unlocked: true,
          },
        })
        .then(
          () => undefined,
          () => undefined
        );

      await broadcastOrderEvent(admin, order.id, "delay_90m_unlocked", {
        order_id: order.id,
        order_code: order.order_code,
        elapsed_mins: elapsedMins,
        penalty_free_cancel_unlocked: true,
      });

      flagged.push(order.id);
    }
  } catch (err) {
    console.warn(
      "[FoodDirect][Delay90m] skipped:",
      err instanceof Error ? err.message : String(err)
    );
  }

  return { flagged_order_ids: flagged };
}
