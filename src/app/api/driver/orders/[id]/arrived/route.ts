import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { haversineDistanceMeters } from "@/lib/geo";
import {
  computeEffectiveHandoverLimitMeters,
  markDriverArrivedAtCustomer,
} from "@/lib/orders/driver-arrival";
import { createAdminClient } from "@/lib/supabase/admin";

const uuidSchema = z.string().uuid();
const arrivedBodySchema = z
  .object({
    driver_lat: z.number().finite().min(-90).max(90).optional(),
    driver_lng: z.number().finite().min(-180).max(180).optional(),
    accuracy_meters: z.number().finite().min(0).max(50000).optional(),
  })
  .optional();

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

    let coords: {
      driver_lat?: number;
      driver_lng?: number;
      accuracy_meters?: number;
    } = {};
    try {
      const raw = await request.json();
      const parsed = arrivedBodySchema.safeParse(raw);
      if (parsed.success && parsed.data) {
        coords = parsed.data;
      }
    } catch {
      // Optional JSON body for backward compatibility with existing callers
    }

    const admin = createAdminClient();
    const { data: order, error: fetchError } = await admin
      .from("orders")
      .select(
        "id, order_code, customer_id, driver_id, status, delivery_lat, delivery_lng, driver_arrived_at"
      )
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

    if (order.status !== "OUT_FOR_DELIVERY") {
      return NextResponse.json(
        {
          error: "Order must be in OUT_FOR_DELIVERY state to mark arrival.",
          code: "INVALID_ORDER_STATE",
        },
        { status: 409 }
      );
    }

    if (order.driver_arrived_at) {
      return NextResponse.json(
        {
          arrived: true,
          already_arrived: true,
          order_id: order.id as string,
          driver_arrived_at: order.driver_arrived_at as string,
        },
        { status: 200 }
      );
    }

    // Enforce 50-meter GPS geofence with capped accuracy buffer (max 85m)
    const bypassGps =
      process.env.BYPASS_GPS_FOR_LOCAL_DEV === "true" &&
      process.env.NODE_ENV !== "production";
    const maxDistanceMeters = computeEffectiveHandoverLimitMeters(
      coords.accuracy_meters
    );
    let distanceMeters: number | undefined;

    if (
      typeof coords.driver_lat === "number" &&
      typeof coords.driver_lng === "number" &&
      typeof order.delivery_lat === "number" &&
      typeof order.delivery_lng === "number"
    ) {
      distanceMeters = Math.round(
        haversineDistanceMeters(
          coords.driver_lat,
          coords.driver_lng,
          order.delivery_lat,
          order.delivery_lng
        )
      );

      if (!bypassGps && distanceMeters > maxDistanceMeters) {
        return NextResponse.json(
          {
            error: `You are ${distanceMeters}m away from the customer drop pin. Move within ${maxDistanceMeters}m before marking arrival.`,
            code: "OUTSIDE_DELIVERY_GEOFENCE",
            distance_meters: distanceMeters,
            max_distance_meters: maxDistanceMeters,
          },
          { status: 403 }
        );
      }
    }

    const result = await markDriverArrivedAtCustomer({
      orderId: order.id as string,
      driverId: user.id,
      source: "manual",
      distanceMeters,
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error ?? "Failed to mark arrival.", code: "DB_ERROR" },
        { status: 500 }
      );
    }

    if (result.newly_arrived) {
      return NextResponse.json(
        {
          arrived: true,
          already_arrived: false,
          order_id: order.id as string,
          driver_arrived_at: result.driver_arrived_at,
        },
        { status: 200 }
      );
    }

    const { data: refreshed } = await admin
      .from("orders")
      .select("driver_arrived_at")
      .eq("id", order.id as string)
      .maybeSingle();

    return NextResponse.json(
      {
        arrived: true,
        already_arrived: true,
        order_id: order.id as string,
        driver_arrived_at:
          (refreshed?.driver_arrived_at as string | null) ?? null,
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
