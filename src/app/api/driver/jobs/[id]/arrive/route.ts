import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { evaluateRestaurantGeofence } from "@/lib/orders/driver-arrival";
import { createAdminClient } from "@/lib/supabase/admin";

const uuidSchema = z.string().uuid();
const arriveSchema = z.object({
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  accuracy_meters: z.number().finite().min(0).max(50000).optional(),
});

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

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        {
          error:
            "Live GPS coordinates (lat, lng) are required to mark arrival at the restaurant.",
          code: "GPS_REQUIRED",
        },
        { status: 400 }
      );
    }

    const parsed = arriveSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            "Valid live GPS coordinates (lat, lng) are required to mark arrival at the restaurant.",
          code: "GPS_REQUIRED",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: order, error: fetchError } = await admin
      .from("orders")
      .select("id, order_code, driver_id, status, restaurant_id")
      .eq("id", validId.data)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json(
        { error: fetchError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    if (!order) {
      return NextResponse.json(
        { error: "Order not found.", code: "ORDER_NOT_FOUND" },
        { status: 404 }
      );
    }

    if (order.driver_id !== user.id) {
      return NextResponse.json(
        { error: "This order is not assigned to you.", code: "FORBIDDEN" },
        { status: 403 }
      );
    }

    if (order.status !== "DRIVER_ASSIGNED") {
      return NextResponse.json(
        {
          error: "Order is not in DRIVER_ASSIGNED state.",
          code: "INVALID_ORDER_STATE",
        },
        { status: 409 }
      );
    }

    const { data: restaurant, error: restError } = await admin
      .from("restaurants")
      .select("id, name, lat, lng")
      .eq("id", order.restaurant_id as string)
      .maybeSingle();

    if (restError) {
      return NextResponse.json(
        { error: restError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    if (!restaurant) {
      return NextResponse.json(
        { error: "Restaurant not found.", code: "RESTAURANT_NOT_FOUND" },
        { status: 404 }
      );
    }

    const geo = evaluateRestaurantGeofence({
      driverLat: parsed.data.lat,
      driverLng: parsed.data.lng,
      restaurantLat: restaurant.lat as number,
      restaurantLng: restaurant.lng as number,
      restaurantName: restaurant.name as string,
      accuracyMeters: parsed.data.accuracy_meters ?? 0,
      action: "arrive",
    });

    if (!geo.allowed) {
      return NextResponse.json(
        {
          error: geo.errorMessage,
          code: "OUTSIDE_RESTAURANT_GEOFENCE",
          distance_meters: geo.distanceMeters,
          accuracy_meters: geo.accuracyMeters,
          max_distance_meters: geo.effectiveLimitMeters,
        },
        { status: 403 }
      );
    }

    const { data: updated, error: updateError } = await admin
      .from("orders")
      .update({ status: "DRIVER_AT_RESTAURANT" })
      .eq("id", validId.data)
      .eq("driver_id", user.id)
      .eq("status", "DRIVER_ASSIGNED")
      .select("id, order_code, status, restaurant_id")
      .maybeSingle();

    if (updateError) {
      return NextResponse.json(
        { error: updateError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    if (!updated) {
      return NextResponse.json(
        {
          error: "Order is not in DRIVER_ASSIGNED state.",
          code: "INVALID_ORDER_STATE",
        },
        { status: 409 }
      );
    }

    return NextResponse.json(
      {
        order: updated,
        distance_meters: geo.distanceMeters,
        effective_limit_meters: geo.effectiveLimitMeters,
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
