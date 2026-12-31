import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { isAdminRole } from "@/lib/partner-access";
import { signOrderEvidencePhotos } from "@/lib/storage/evidence";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OrderStatus } from "@/types/database";

const uuidSchema = z.string().uuid();

const LIVE_TRACKING_STATUSES: ReadonlySet<OrderStatus> = new Set([
  "DRIVER_ASSIGNED",
  "DRIVER_AT_RESTAURANT",
  "QR_SCANNED_PAID",
  "OUT_FOR_DELIVERY",
]);

const STALE_GPS_MS = 60_000;

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(request: Request, context: RouteContext) {
  try {
    const user = await requireRole(request, ["customer", "admin"]);

    const { id } = await context.params;
    const validId = uuidSchema.safeParse(id);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid order ID (must be UUID).", code: "INVALID_ID" },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: order, error } = await admin
      .from("orders")
      .select(
        "id, customer_id, driver_id, status, driver_arrived_at, pickup_bill_photo_url, handover_photo_url, dispute_open_bag_photo_url, handover_mode, otp_unlocked_at"
      )
      .eq("id", validId.data)
      .maybeSingle();

    if (error) {
      return NextResponse.json(
        { error: error.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    if (!order) {
      return NextResponse.json(
        { error: "Order not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    if (!isAdminRole(user.admin_role) && user.role !== "admin" && order.customer_id !== user.id) {
      return NextResponse.json(
        { error: "Not authorized to track this order.", code: "FORBIDDEN" },
        { status: 403 }
      );
    }

    const shouldFetchDriverLocation = Boolean(
      order.driver_id && LIVE_TRACKING_STATUSES.has(order.status as OrderStatus)
    );

    const [driverProfileRes, signedPhotos] = await Promise.all([
      shouldFetchDriverLocation
        ? admin
            .from("driver_profiles")
            .select(
              "current_lat, current_lng, current_heading, location_updated_at, last_ping_at"
            )
            .eq("user_id", order.driver_id as string)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      signOrderEvidencePhotos(admin, {
        pickup_bill_photo_url:
          (order.pickup_bill_photo_url as string | null | undefined) ?? null,
        handover_photo_url:
          (order.handover_photo_url as string | null | undefined) ?? null,
        dispute_open_bag_photo_url:
          (order.dispute_open_bag_photo_url as string | null | undefined) ??
          null,
      }),
    ]);

    let driver_location: {
      lat: number;
      lng: number;
      heading: number | null;
      updated_at: string | null;
      is_stale: boolean;
    } | null = null;

    const driverProfile = driverProfileRes.data;
    if (
      driverProfile &&
      typeof driverProfile.current_lat === "number" &&
      typeof driverProfile.current_lng === "number"
    ) {
      const updatedAt =
        (driverProfile.location_updated_at as string | null) ??
        (driverProfile.last_ping_at as string | null) ??
        null;
      const updatedMs = updatedAt ? Date.parse(updatedAt) : Number.NaN;
      const isStale =
        !updatedAt ||
        Number.isNaN(updatedMs) ||
        Date.now() - updatedMs > STALE_GPS_MS;

      driver_location = {
        lat: driverProfile.current_lat,
        lng: driverProfile.current_lng,
        heading:
          typeof driverProfile.current_heading === "number"
            ? driverProfile.current_heading
            : null,
        updated_at: updatedAt,
        is_stale: isStale,
      };
    }

    return NextResponse.json({
      order_id: order.id as string,
      status: order.status as OrderStatus,
      driver_id: (order.driver_id as string | null) ?? null,
      driver_arrived_at:
        (order.driver_arrived_at as string | null | undefined) ?? null,
      pickup_bill_photo_url: signedPhotos.pickup_bill_photo_url,
      handover_photo_url: signedPhotos.handover_photo_url,
      dispute_open_bag_photo_url: signedPhotos.dispute_open_bag_photo_url,
      handover_mode:
        (order.handover_mode as string | null | undefined) ?? null,
      otp_unlocked_at:
        (order.otp_unlocked_at as string | null | undefined) ?? null,
      driver_location,
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
