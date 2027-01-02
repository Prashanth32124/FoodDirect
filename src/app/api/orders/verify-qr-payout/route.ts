import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { haversineDistanceMeters } from "@/lib/geo";
import { assertPositiveInt } from "@/lib/money";
import {
  disburseInstantPayout,
  formatOrderPayoutIdempotencyKey,
} from "@/lib/payments/payouts";
import {
  notifyCustomerOutForDelivery,
  scheduleNonBlocking,
} from "@/lib/push-notifications";
import { verifySignedQrPayload } from "@/lib/qr";
import { checkRateLimit, rateLimitExceededResponse } from "@/lib/rate-limit";
import { resolveEffectiveSettlementMode } from "@/lib/settlement-display";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OrderStatus, PayoutStatus } from "@/types/database";

const verifyQrPayoutSchema = z.object({
  order_id: z.string().uuid(),
  qr_string: z.string().trim().min(1).max(512),
  driver_lat: z.number().finite().min(-90).max(90),
  driver_lng: z.number().finite().min(-180).max(180),
  driver_accuracy_m: z.number().finite().min(0).max(50000).optional(),
});

interface OrderForPayout {
  id: string;
  order_code: string;
  customer_id?: string | null;
  restaurant_id: string;
  driver_id: string | null;
  status: OrderStatus;
  food_base_paise?: number | null;
  food_subtotal_paise: number;
  qr_scanned_at: string | null;
  pickup_bill_photo_url?: string | null;
}

interface RestaurantForPayout {
  id: string;
  name: string;
  lat: number;
  lng: number;
  qr_secret_token: string;
  pg_beneficiary_id: string | null;
  settlement_mode?: string | null;
  payu_child_merchant_key?: string | null;
  payout_upi_id?: string | null;
  payout_bank_last4?: string | null;
  payout_ifsc?: string | null;
}

interface ExistingTransferRow {
  id: string;
  status: PayoutStatus;
  amount_paise: number;
  pg_transfer_ref: string | null;
  retry_count: number;
  updated_at: string;
}

function getMaxQrDistanceMeters(): number {
  const parsed = Number(process.env.MAX_QR_DISTANCE_METERS ?? "80");
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 80;
}

