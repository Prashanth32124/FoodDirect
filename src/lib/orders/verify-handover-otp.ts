import "server-only";

import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { checkRateLimit, rateLimitExceededResponse } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { creditWalletAtomic } from "@/lib/wallet";
import type { HandoverMode, OrderStatus } from "@/types/database";

const MAX_OTP_FAILED_ATTEMPTS = 5;
const OTP_LOCKOUT_MS = 15 * 60_000;

interface OrderForVerify {
  id: string;
  order_code: string;
  driver_id: string | null;
  status: OrderStatus;
  delivery_base_paise?: number | null;
  delivery_fee_paise: number;
  tip_paise?: number | null;
  handover_photo_url?: string | null;
  handover_mode?: HandoverMode | null;
  otp_unlocked_at?: string | null;
}

interface OtpRowForVerify {
  order_id: string;
  otp_code: string;
  otp_type?: string | null;
  failed_attempts: number;
  locked_until: string | null;
}

function otpMatches(provided: string, expected: string | null): boolean {
  if (!expected) return false;
  const a = Buffer.from(provided.trim(), "utf8");
  const b = Buffer.from(expected.trim(), "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Shared server-side verification & completion handler for:
 * - Path 1: `ALL_ITEMS_CONFIRMED` (4-digit Delivery OTP after single-tick confirmation)
 * - Path 2: `DOORSTEP_ISSUE_OTP` (4-digit Issue/Return OTP after driver open-bag photo)
 * - Path 3: `GATE_DROP_WAIVED` (OTP waived after explicit customer waiver + GPS handover photo)
 *
 * Always credits the driver's full delivery earning (`earn_<order_id>`) — never blocked
 * or deducted at the doorstep even when Path 2 reports an issue.
 */
export async function verifyHandoverAndCompleteOrder(params: {
  orderId: string;
  driverId: string;
  deliveryOtp?: string | null;
  gateDropComplete?: boolean;
}): Promise<NextResponse> {
  const admin = createAdminClient();
  const { data: orderData, error: fetchError } = await admin
    .from("orders")
    .select(
      "id, order_code, driver_id, status, delivery_base_paise, delivery_fee_paise, tip_paise, handover_photo_url, handover_mode, otp_unlocked_at"
    )
    .eq("id", params.orderId)
    .maybeSingle();

  if (fetchError) {
    return NextResponse.json(
      { error: fetchError.message, code: "DB_ERROR" },
      { status: 500 }
    );
  }

  const order = orderData as OrderForVerify | null;
  if (!order) {
    return NextResponse.json(
      { error: "Order not found.", code: "ORDER_NOT_FOUND" },
      { status: 404 }
    );
  }

  if (order.driver_id !== params.driverId) {
    return NextResponse.json(
      { error: "This order is not assigned to you.", code: "FORBIDDEN" },
      { status: 403 }
    );
  }

  const driverEarningPaise =
    typeof order.delivery_base_paise === "number"
      ? order.delivery_base_paise
      : order.delivery_fee_paise;
  const tipPaise =
    typeof order.tip_paise === "number" && order.tip_paise > 0
      ? Math.trunc(order.tip_paise)
      : 0;
  const totalDriverCreditPaise = driverEarningPaise + tipPaise;

  async function creditDriverAndUpdateSplit(noteSuffix: string) {
    if (driverEarningPaise > 0) {
      await creditWalletAtomic({
        userId: params.driverId,
        amountPaise: driverEarningPaise,
        entryType: "DRIVER_EARNING",
        orderId: order!.id,
        note: `Delivery earning${noteSuffix} for order ${order!.order_code}`,
        idempotencyKey: `earn_${order!.id}`,
      });
    }
    if (tipPaise > 0) {
      await creditWalletAtomic({
        userId: params.driverId,
        amountPaise: tipPaise,
        entryType: "DRIVER_EARNING",
        orderId: order!.id,
        note: `100% Customer Tip for order ${order!.order_code}`,
        idempotencyKey: `tip_${order!.id}`,
      });
    }
    try {
      await admin
        .from("order_settlement_splits")
        .update({
          driver_id: params.driverId,
          driver_status: "CREDITED_TO_WALLET",
        })
        .eq("order_id", order!.id);
    } catch {
      // Non-blocking when splits table isn't mocked in legacy tests
    }
  }

  // Crash-heal retry if already marked DELIVERED
  if (order.status === "DELIVERED") {
    await creditDriverAndUpdateSplit("");

    return NextResponse.json(
      {
        delivered: true,
        already_delivered: true,
        order_code: order.order_code,
        handover_mode: order.handover_mode ?? null,
        earned_paise: totalDriverCreditPaise,
        delivery_earning_paise: driverEarningPaise,
        tip_paise: tipPaise,
      },
      { status: 200 }
    );
  }

  if (order.status !== "OUT_FOR_DELIVERY") {
    return NextResponse.json(
      {
        error: "Order is not out for delivery.",
        code: "INVALID_ORDER_STATE",
      },
      { status: 409 }
    );
  }

  // Enforce mandatory doorstep handover photo before OTP or gate-drop completion
  if (!order.handover_photo_url) {
    return NextResponse.json(
      {
        error:
          "Take the doorstep handover photo (unopened bag) before completing delivery.",
        code: "HANDOVER_PHOTO_REQUIRED",
      },
      { status: 409 }
    );
  }

  // ---------------------------------------------------------------------------
  // Path 3: GATE_DROP_WAIVED — OTP waived after customer confirmed gate drop
  // ---------------------------------------------------------------------------
  if (order.handover_mode === "GATE_DROP_WAIVED" && params.gateDropComplete) {
    const nowIso = new Date().toISOString();
    const { data: updated, error: updateError } = await admin
      .from("orders")
      .update({
        status: "DELIVERED",
        delivered_at: nowIso,
      })
      .eq("id", order.id)
      .eq("driver_id", params.driverId)
      .eq("status", "OUT_FOR_DELIVERY")
      .select("id, order_code, status, handover_mode")
      .maybeSingle();

    if (updateError) {
      return NextResponse.json(
        { error: updateError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    if (!updated) {
      return NextResponse.json(
        { error: "Order was already completed.", code: "ALREADY_DELIVERED" },
        { status: 409 }
      );
    }

    await creditDriverAndUpdateSplit(" (gate drop waived)");

    return NextResponse.json(
      {
        delivered: true,
        already_delivered: false,
        order_code: order.order_code,
        handover_mode: "GATE_DROP_WAIVED",
        earned_paise: totalDriverCreditPaise,
        delivery_earning_paise: driverEarningPaise,
        tip_paise: tipPaise,
      },
      { status: 200 }
    );
  }

  // ---------------------------------------------------------------------------
  // Path 1 (ALL_ITEMS_CONFIRMED) & Path 2 (DOORSTEP_ISSUE_OTP)
  // ---------------------------------------------------------------------------
  if (!order.otp_unlocked_at) {
    return NextResponse.json(
      {
        error:
          order.handover_mode === "DOORSTEP_ISSUE_OTP"
            ? "Upload the open-bag dispute photo first to unlock the customer's Issue/Return OTP."
            : "Customer has not unlocked their Delivery OTP yet. Ask them to check items and tick the confirmation box, or wait for the 3-minute timer.",
        code: "OTP_NOT_UNLOCKED",
      },
      { status: 409 }
    );
  }

  const providedOtp = (params.deliveryOtp ?? "").trim();
  if (!/^\d{4}$/.test(providedOtp)) {
    return NextResponse.json(
      {
        error: "Delivery OTP must be exactly 4 digits.",
        code: "VALIDATION_ERROR",
      },
      { status: 400 }
    );
  }

  const limit = checkRateLimit(`complete-otp:${params.driverId}:${order.id}`, {
    maxRequests: 10,
    windowMs: OTP_LOCKOUT_MS,
  });
  if (!limit.allowed) {
    return rateLimitExceededResponse(limit.retryAfterSeconds);
  }

  const { data: otpData, error: otpFetchError } = await admin
    .from("order_delivery_otps")
    .select("order_id, otp_code, otp_type, failed_attempts, locked_until")
    .eq("order_id", order.id)
    .maybeSingle();

  if (otpFetchError) {
    return NextResponse.json(
      { error: otpFetchError.message, code: "DB_ERROR" },
      { status: 500 }
    );
  }

  const otpRow = otpData as OtpRowForVerify | null;
  if (!otpRow) {
    return NextResponse.json(
      {
        error: "Delivery OTP not found for this order.",
        code: "OTP_UNAVAILABLE",
      },
      { status: 409 }
    );
  }

  const nowMs = Date.now();
  if (otpRow.locked_until) {
    const lockedUntilMs = Date.parse(otpRow.locked_until);
    if (Number.isFinite(lockedUntilMs) && lockedUntilMs > nowMs) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((lockedUntilMs - nowMs) / 1000)
      );
      return NextResponse.json(
        {
          error: "Too many failed OTP attempts. Locked for 15 minutes.",
          code: "OTP_ATTEMPTS_EXCEEDED",
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(retryAfterSeconds),
          },
        }
      );
    }
  }

  if (!otpMatches(providedOtp, otpRow.otp_code)) {
    const { data: failData, error: failRpcError } = await admin.rpc(
      "record_delivery_otp_failure",
      {
        p_order_id: order.id,
        p_max_attempts: MAX_OTP_FAILED_ATTEMPTS,
        p_lock_minutes: Math.floor(OTP_LOCKOUT_MS / 60_000),
      }
    );

    const failRow = (Array.isArray(failData) ? failData[0] : failData) as {
      failed_attempts: number;
      locked_until: string | null;
    } | null;

    if (failRpcError || !failRow) {
      return NextResponse.json(
        {
          error: failRpcError?.message ?? "Failed to record OTP attempt.",
          code: "DB_ERROR",
        },
        { status: 500 }
      );
    }

    if (failRow.failed_attempts >= MAX_OTP_FAILED_ATTEMPTS) {
      const lockedMs = failRow.locked_until
        ? Date.parse(failRow.locked_until)
        : nowMs + OTP_LOCKOUT_MS;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil(
          ((Number.isFinite(lockedMs) ? lockedMs : nowMs + OTP_LOCKOUT_MS) -
            nowMs) /
            1000
        )
      );
      return NextResponse.json(
        {
          error: "Too many failed OTP attempts. Locked for 15 minutes.",
          code: "OTP_ATTEMPTS_EXCEEDED",
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(retryAfterSeconds),
          },
        }
      );
    }

    return NextResponse.json(
      {
        error: "Incorrect 4-digit delivery OTP.",
        code: "INVALID_DELIVERY_OTP",
        attempts_remaining: Math.max(
          0,
          MAX_OTP_FAILED_ATTEMPTS - failRow.failed_attempts
        ),
      },
      { status: 400 }
    );
  }

  const nowIso = new Date().toISOString();
  const { data: updated, error: updateError } = await admin
    .from("orders")
    .update({
      status: "DELIVERED",
      delivered_at: nowIso,
      otp_verified_at: nowIso,
    })
    .eq("id", order.id)
    .eq("driver_id", params.driverId)
    .eq("status", "OUT_FOR_DELIVERY")
    .select("id, order_code, status, handover_mode")
    .maybeSingle();

  if (updateError) {
    return NextResponse.json(
      { error: updateError.message, code: "DB_ERROR" },
      { status: 500 }
    );
  }

  if (!updated) {
    return NextResponse.json(
      { error: "Order was already completed.", code: "ALREADY_DELIVERED" },
      { status: 409 }
    );
  }

  await admin
    .from("order_delivery_otps")
    .update({ failed_attempts: 0, locked_until: null })
    .eq("order_id", order.id);

  // Full driver earning + 100% customer tip are always credited immediately on OTP verification
  // (never blocked or deducted at doorstep even for DOORSTEP_ISSUE_OTP).
  await creditDriverAndUpdateSplit("");

  return NextResponse.json(
    {
      delivered: true,
      already_delivered: false,
      order_code: order.order_code,
      handover_mode: order.handover_mode ?? "ALL_ITEMS_CONFIRMED",
      otp_type: otpRow.otp_type ?? "DELIVERY",
      earned_paise: totalDriverCreditPaise,
      delivery_earning_paise: driverEarningPaise,
      tip_paise: tipPaise,
    },
    { status: 200 }
  );
}
