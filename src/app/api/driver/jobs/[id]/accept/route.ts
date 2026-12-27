import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { evaluateDriverAcceptRadius } from "@/lib/orders/driver-dispatch";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OrderStatus } from "@/types/database";

const uuidSchema = z.string().uuid();

const acceptBodySchema = z.object({
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  accuracy_meters: z.number().finite().nonnegative().optional(),
});

const ACTIVE_STATUSES: OrderStatus[] = [
  "DRIVER_ASSIGNED",
  "DRIVER_AT_RESTAURANT",
  "QR_SCANNED_PAID",
  "OUT_FOR_DELIVERY",
];

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const user = await requireRole(request, ["driver"]);

    const { id } = await context.params;
    const validId = uuidSchema.safeParse(id);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid order ID (must be UUID).", code: "INVALID_ID" },
        { status: 400 }
      );
    }

    const rawBody = await request.json().catch(() => null);
    const parsedBody = acceptBodySchema.safeParse(rawBody);
    if (!parsedBody.success) {
      return NextResponse.json(
        {
          error:
            "Live GPS coordinates (lat, lng) are required to accept an order.",
          code: "GPS_REQUIRED",
        },
        { status: 400 }
      );
    }

    const { lat, lng, accuracy_meters } = parsedBody.data;
    const admin = createAdminClient();

    const { data: profile } = await admin
      .from("driver_profiles")
      .select("is_online")
      .eq("user_id", user.id)
      .maybeSingle();

    if (!profile?.is_online) {
      return NextResponse.json(
        {
          error: "Go online before accepting delivery jobs.",
          code: "DRIVER_OFFLINE",
        },
        { status: 400 }
      );
    }

    const { data: busyOrders } = await admin
      .from("orders")
      .select("id")
      .eq("driver_id", user.id)
      .in("status", ACTIVE_STATUSES)
      .limit(1);

    if (busyOrders && busyOrders.length > 0) {
      return NextResponse.json(
        {
          error: "Complete your active delivery before accepting another job.",
          code: "DRIVER_BUSY",
        },
        { status: 409 }
      );
    }

    // Check order state & restaurant geofence BEFORE claiming
    const { data: targetOrder } = await admin
      .from("orders")
      .select("id, restaurant_id, status, driver_id")
      .eq("id", validId.data)
      .maybeSingle();

    if (!targetOrder) {
      return NextResponse.json(
        { error: "Order not found.", code: "ORDER_NOT_FOUND" },
        { status: 404 }
      );
    }

    if (
      targetOrder.status !== "CONFIRMED" ||
      targetOrder.driver_id !== null
    ) {
      return NextResponse.json(
        {
          error:
            "This job was already claimed by another driver or is no longer available.",
          code: "JOB_ALREADY_TAKEN",
        },
        { status: 409 }
      );
    }

    const { data: restaurant } = await admin
      .from("restaurants")
      .select("id, name, lat, lng")
      .eq("id", String(targetOrder.restaurant_id))
      .maybeSingle();

    if (!restaurant) {
      return NextResponse.json(
        { error: "Restaurant not found for this order.", code: "RESTAURANT_NOT_FOUND" },
        { status: 404 }
      );
    }

    const geofence = evaluateDriverAcceptRadius({
      driverLat: lat,
      driverLng: lng,
      restaurantLat: Number(restaurant.lat),
      restaurantLng: Number(restaurant.lng),
      restaurantName: String(restaurant.name ?? "the restaurant"),
      accuracyMeters: accuracy_meters,
    });

    if (!geofence.allowed) {
      return NextResponse.json(
        {
          error: geofence.errorMessage,
          code: "OUTSIDE_ACCEPT_RADIUS",
          pickup_distance_km: geofence.straightLinePickupKm,
          accept_radius_km: geofence.acceptRadiusKm,
          effective_limit_km: geofence.effectiveLimitKm,
        },
        { status: 403 }
      );
    }

    // Atomic claim: prevents two racing drivers from claiming the same order
    const { data: claimed, error: claimError } = await admin
      .from("orders")
      .update({
        driver_id: user.id,
        status: "DRIVER_ASSIGNED",
        driver_assigned_at: new Date().toISOString(),
      })
      .eq("id", validId.data)
      .eq("status", "CONFIRMED")
      .is("driver_id", null)
      .select(
        "id, order_code, restaurant_id, driver_id, status, delivery_address, delivery_lat, delivery_lng, distance_meters, delivery_fee_paise, food_subtotal_paise"
      )
      .maybeSingle();

    if (claimError) {
      if (
        claimError.code === "23505" ||
        claimError.message.includes("idx_orders_one_active_per_driver")
      ) {
        return NextResponse.json(
          {
            error: "Complete your active delivery before accepting another job.",
            code: "DRIVER_ALREADY_BUSY",
          },
          { status: 409 }
        );
      }
      return NextResponse.json(
        { error: claimError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    if (!claimed) {
      const { data: existing } = await admin
        .from("orders")
        .select("id")
        .eq("id", validId.data)
        .maybeSingle();

      if (!existing) {
        return NextResponse.json(
          { error: "Order not found.", code: "ORDER_NOT_FOUND" },
          { status: 404 }
        );
      }

      return NextResponse.json(
        {
          error:
            "This job was already claimed by another driver or is no longer available.",
          code: "JOB_ALREADY_TAKEN",
        },
        { status: 409 }
      );
    }

    return NextResponse.json({ order: claimed }, { status: 200 });
  } catch (error) {
    return authErrorResponse(error);
  }
}
