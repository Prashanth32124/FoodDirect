import { NextResponse } from "next/server";
import { haversineDistanceMeters } from "@/lib/geo";
import { getMaxRestaurantDistanceMeters } from "@/lib/orders/driver-arrival";
import { getPaymentMode, getPaymentProvider } from "@/lib/payments/provider";
import { verifyPayuTransaction, getPayuMode } from "@/lib/payments/payu";
import { z } from "zod";
import { authErrorResponse, PartnerApprovalError, requireRole } from "@/lib/auth";
import { isAdminRole } from "@/lib/partner-access";
import {
  computeOrderSettlementSplit, getPayuChildMid, canExecutePayuSplit, isPayuSplitEnabled,
  triggerPayuSplitReleaseIfEnabled,
} from "@/lib/payments/payu-split";
import { checkRateLimit, rateLimitExceededResponse } from "@/lib/rate-limit";
import {
  evaluatePickupProximity,
  parseAndVerifyRestaurantPickupQr,
} from "@/lib/restaurant-qr";
import { resolveEffectiveSettlementMode } from "@/lib/settlement-display";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OrderStatus } from "@/types/database";

const uuidSchema = z.string().uuid();
const pickupScanSchema = z.object({
  qr_token: z.string().trim().min(1).max(256),
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
  accuracy_m: z.number().finite().min(0).max(50000).optional(),
});

const ELIGIBLE_PICKUP_STATUSES: ReadonlySet<OrderStatus> = new Set([
  "PAID_ESCROW",
  "CONFIRMED",
  "DRIVER_ASSIGNED",
  "DRIVER_AT_RESTAURANT",
  "QR_SCANNED_PAID",
  "OUT_FOR_DELIVERY",
]);

const ALREADY_RELEASED_STATUSES: ReadonlySet<string> = new Set([
  "RELEASED_ON_QR_SCAN",
  "PAYU_RELEASE_REQUESTED",
  "SETTLED",
]);

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/orders/:id/pickup-scan
 * Verifies an individual restaurant's HMAC-signed FDQR1 pickup QR token,
 * enforces restaurant ownership + version rotation + GPS proximity check,
 * and idempotently releases ONLY the restaurant's split while keeping
 * driver delivery fee + 100% tip HELD until Delivery OTP verification.
 */
