import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { haversineDistanceMeters } from "@/lib/geo";
import {
  broadcastOrderEvent,
  computeEffectiveHandoverLimitMeters,
} from "@/lib/orders/driver-arrival";
import { getDeadlockDeadlineIso } from "@/lib/orders/otp-gate";
import {
  notifyCustomerDriverArrived,
  scheduleNonBlocking,
} from "@/lib/push-notifications";
import {
  EvidencePhotoError,
  uploadEvidencePhotoWithSignedUrl,
} from "@/lib/storage/evidence";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OrderStatus } from "@/types/database";

const uuidSchema = z.string().uuid();
const handoverPhotoSchema = z.object({
  photo_data_url: z.string().trim().min(20),
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  accuracy_meters: z.number().finite().min(0).max(50000).optional(),
  capture_source: z.literal("LIVE_CAMERA", {
    message: "Live camera capture only — gallery uploads are disabled.",
  }),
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
        { error: "Invalid JSON request body.", code: "INVALID_JSON" },
        { status: 400 }
      );
    }

    const parsed = handoverPhotoSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ??
            "Invalid handover photo payload (live camera capture + GPS required).",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: orderData, error: fetchError } = await admin
      .from("orders")
      .select(
        "id, order_code, customer_id, driver_id, status, delivery_lat, delivery_lng, driver_arrived_at, handover_photo_url"
      )
      .eq("id", validId.data)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json(
        { error: fetchError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const order = orderData as {
      id: string;
      order_code: string;
      customer_id?: string | null;
      driver_id: string | null;
      status: OrderStatus;
      delivery_lat?: number;
      delivery_lng?: number;
      driver_arrived_at?: string | null;
      handover_photo_url?: string | null;
    } | null;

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
          error:
            "Order must be in OUT_FOR_DELIVERY state to upload doorstep handover photo.",
          code: "INVALID_ORDER_STATE",
        },
        { status: 409 }
      );
    }

    const bypassGps =
      process.env.BYPASS_GPS_FOR_LOCAL_DEV === "true" &&
      process.env.NODE_ENV !== "production";
    const accuracyMeters =
      typeof parsed.data.accuracy_meters === "number"
        ? Math.round(parsed.data.accuracy_meters)
        : 0;
    const effectiveLimitMeters =
      computeEffectiveHandoverLimitMeters(accuracyMeters);
    let distanceMeters: number | null = null;

    if (
      typeof order.delivery_lat === "number" &&
      typeof order.delivery_lng === "number"
    ) {
      distanceMeters = Math.round(
        haversineDistanceMeters(
          parsed.data.lat,
          parsed.data.lng,
          order.delivery_lat,
          order.delivery_lng
        )
      );

      if (!bypassGps && distanceMeters > effectiveLimitMeters) {
        return NextResponse.json(
          {
            error: `You are ${distanceMeters}m away from the customer drop pin (limit ${effectiveLimitMeters}m with GPS accuracy buffer). Move closer before capturing the handover photo.`,
            code: "OUTSIDE_DELIVERY_GEOFENCE",
            distance_meters: distanceMeters,
            accuracy_meters: accuracyMeters,
            max_distance_meters: effectiveLimitMeters,
          },
          { status: 403 }
        );
      }
    }

    const uploaded = await uploadEvidencePhotoWithSignedUrl({
      orderId: order.id,
      kind: "handover",
      photoDataUrl: parsed.data.photo_data_url,
    });

    const nowIso = new Date().toISOString();
    const photoMeta = {
      lat: parsed.data.lat,
      lng: parsed.data.lng,
      captured_at: nowIso,
      accuracy_meters: accuracyMeters,
      distance_meters: distanceMeters,
      effective_limit_meters: effectiveLimitMeters,
    };
    const arrivedAt = order.driver_arrived_at ?? nowIso;

    const { error: updateError } = await admin
      .from("orders")
      .update({
        handover_photo_url: uploaded.storedRef,
        handover_photo_meta: photoMeta,
        driver_arrived_at: arrivedAt,
      })
      .eq("id", order.id)
      .eq("driver_id", user.id)
      .eq("status", "OUT_FOR_DELIVERY");

    if (updateError) {
      return NextResponse.json(
        { error: updateError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    // Broadcast BOTH handover_photo_uploaded and driver_arrived WITHOUT OTP
    await broadcastOrderEvent(admin, order.id, "handover_photo_uploaded", {
      order_id: order.id,
      order_code: order.order_code,
      status: "OUT_FOR_DELIVERY",
      handover_photo_url: uploaded.signedUrl,
      handover_photo_meta: photoMeta,
      driver_arrived_at: arrivedAt,
    });

    if (!order.driver_arrived_at) {
      await broadcastOrderEvent(admin, order.id, "driver_arrived", {
        order_id: order.id,
        order_code: order.order_code,
        status: "OUT_FOR_DELIVERY",
        driver_arrived_at: arrivedAt,
        source: "handover_photo",
      });

      if (order.customer_id) {
        scheduleNonBlocking(async () => {
          await notifyCustomerDriverArrived({
            orderId: order.id,
            orderCode: order.order_code,
            customerId: order.customer_id as string,
          });
        });
      }
    }

    return NextResponse.json(
      {
        ok: true,
        order_id: order.id,
        handover_photo_url: uploaded.signedUrl,
        handover_photo_meta: photoMeta,
        driver_arrived_at: arrivedAt,
        deadlock_deadline_at: getDeadlockDeadlineIso(arrivedAt, nowIso),
      },
      { status: 200 }
    );
  } catch (error) {
    if (error instanceof EvidencePhotoError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    return authErrorResponse(error);
  }
}
