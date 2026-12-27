import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { broadcastOrderEvent } from "@/lib/orders/driver-arrival";
import {
  notifyCustomerOutForDelivery,
  scheduleNonBlocking,
} from "@/lib/push-notifications";
import {
  EvidencePhotoError,
  uploadEvidencePhotoWithSignedUrl,
} from "@/lib/storage/evidence";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OrderStatus } from "@/types/database";

const uuidSchema = z.string().uuid();
const pickupPhotoSchema = z.object({
  photo_data_url: z.string().trim().min(20),
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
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

    const parsed = pickupPhotoSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ??
            "Invalid pickup photo payload (live camera capture + GPS required).",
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
        "id, order_code, customer_id, driver_id, status, qr_scanned_at, pickup_bill_photo_url"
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
      qr_scanned_at?: string | null;
      pickup_bill_photo_url?: string | null;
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

    if (
      order.status !== "DRIVER_AT_RESTAURANT" &&
      order.status !== "QR_SCANNED_PAID" &&
      order.status !== "OUT_FOR_DELIVERY"
    ) {
      return NextResponse.json(
        {
          error:
            "Order must be at the restaurant before uploading pickup bill photo.",
          code: "INVALID_ORDER_STATE",
        },
        { status: 409 }
      );
    }

    const uploaded = await uploadEvidencePhotoWithSignedUrl({
      orderId: order.id,
      kind: "pickup-bill",
      photoDataUrl: parsed.data.photo_data_url,
    });

    const capturedAtIso = new Date().toISOString();
    const photoMeta = {
      lat: parsed.data.lat,
      lng: parsed.data.lng,
      captured_at: capturedAtIso,
    };

    // Only transition to OUT_FOR_DELIVERY once Counter QR payout has ALREADY settled (qr_scanned_at non-null / QR_SCANNED_PAID)
    const canAdvanceOutForDelivery =
      order.status === "QR_SCANNED_PAID" && Boolean(order.qr_scanned_at);

    const updatePatch: Record<string, unknown> = {
      pickup_bill_photo_url: uploaded.storedRef,
      pickup_photo_meta: photoMeta,
      ...(canAdvanceOutForDelivery ? { status: "OUT_FOR_DELIVERY" } : {}),
    };

    const { data: updated, error: updateError } = await admin
      .from("orders")
      .update(updatePatch)
      .eq("id", order.id)
      .eq("driver_id", user.id)
      .select("id, order_code, status, pickup_bill_photo_url, pickup_photo_meta")
      .maybeSingle();

    if (updateError) {
      return NextResponse.json(
        { error: updateError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const nextStatus =
      (updated?.status as OrderStatus | undefined) ?? order.status;

    await broadcastOrderEvent(admin, order.id, "pickup_photo_uploaded", {
      order_id: order.id,
      order_code: order.order_code,
      status: nextStatus,
      pickup_bill_photo_url: uploaded.signedUrl,
      pickup_photo_meta: photoMeta,
    });

    if (canAdvanceOutForDelivery && order.customer_id) {
      scheduleNonBlocking(async () => {
        await notifyCustomerOutForDelivery({
          orderId: order.id,
          orderCode: order.order_code,
          customerId: order.customer_id as string,
        });
      });
    }

    return NextResponse.json(
      {
        ok: true,
        order_id: order.id,
        status: nextStatus,
        pickup_bill_photo_url: uploaded.signedUrl,
        pickup_photo_meta: photoMeta,
        advanced_to_out_for_delivery: canAdvanceOutForDelivery,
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