export async function POST(request: Request) {
  try {
    const user = await requireRole(request, ["driver"]);

    const limit = checkRateLimit(`verify-qr-payout:${user.id}`, {
      maxRequests: 15,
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

    const parsed = verifyQrPayoutSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid QR payout payload.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: orderData, error: orderError } = await admin
      .from("orders")
      .select(
        "id, order_code, customer_id, restaurant_id, driver_id, status, food_base_paise, food_subtotal_paise, qr_scanned_at, pickup_bill_photo_url"
      )
      .eq("id", parsed.data.order_id)
      .maybeSingle();

    if (orderError) {
      return NextResponse.json(
        { error: orderError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const order = orderData as OrderForPayout | null;
    if (!order) {
      return NextResponse.json(
        { error: "Order not found.", code: "ORDER_NOT_FOUND" },
        { status: 404 }
      );
    }

    const { data: restData, error: restError } = await admin
      .from("restaurants")
      .select(
        "id, name, lat, lng, qr_secret_token, pg_beneficiary_id, settlement_mode, payu_child_merchant_key, payout_upi_id, payout_bank_last4, payout_ifsc"
      )
      .eq("id", order.restaurant_id)
      .maybeSingle();

    if (restError) {
      return NextResponse.json(
        { error: restError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const restaurant = restData as RestaurantForPayout | null;
    if (!restaurant) {
      return NextResponse.json(
        { error: "Restaurant not found.", code: "RESTAURANT_NOT_FOUND" },
        { status: 404 }
      );
    }

    if (restaurant.settlement_mode === "payu_split") {
      return NextResponse.json({ error: "Use the signed pickup QR for PayU settlement." }, { status: 409 });
    }
    const restaurantSettlementMeta = {
      settlement_mode: resolveEffectiveSettlementMode(restaurant),
      has_payu_child_merchant_key: Boolean(
        restaurant.payu_child_merchant_key?.trim()
      ),
      payout_upi_id: restaurant.payout_upi_id ?? null,
      payout_bank_last4: restaurant.payout_bank_last4 ?? null,
      payout_ifsc: restaurant.payout_ifsc ?? null,
    };

    // -------------------------------------------------------------------------
    // POINT 1: Ownership & Atomic Order / Transfer State Lock
    // -------------------------------------------------------------------------
    if (order.driver_id !== user.id) {
      return NextResponse.json(
        { error: "This order is not assigned to you.", code: "FORBIDDEN" },
        { status: 403 }
      );
    }

    // Safeguard #1: strip hyphens for Cashfree Payouts V2 40-char limit (39 chars)
    const payoutKey = formatOrderPayoutIdempotencyKey(order.id);

    const { data: existingData } = await admin
      .from("payout_transfers")
      .select("id, status, amount_paise, pg_transfer_ref, retry_count, updated_at")
      .eq("idempotency_key", payoutKey)
      .maybeSingle();

    const existingTransfer = existingData as ExistingTransferRow | null;

    if (
      existingTransfer?.status === "SUCCESS" ||
      existingTransfer?.status === "MANUAL_PAID"
    ) {
      // Crash-heal order status ONLY to OUT_FOR_DELIVERY if pickup bill photo exists
      const scannedAt = order.qr_scanned_at ?? existingTransfer.updated_at;
      const hasPickupPhoto = Boolean(order.pickup_bill_photo_url);
      if (
        order.status === "DRIVER_AT_RESTAURANT" ||
        order.status === "QR_SCANNED_PAID"
      ) {
        await admin
          .from("orders")
          .update({
            status: hasPickupPhoto ? "OUT_FOR_DELIVERY" : "QR_SCANNED_PAID",
            qr_scanned_at: scannedAt,
          })
          .eq("id", order.id)
          .in("status", ["DRIVER_AT_RESTAURANT", "QR_SCANNED_PAID"]);
      }

      return NextResponse.json(
        {
          paid: true,
          already_paid: true,
          amount_paise: existingTransfer.amount_paise,
          restaurant_name: restaurant.name,
          order_code: order.order_code,
          pg_transfer_ref: existingTransfer.pg_transfer_ref,
          scanned_at: scannedAt,
          status: hasPickupPhoto ? "OUT_FOR_DELIVERY" : "QR_SCANNED_PAID",
          requires_pickup_photo: !hasPickupPhoto,
          ...restaurantSettlementMeta,
        },
        { status: 200 }
      );
    }

    if (existingTransfer?.status === "INITIATED") {
      return NextResponse.json(
        {
          error: "A payout is already in progress for this order.",
          code: "PAYOUT_IN_PROGRESS",
        },
        { status: 409 }
      );
    }

    if (
      order.status !== "DRIVER_AT_RESTAURANT" &&
      order.status !== "QR_SCANNED_PAID"
    ) {
      return NextResponse.json(
        {
          error: "Order must be in DRIVER_AT_RESTAURANT state before scanning QR.",
          code: "INVALID_ORDER_STATE",
        },
        { status: 409 }
      );
    }

    // -------------------------------------------------------------------------
    // POINT 2: Cryptographic HMAC-SHA256 Signature Check
    // -------------------------------------------------------------------------
    const sigCheck = verifySignedQrPayload(parsed.data.qr_string);
    if (!sigCheck.valid || !sigCheck.restaurantId) {
      return NextResponse.json(
        {
          error: sigCheck.reason ?? "Invalid Counter QR signature.",
          code: "INVALID_QR",
        },
        { status: 400 }
      );
    }

    // -------------------------------------------------------------------------
    // POINT 3: Exact Order-to-Restaurant Match + Active DB Token Check
    // -------------------------------------------------------------------------
    if (sigCheck.restaurantId !== order.restaurant_id) {
      return NextResponse.json(
        {
          error: "This Counter QR belongs to a different restaurant.",
          code: "WRONG_RESTAURANT_QR",
        },
        { status: 403 }
      );
    }

    const activeTokenCheck = verifySignedQrPayload(
      parsed.data.qr_string,
      restaurant.qr_secret_token
    );
    if (!activeTokenCheck.valid) {
      return NextResponse.json(
        {
          error:
            activeTokenCheck.reason ??
            "This Counter QR has been rotated or revoked.",
          code: "INVALID_QR",
        },
        { status: 400 }
      );
    }

    // -------------------------------------------------------------------------
    // POINT 4: 80-Meter Haversine GPS Geofence Check (with bounded indoor accuracy)
    // -------------------------------------------------------------------------
    const baseRadiusMeters = getMaxQrDistanceMeters();
    const distanceMeters = Math.round(
      haversineDistanceMeters(
        parsed.data.driver_lat,
        parsed.data.driver_lng,
        restaurant.lat,
        restaurant.lng
      )
    );
    const bypassGps =
      process.env.BYPASS_GPS_FOR_LOCAL_DEV === "true" &&
      process.env.NODE_ENV !== "production";

    if (!bypassGps) {
      const accuracyM = parsed.data.driver_accuracy_m;
      if (accuracyM !== undefined && accuracyM > 120) {
        return NextResponse.json(
          {
            error:
              "GPS signal too weak indoors — step near the entrance and retry.",
            code: "LOW_GPS_ACCURACY",
            accuracy_meters: Math.round(accuracyM),
          },
          { status: 400 }
        );
      }

      const accuracyExtra =
        accuracyM !== undefined
          ? Math.min(Math.max(accuracyM - 20, 0), 40)
          : 0;
      const effectiveRadiusMeters = Math.min(
        120,
        baseRadiusMeters + accuracyExtra
      );

      if (distanceMeters > effectiveRadiusMeters) {
        return NextResponse.json(
          {
            error: `You are ${distanceMeters}m away from ${restaurant.name}. Move within ${Math.round(effectiveRadiusMeters)}m of the counter to settle payment.`,
            code: "OUTSIDE_GEOFENCE",
            distance_meters: distanceMeters,
            max_distance_meters: Math.round(effectiveRadiusMeters),
          },
          { status: 403 }
        );
      }
    }

    // Safeguard #2: Validate merchant beneficiary BEFORE locking order or creating payout_transfers row
    const beneficiaryId = restaurant.pg_beneficiary_id?.trim() ?? "";
    if (beneficiaryId.length === 0) {
      return NextResponse.json(
        {
          error:
            "Merchant payout beneficiary ID is not configured for this restaurant.",
          code: "MERCHANT_PAYOUT_NOT_CONFIGURED",
        },
        { status: 400 }
      );
    }

    // -------------------------------------------------------------------------
    // POINT 5: Exact Server-Locked Restaurant Base Amount (excludes 5% GST)
    // -------------------------------------------------------------------------
    const payoutAmountPaise =
      typeof order.food_base_paise === "number" && order.food_base_paise > 0
        ? order.food_base_paise
        : order.food_subtotal_paise;
    assertPositiveInt(payoutAmountPaise, "food_base_paise");

    // Atomic Order Lock BEFORE inserting payout_transfers or disbursing funds.
    // Prevents Stage 2 customer cancel from racing with Counter QR settlement.
    if (order.status === "DRIVER_AT_RESTAURANT") {
      const { data: lockedOrder, error: lockOrderError } = await admin
        .from("orders")
        .update({ status: "QR_SCANNED_PAID" })
        .eq("id", order.id)
        .eq("driver_id", user.id)
        .eq("status", "DRIVER_AT_RESTAURANT")
        .select("id, status")
        .maybeSingle();

      if (lockOrderError) {
        return NextResponse.json(
          { error: lockOrderError.message, code: "DB_ERROR" },
          { status: 500 }
        );
      }

      if (!lockedOrder) {
        const { data: latestOrder } = await admin
          .from("orders")
          .select("status")
          .eq("id", order.id)
          .maybeSingle();
        const latestStatus = (latestOrder as { status?: string } | null)?.status;
        return NextResponse.json(
          {
            error: latestStatus
              ? `Order state changed concurrently (${latestStatus}). Payout aborted safely.`
              : "Order state changed concurrently. Payout aborted safely.",
            code: "ORDER_STATE_CHANGED",
          },
          { status: 409 }
        );
      }
    }

    let transferId: string;
    let prevRetryCount = 0;

    if (existingTransfer) {
      prevRetryCount = existingTransfer.retry_count ?? 0;
      const { data: lockedRetry, error: retryLockError } = await admin
        .from("payout_transfers")
        .update({ status: "INITIATED", last_error: null })
        .eq("id", existingTransfer.id)
        .in("status", ["RETRY", "FAILED"])
        .select("id")
        .maybeSingle();

      if (retryLockError || !lockedRetry) {
        return NextResponse.json(
          {
            error: "A payout attempt is already in progress.",
            code: "PAYOUT_IN_PROGRESS",
          },
          { status: 409 }
        );
      }
      transferId = existingTransfer.id;
    } else {
      const { data: inserted, error: insertError } = await admin
        .from("payout_transfers")
        .insert({
          order_id: order.id,
          recipient_type: "RESTAURANT",
          recipient_id: restaurant.id,
          amount_paise: payoutAmountPaise,
          status: "INITIATED",
          retry_count: 0,
          idempotency_key: payoutKey,
        })
        .select("id")
        .single();

      if (insertError || !inserted) {
        if (
          insertError?.message.toLowerCase().includes("duplicate") ||
          insertError?.code === "23505"
        ) {
          return NextResponse.json(
            {
              error: "A payout is already in progress for this order.",
              code: "PAYOUT_IN_PROGRESS",
            },
            { status: 409 }
          );
        }
        return NextResponse.json(
          {
            error: insertError?.message ?? "Failed to initiate payout transfer.",
            code: "DB_ERROR",
          },
          { status: 500 }
        );
      }
      transferId = inserted.id as string;
    }

    let payoutResult;
    try {
      payoutResult = await disburseInstantPayout({
        beneficiaryId,
        amountPaise: payoutAmountPaise,
        idempotencyKey: payoutKey,
        orderCode: order.order_code,
        restaurantName: restaurant.name,
      });
    } catch (err) {
      payoutResult = {
        ok: false as const,
        error:
          err instanceof Error
            ? err.message
            : "Unexpected payout disbursement error.",
        status: "RETRY" as const,
      };
    }

    if (!payoutResult.ok) {
      await admin
        .from("payout_transfers")
        .update({
          status: "RETRY",
          retry_count: prevRetryCount + 1,
          last_error: payoutResult.error,
        })
        .eq("id", transferId);

      return NextResponse.json(
        {
          error: payoutResult.error,
          code: "PAYOUT_TEMPORARY_ERROR",
          transfer_id: transferId,
        },
        { status: 502 }
      );
    }

    const scannedAtIso = new Date().toISOString();
    const hasPickupPhoto = Boolean(order.pickup_bill_photo_url);
    const nextOrderStatus: OrderStatus = hasPickupPhoto
      ? "OUT_FOR_DELIVERY"
      : "QR_SCANNED_PAID";

    await admin
      .from("payout_transfers")
      .update({
        status: "SUCCESS",
        pg_transfer_ref: payoutResult.pg_transfer_ref,
        last_error: null,
      })
      .eq("id", transferId);

    await admin
      .from("orders")
      .update({
        status: nextOrderStatus,
        qr_scanned_at: scannedAtIso,
      })
      .eq("id", order.id)
      .in("status", ["QR_SCANNED_PAID", "DRIVER_AT_RESTAURANT"]);

    // Non-blocking free Expo Push notification once order is truly OUT_FOR_DELIVERY
    if (hasPickupPhoto && order.customer_id) {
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
        paid: true,
        already_paid: false,
        amount_paise: payoutAmountPaise,
        restaurant_name: restaurant.name,
        order_code: order.order_code,
        pg_transfer_ref: payoutResult.pg_transfer_ref,
        scanned_at: scannedAtIso,
        status: nextOrderStatus,
        requires_pickup_photo: !hasPickupPhoto,
        ...restaurantSettlementMeta,
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
