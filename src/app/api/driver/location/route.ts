import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { haversineDistanceMeters } from "@/lib/geo";
import {
  ARRIVAL_GEOFENCE_METERS,
  markDriverArrivedAtCustomer,
} from "@/lib/orders/driver-arrival";
import { checkRateLimit, rateLimitExceededResponse } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OrderStatus } from "@/types/database";

const LIVE_TRACKING_STATUSES: readonly OrderStatus[] = [
  "DRIVER_ASSIGNED",
  "DRIVER_AT_RESTAURANT",
  "QR_SCANNED_PAID",
  "OUT_FOR_DELIVERY",
];

const driverLocationSchema = z.object({
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  heading: z.number().finite().min(0).max(360).nullable().optional(),
  accuracy_meters: z.number().finite().min(0).max(50000).optional(),
});

export async function POST(request: Request) {
  try {
    const user = await requireRole(request, ["driver"]);

    const limit = checkRateLimit(`driver-loc:${user.id}`, {
      maxRequests: 30,
      windowMs: 60_000,
    });
    if (!limit.allowed) {
      return rateLimitExceededResponse(limit.retryAfterSeconds);
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body.", code: "INVALID_JSON" },
        { status: 400 }
      );
    }

    const parsed = driverLocationSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid GPS coordinates or heading.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const [{ data: profile }, { data: activeOrder }] = await Promise.all([
      admin
        .from("driver_profiles")
        .select("is_online")
        .eq("user_id", user.id)
        .maybeSingle(),
      admin
        .from("orders")
        .select(
          "id, order_code, customer_id, status, delivery_lat, delivery_lng, driver_arrived_at"
        )
        .eq("driver_id", user.id)
        .in("status", [...LIVE_TRACKING_STATUSES])
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    const isOnline = Boolean(profile?.is_online);
    if (!isOnline && !activeOrder) {
      return NextResponse.json(
        {
          error: "Go online or accept an active delivery before sharing GPS.",
          code: "DRIVER_OFFLINE",
        },
        { status: 409 }
      );
    }

    const nowIso = new Date().toISOString();
    const heading = parsed.data.heading ?? null;

    const { data: updated, error } = await admin
      .from("driver_profiles")
      .upsert(
        {
          user_id: user.id,
          current_lat: parsed.data.lat,
          current_lng: parsed.data.lng,
          current_heading: heading,
          location_updated_at: nowIso,
          last_ping_at: nowIso,
        },
        { onConflict: "user_id" }
      )
      .select(
        "user_id, current_lat, current_lng, current_heading, location_updated_at"
      )
      .single();

    if (error) {
      return NextResponse.json(
        { error: error.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const locationPayload = {
      lat: updated.current_lat as number,
      lng: updated.current_lng as number,
      heading:
        typeof updated.current_heading === "number"
          ? updated.current_heading
          : null,
      updated_at: (updated.location_updated_at as string | null) ?? nowIso,
    };

    // Emit ephemeral private HTTP Broadcast ONLY when actively assigned to a live order
    if (activeOrder && typeof admin.channel === "function") {
      const channel = admin.channel(`order-gps:${activeOrder.id as string}`, {
        config: { private: true },
      });
      try {
        await channel.httpSend("driver_location", {
          order_id: activeOrder.id,
          status: activeOrder.status,
          ...locationPayload,
        });
      } catch (err) {
        console.warn("[FoodDirect][Realtime] driver_location broadcast failed:", err);
      } finally {
        if (typeof admin.removeChannel === "function") {
          void admin.removeChannel(channel).catch(() => undefined);
        }
      }
    }

    let driverArrivedAt: string | null =
      (activeOrder?.driver_arrived_at as string | null | undefined) ?? null;
    let autoArrived = false;

    if (
      activeOrder &&
      activeOrder.status === "OUT_FOR_DELIVERY" &&
      !driverArrivedAt &&
      typeof activeOrder.delivery_lat === "number" &&
      typeof activeOrder.delivery_lng === "number"
    ) {
      const distanceToCustomer = haversineDistanceMeters(
        parsed.data.lat,
        parsed.data.lng,
        activeOrder.delivery_lat,
        activeOrder.delivery_lng
      );

      if (distanceToCustomer <= ARRIVAL_GEOFENCE_METERS) {
        const arrivalResult = await markDriverArrivedAtCustomer({
          orderId: activeOrder.id as string,
          driverId: user.id,
          source: "geofence",
          distanceMeters: Math.round(distanceToCustomer),
        });
        if (arrivalResult.ok && arrivalResult.newly_arrived) {
          driverArrivedAt = arrivalResult.driver_arrived_at;
          autoArrived = true;
        }
      }
    }

    return NextResponse.json(
      {
        location: locationPayload,
        broadcast_order_id: (activeOrder?.id as string | undefined) ?? null,
        driver_arrived_at: driverArrivedAt,
        auto_arrived: autoArrived,
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
