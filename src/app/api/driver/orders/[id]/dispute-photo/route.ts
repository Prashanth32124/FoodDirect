import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { broadcastOrderEvent } from "@/lib/orders/driver-arrival";
import {
  calculateAffectedItemsRefundPaise,
  createOrGetRefundTicket,
} from "@/lib/orders/refund-policy";
import {
  EvidencePhotoError,
  uploadEvidencePhotoWithSignedUrl,
} from "@/lib/storage/evidence";
import { createAdminClient } from "@/lib/supabase/admin";
import type {
  DeliveryOtpType,
  DoorstepDisputeJson,
  HandoverMode,
  OrderStatus,
} from "@/types/database";

const uuidSchema = z.string().uuid();
const disputePhotoSchema = z.object({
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

/**
 * Path 2 Step 2 — Driver uploads open-bag + bill dispute photo (`dispute_open_bag_photo_url`).
 * Immediately unlocks a 4-digit Issue OTP (or Return OTP for FULL_REJECT) on the Customer screen,
 * and auto-creates a refund ticket linked to all 3 photos via `order_id`.
 */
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

    const parsed = disputePhotoSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ??
            "Invalid dispute photo payload (live camera capture + GPS required).",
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
        "id, order_code, customer_id, driver_id, status, food_subtotal_paise, platform_fee_paise, total_paise, handover_mode, doorstep_dispute_json, pickup_bill_photo_url, handover_photo_url"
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
      customer_id: string;
      driver_id: string | null;
      status: OrderStatus;
      food_subtotal_paise: number;
      platform_fee_paise: number;
      total_paise: number;
      handover_mode?: HandoverMode | null;
      doorstep_dispute_json?: DoorstepDisputeJson | null;
      pickup_bill_photo_url?: string | null;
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
          error: "Order must be OUT_FOR_DELIVERY to upload a dispute photo.",
          code: "INVALID_ORDER_STATE",
        },
        { status: 409 }
      );
    }

    if (
      order.handover_mode !== "DOORSTEP_ISSUE_OTP" ||
      !order.doorstep_dispute_json
    ) {
      return NextResponse.json(
        {
          error: "Customer has not reported a doorstep issue for this order.",
          code: "NO_ACTIVE_DOORSTEP_ISSUE",
        },
        { status: 409 }
      );
    }

    const uploaded = await uploadEvidencePhotoWithSignedUrl({
      orderId: order.id,
      kind: "dispute-open-bag",
      photoDataUrl: parsed.data.photo_data_url,
    });

    const nowIso = new Date().toISOString();
    const photoMeta = {
      lat: parsed.data.lat,
      lng: parsed.data.lng,
      captured_at: nowIso,
    };

    const dispute = order.doorstep_dispute_json;
    const otpType: DeliveryOtpType =
      dispute.action === "FULL_REJECT" ? "RETURN" : "ISSUE";

    const { error: updateOrderError } = await admin
      .from("orders")
      .update({
        dispute_open_bag_photo_url: uploaded.storedRef,
        dispute_open_bag_photo_meta: photoMeta,
        otp_unlocked_at: nowIso,
      })
      .eq("id", order.id)
      .eq("driver_id", user.id)
      .eq("status", "OUT_FOR_DELIVERY");

    if (updateOrderError) {
      return NextResponse.json(
        { error: updateOrderError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    await admin
      .from("order_delivery_otps")
      .update({ otp_type: otpType })
      .eq("order_id", order.id);

    const refundAmountPaise = calculateAffectedItemsRefundPaise({
      action: dispute.action,
      totalPaise: order.total_paise,
      foodSubtotalPaise: order.food_subtotal_paise,
      platformFeePaise: order.platform_fee_paise,
      affectedItems: dispute.affected_items ?? [],
    });

    const refundTicket = await createOrGetRefundTicket(admin, {
      orderId: order.id,
      customerId: order.customer_id,
      issueType:
        dispute.action === "FULL_REJECT"
          ? "DOORSTEP_FULL_REJECT"
          : "DOORSTEP_MISSING_DAMAGED",
      refundAmountPaise,
      destination: "WALLET",
      status: "APPROVED",
      faultParty: "RESTAURANT",
      claimPhotoUrl: uploaded.storedRef,
      claimPhotoMeta: photoMeta,
      priority: 1,
      notes:
        dispute.notes ??
        `Doorstep ${dispute.action === "FULL_REJECT" ? "full rejection" : "partial item issue"} with 3-photo verification.`,
      affectedItems: dispute.affected_items ?? [],
      idempotencyKey: `doorstep_issue_${order.id}`,
    });

    // Broadcast unlocked state WITHOUT leaking OTP code
    await broadcastOrderEvent(admin, order.id, "dispute_photo_uploaded", {
      order_id: order.id,
      order_code: order.order_code,
      handover_mode: "DOORSTEP_ISSUE_OTP",
      dispute_open_bag_photo_url: uploaded.signedUrl,
      dispute_open_bag_photo_meta: photoMeta,
      otp_unlocked_at: nowIso,
      otp_type: otpType,
      refund_ticket_id: refundTicket?.id ?? null,
    });

    return NextResponse.json(
      {
        ok: true,
        order_id: order.id,
        dispute_open_bag_photo_url: uploaded.signedUrl,
        dispute_open_bag_photo_meta: photoMeta,
        otp_unlocked_at: nowIso,
        otp_type: otpType,
        refund_ticket: refundTicket
          ? { ...refundTicket, claim_photo_url: uploaded.signedUrl }
          : null,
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