export async function POST(request: Request, context: RouteContext) {
  try {
    const user = await requireRole(request, ["customer"]);
    const isAdmin = isAdminRole(user.admin_role) || user.role === "admin";
    if (!isAdmin && user.driver_status !== "APPROVED") {
      throw new PartnerApprovalError("DRIVER", user.driver_status);
    }

    const limit = checkRateLimit(`pickup-scan:${user.id}`, {
      maxRequests: 20,
      windowMs: 60_000,
    });
    if (!limit.allowed) {
      return rateLimitExceededResponse(limit.retryAfterSeconds);
    }

    const { id } = await context.params;
    const validOrderId = uuidSchema.safeParse(id);
    if (!validOrderId.success) {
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

    const parsed = pickupScanSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid pickup scan payload.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: orderData, error: orderErr } = await admin
      .from("orders")
      .select(
        "id, order_code, restaurant_id, driver_id, status, food_base_paise, food_subtotal_paise, delivery_base_paise, delivery_fee_paise, platform_fee_paise, tip_paise, total_paise, pg_payment_id, pg_payment_session_id, upi_paid_paise, pickup_bill_photo_url"
      )
      .eq("id", validOrderId.data)
      .maybeSingle();

    if (orderErr) {
      return NextResponse.json(
        { error: orderErr.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }
    if (!orderData) {
      return NextResponse.json(
        { error: "Order not found.", code: "ORDER_NOT_FOUND" },
        { status: 404 }
      );
    }

    if (!isAdmin && orderData.driver_id !== user.id) {
      return NextResponse.json(
        { error: "This order is not assigned to you.", code: "FORBIDDEN" },
        { status: 403 }
      );
    }

    if (!ELIGIBLE_PICKUP_STATUSES.has(orderData.status as OrderStatus)) {
      return NextResponse.json(
        {
          error: "Order is not eligible for restaurant pickup QR verification.",
          code: "INVALID_ORDER_STATE",
        },
        { status: 409 }
      );
    }

    const { data: restData, error: restErr } = await admin
      .from("restaurants")
      .select(
        "id, name, lat, lng, qr_token_version, payu_child_merchant_key, settlement_mode, payout_account_holder, payout_upi_id, payout_bank_last4, payout_ifsc"
      )
      .eq("id", orderData.restaurant_id)
      .maybeSingle();

    if (restErr || !restData) {
      return NextResponse.json(
        { error: restErr?.message ?? "Restaurant not found.", code: "RESTAURANT_NOT_FOUND" },
        { status: 404 }
      );
    }

    const effectiveSettlementMode = resolveEffectiveSettlementMode(restData);
    const hasChildKey = Boolean(
      typeof restData.payu_child_merchant_key === "string" &&
        restData.payu_child_merchant_key.trim()
    );
    const payoutUpiId = (restData.payout_upi_id as string | null | undefined) ?? null;
    const payoutBankLast4 =
      (restData.payout_bank_last4 as string | null | undefined) ?? null;
    const payoutIfsc = (restData.payout_ifsc as string | null | undefined) ?? null;

    const qrCheck = parseAndVerifyRestaurantPickupQr(parsed.data.qr_token);
    const activeVersion =
      typeof restData.qr_token_version === "number" && restData.qr_token_version >= 1
        ? restData.qr_token_version
        : 1;

    if (
      !qrCheck.valid ||
      qrCheck.restaurantId !== String(orderData.restaurant_id).toLowerCase() ||
      qrCheck.version !== activeVersion
    ) {
      return NextResponse.json(
        {
          error:
            qrCheck.valid && qrCheck.restaurantId !== String(orderData.restaurant_id).toLowerCase()
              ? `Wrong restaurant QR scanned. Please scan the sticker unique to ${restData.name}.`
              : qrCheck.valid && qrCheck.version !== activeVersion
                ? `This QR sticker (v${qrCheck.version}) has been rotated. Scan the latest v${activeVersion} sticker at ${restData.name}.`
                : qrCheck.reason ?? "Invalid restaurant pickup QR token.",
          code: "INVALID_RESTAURANT_QR",
        },
        { status: 403 }
      );
    }

    // Check if already released (idempotent duplicate scan guard)
    const { data: existingSplit } = await admin
      .from("order_settlement_splits")
      .select("*")
      .eq("order_id", orderData.id)
      .maybeSingle();

    if (
      existingSplit &&
      ALREADY_RELEASED_STATUSES.has(String(existingSplit.restaurant_status))
    ) {
      return NextResponse.json(
        {
          released: true,
          already_released: true,
          order_code: orderData.order_code,
          restaurant_name: restData.name,
          settlement_mode: effectiveSettlementMode,
          has_payu_child_merchant_key: hasChildKey,
          payout_upi_id: payoutUpiId,
          payout_bank_last4: payoutBankLast4,
          payout_ifsc: payoutIfsc,
          payu_split_ref: (existingSplit.payu_split_ref as string | null | undefined) ?? null,
          settlement_utr: (existingSplit.settlement_utr as string | null | undefined) ?? null,
          settled_at: (existingSplit.settled_at as string | null | undefined) ?? null,
          qr_scan_distance_m: existingSplit.qr_scan_distance_m ?? null,
          qr_proximity_flagged: Boolean(existingSplit.qr_proximity_flagged),
          split: {
            gross_total_paise: existingSplit.gross_total_paise,
            restaurant_amount_paise: existingSplit.restaurant_amount_paise,
            driver_delivery_paise: existingSplit.driver_delivery_paise,
            driver_tip_paise: existingSplit.driver_tip_paise,
            platform_fee_paise: existingSplit.platform_fee_paise,
            restaurant_status: existingSplit.restaurant_status,
            driver_status: existingSplit.driver_status,
            payu_split_ref: (existingSplit.payu_split_ref as string | null | undefined) ?? null,
            settlement_utr: (existingSplit.settlement_utr as string | null | undefined) ?? null,
            settled_at: (existingSplit.settled_at as string | null | undefined) ?? null,
          },
        },
        { status: 200 }
      );
    }

    const proximity = evaluatePickupProximity({
      driverLat: parsed.data.lat,
      driverLng: parsed.data.lng,
      driverAccuracyM: parsed.data.accuracy_m,
      restaurantLat: Number(restData.lat),
      restaurantLng: Number(restData.lng),
    });

    if (proximity.blocked && !isAdmin) {
      return NextResponse.json(
        {
          error: `You appear to be ${proximity.distanceM}m away from ${restData.name} (limit ${proximity.maxMeters}m). Scan directly at the counter.`,
          code: "PICKUP_QR_TOO_FAR",
          distance_m: proximity.distanceM,
          max_distance_m: proximity.maxMeters,
        },
        { status: 403 }
      );
    }

    const computedSplit = computeOrderSettlementSplit({
      food_base_paise: orderData.food_base_paise,
      food_subtotal_paise: orderData.food_subtotal_paise,
      delivery_base_paise: orderData.delivery_base_paise,
      delivery_fee_paise: orderData.delivery_fee_paise,
      platform_fee_paise: orderData.platform_fee_paise,
      tip_paise: orderData.tip_paise,
      total_paise: orderData.total_paise,
    });

    const nowIso = new Date().toISOString();
    const effectiveDriverId = orderData.driver_id ?? (isAdmin ? null : user.id);

    const automatic = restData.settlement_mode === "payu_split" && orderData.upi_paid_paise !== 0;
    let finalRestStatus = "RELEASED_ON_QR_SCAN";
    let confirmedPayuSplitRef: string | null = null;
    if (automatic) {
      const key = restData.payu_child_merchant_key?.trim() ?? "";
      const paid = orderData.upi_paid_paise;
      const amount = computedSplit.restaurant_amount_paise;
      const txnid = orderData.pg_payment_session_id;
      const payment = orderData.pg_payment_id;
      const limit = getMaxRestaurantDistanceMeters();
      const mode = getPaymentMode();
      if (orderData.driver_id !== user.id || orderData.status !== "DRIVER_AT_RESTAURANT" ||
          proximity.distanceM == null || proximity.flagged ||
          haversineDistanceMeters(parsed.data.lat!, parsed.data.lng!, Number(restData.lat), Number(restData.lng)) > limit) {
        return NextResponse.json({ error: "Assigned driver must scan at the restaurant with GPS." }, { status: 409 });
      }
      if (!canExecutePayuSplit({ settlementMode: effectiveSettlementMode, childMerchantKey: key }).allowed ||
          !getPayuChildMid(key) || !txnid || !payment || !/^\d+$/.test(payment) ||
          getPaymentProvider() !== "payu" || mode === "mock" ||
          getPayuMode() !== (mode === "live" ? "live" : "test") ||
          !Number.isSafeInteger(paid) || paid < amount || amount <= 0) {
        return NextResponse.json({ error: "PayU split configuration or funding requires review." }, { status: 409 });
      }
      const capture = await verifyPayuTransaction(txnid);
      if (capture.order_status !== "PAID" || capture.order_id !== txnid ||
          capture.cf_order_id !== payment || capture.order_amount_paise !== paid ||
          capture.unmappedstatus?.toLowerCase() !== "captured") {
        return NextResponse.json({ error: "PayU capture not verified." }, { status: 409 });
      }
      const claim = await admin.rpc("claim_payu_pickup", {
        p_order: orderData.id, p_driver: user.id, p_restaurant: orderData.restaurant_id,
        p_version: activeVersion, p_child_key: key, p_payment: payment, p_txnid: txnid,
        p_paid: paid, p_amount: amount, p_distance: proximity.distanceM, p_limit: Math.floor(limit),
      });
      if (claim.error || claim.data !== true) {
        return NextResponse.json({ error: "Could not reserve PayU pickup." }, { status: claim.error ? 500 : 409 });
      }
      finalRestStatus = "PAYU_RELEASE_REQUESTED";
      const release = await triggerPayuSplitReleaseIfEnabled({
        orderCode: orderData.order_code, settlementMode: effectiveSettlementMode,
        childMerchantKey: key, mihpayid: payment, restaurantAmountPaise: amount, paidPaise: paid,
      });
      confirmedPayuSplitRef = release.ok ? release.ref ?? null : null;
      const saved = await admin.from("order_settlement_splits").update({
        payu_split_ref: confirmedPayuSplitRef,
        payu_release_response: release.response ?? { review_required: true },
      }).eq("order_id", orderData.id).eq("restaurant_status", finalRestStatus).select("id").maybeSingle();
      if (saved.error || !saved.data) {
        return NextResponse.json({ error: "Check PayU before any further settlement." }, { status: 500 });
      }
      if (orderData.pickup_bill_photo_url) {
        await admin.from("orders").update({ status: "OUT_FOR_DELIVERY" })
          .eq("id", orderData.id).eq("status", "QR_SCANNED_PAID");
      }
    } else {
      const { data: upsertedSplit, error: splitErr } = await admin
        .from("order_settlement_splits")
        .upsert(
          {
            order_id: orderData.id,
            restaurant_id: orderData.restaurant_id,
            driver_id: effectiveDriverId,
            ...computedSplit,
            restaurant_status: "RELEASED_ON_QR_SCAN",
            driver_status: "HELD_PENDING_DELIVERY",
            qr_scanned_at: nowIso,
            qr_scanned_by: user.id,
            qr_scan_distance_m: proximity.distanceM,
            qr_proximity_flagged: proximity.flagged,
          },
          { onConflict: "order_id" }
        )
        .select("*")
        .single();

      if (splitErr || !upsertedSplit) {
        return NextResponse.json(
          {
            error: splitErr?.message ?? "Failed to persist settlement split.",
            code: "DB_ERROR",
          },
          { status: 500 }
        );
      }
    }

    // The automatic path advanced the order in the claim transaction.
    if (!automatic && (
      orderData.status === "DRIVER_ASSIGNED" ||
      orderData.status === "DRIVER_AT_RESTAURANT"
    )) {
      const nextStatus: OrderStatus = orderData.pickup_bill_photo_url
        ? "OUT_FOR_DELIVERY"
        : "QR_SCANNED_PAID";
      await admin
        .from("orders")
        .update({
          status: nextStatus,
          qr_scanned_at: nowIso,
        })
        .eq("id", orderData.id)
        .in("status", ["DRIVER_ASSIGNED", "DRIVER_AT_RESTAURANT"]);
    }

    return NextResponse.json(
      {
        released: true,
        already_released: false,
        order_code: orderData.order_code,
        restaurant_name: restData.name,
        settlement_mode: effectiveSettlementMode,
        has_payu_child_merchant_key: hasChildKey,
        payout_upi_id: payoutUpiId,
        payout_bank_last4: payoutBankLast4,
        payout_ifsc: payoutIfsc,
        payu_split_ref: confirmedPayuSplitRef,
        settlement_utr: null,
        settled_at: null,
        qr_scan_distance_m: proximity.distanceM,
        qr_proximity_flagged: proximity.flagged,
        payu_split_enabled: isPayuSplitEnabled(),
        payu_split_triggered: Boolean(confirmedPayuSplitRef),
        split: {
          ...computedSplit,
          restaurant_status: finalRestStatus,
          driver_status: "HELD_PENDING_DELIVERY",
          payu_split_ref: confirmedPayuSplitRef,
          settlement_utr: null,
          settled_at: null,
        },
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
