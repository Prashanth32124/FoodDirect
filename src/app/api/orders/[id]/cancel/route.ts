import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { assertPositiveInt } from "@/lib/money";
import {
  DELAY_PROTECTION_CANCEL_MS,
  FREE_CANCEL_GRACE_MS,
} from "@/lib/orders/cancel-policy";
import { createOrGetRefundTicket } from "@/lib/orders/refund-policy";
import {
  disburseInstantPayout,
  formatCancelPayoutIdempotencyKey,
  formatOrderPayoutIdempotencyKey,
} from "@/lib/payments/payouts";
import { createAdminClient } from "@/lib/supabase/admin";
import { creditWalletAtomic, releaseWalletHoldAtomic } from "@/lib/wallet";
import type { OrderStatus, PayoutStatus } from "@/types/database";

const uuidSchema = z.string().uuid();

interface RouteContext {
  params: Promise<{ id: string }>;
}

interface OrderForCancel {
  id: string;
  order_code: string;
  customer_id: string;
  restaurant_id: string;
  driver_id: string | null;
  status: OrderStatus;
  food_base_paise?: number | null;
  food_gst_paise?: number | null;
  food_subtotal_paise: number;
  delivery_base_paise?: number | null;
  delivery_gst_paise?: number | null;
  delivery_fee_paise: number;
  platform_fee_paise: number;
  tip_paise?: number | null;
  wallet_used_paise: number;
  upi_paid_paise: number;
  total_paise: number;
  cancel_stage: string | null;
  accepted_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

interface ExistingTransferRow {
  id: string;
  status: PayoutStatus;
  amount_paise: number;
  pg_transfer_ref: string | null;
  retry_count: number;
  updated_at?: string;
}

interface RestaurantForCancel {
  id: string;
  name: string;
  pg_beneficiary_id: string | null;
}

interface Stage2Settlement {
  customer_refund_paise: number;
  driver_travel_comp_paise: number;
  restaurant_food_retained_paise: number;
  restaurant_payout_status: string;
}

const ORDER_SELECT_COLUMNS =
  "id, order_code, customer_id, restaurant_id, driver_id, status, food_base_paise, food_gst_paise, food_subtotal_paise, delivery_base_paise, delivery_gst_paise, delivery_fee_paise, platform_fee_paise, tip_paise, wallet_used_paise, upi_paid_paise, total_paise, cancel_stage, accepted_at, created_at, updated_at";

const ORDER_RETURNING_COLUMNS =
  "id, order_code, customer_id, restaurant_id, driver_id, status, food_base_paise, food_gst_paise, food_subtotal_paise, delivery_base_paise, delivery_gst_paise, delivery_fee_paise, platform_fee_paise, tip_paise, wallet_used_paise, upi_paid_paise, total_paise, cancel_stage";

async function markSplitRefundedReversed(
  admin: ReturnType<typeof createAdminClient>,
  orderId: string,
  includeRestaurant: boolean
) {
  try {
    const patch: Record<string, string> = { driver_status: "REFUNDED_REVERSED" };
    if (includeRestaurant) {
      patch.restaurant_status = "REFUNDED_REVERSED";
    }
    await admin
      .from("order_settlement_splits")
      .update(patch)
      .eq("order_id", orderId);
  } catch {
    // Non-blocking when splits table isn't mocked in legacy tests
  }
}

/**
 * Settles Stage 2 post-accept cancellation wallet & restaurant food-prep payout side effects.
 * CRITICAL (Guard #1): Always pass the post-UPDATE returned order row so `order.driver_id`
 * reflects any driver who claimed the order concurrently mid-request.
 */
async function settleStage2SideEffects(
  admin: ReturnType<typeof createAdminClient>,
  order: OrderForCancel
): Promise<Stage2Settlement> {
  const foodBasePaise =
    typeof order.food_base_paise === "number" && order.food_base_paise > 0
      ? order.food_base_paise
      : order.food_subtotal_paise;
  const deliveryBasePaise =
    typeof order.delivery_base_paise === "number"
      ? order.delivery_base_paise
      : order.delivery_fee_paise;

  const settlement: Stage2Settlement = {
    customer_refund_paise: 0,
    driver_travel_comp_paise: 0,
    restaurant_food_retained_paise: foodBasePaise,
    restaurant_payout_status: "SKIPPED",
  };

  // Always refund 100% of customer's tip on pre-delivery cancellation (never deduct TRAVEL_COMP from tip)
  const tipPaise =
    typeof order.tip_paise === "number" && order.tip_paise > 0
      ? Math.trunc(order.tip_paise)
      : 0;
  if (tipPaise > 0) {
    await creditWalletAtomic({
      userId: order.customer_id,
      amountPaise: tipPaise,
      entryType: "CREDIT",
      orderId: order.id,
      note: `100% Tip refund for cancelled order ${order.order_code}`,
      idempotencyKey: `refund_tip_${order.id}`,
    });
    settlement.customer_refund_paise += tipPaise;
  }

  await markSplitRefundedReversed(admin, order.id, false);

  // Driver Travel Compensation (base fee only, excluding GST & tip) vs Unused Delivery Fee Refund (full inclusive fee)
  if (order.driver_id) {
    if (deliveryBasePaise > 0) {
      await creditWalletAtomic({
        userId: order.driver_id,
        amountPaise: deliveryBasePaise,
        entryType: "TRAVEL_COMP",
        orderId: order.id,
        note: `Driver travel compensation for cancelled order ${order.order_code}`,
        idempotencyKey: `travel_comp_${order.id}`,
      });
      settlement.driver_travel_comp_paise = deliveryBasePaise;
    }
  } else if (order.delivery_fee_paise > 0) {
    await creditWalletAtomic({
      userId: order.customer_id,
      amountPaise: order.delivery_fee_paise,
      entryType: "CREDIT",
      orderId: order.id,
      note: `Unused delivery fee refund for cancelled order ${order.order_code}`,
      idempotencyKey: `refund_unused_delivery_${order.id}`,
    });
    settlement.customer_refund_paise = order.delivery_fee_paise;
  }

  // Restaurant Food-Prep Protection via Cashfree-safe 39-char `cancel_<uuidNoHyphens>` key
  // Settles ONLY foodBasePaise (excludes 5% GST)
  if (foodBasePaise > 0) {
    assertPositiveInt(foodBasePaise, "food_base_paise");
    const cancelKey = formatCancelPayoutIdempotencyKey(order.id);

    const { data: existingData } = await admin
      .from("payout_transfers")
      .select("id, status, amount_paise, pg_transfer_ref, retry_count, updated_at")
      .eq("idempotency_key", cancelKey)
      .maybeSingle();

    const existingTransfer = existingData as ExistingTransferRow | null;

    if (
      existingTransfer?.status === "SUCCESS" ||
      existingTransfer?.status === "MANUAL_PAID"
    ) {
      settlement.restaurant_payout_status = existingTransfer.status;
      return settlement;
    }

    if (existingTransfer?.status === "INITIATED") {
      settlement.restaurant_payout_status = "INITIATED";
      return settlement;
    }

    const { data: restData } = await admin
      .from("restaurants")
      .select("id, name, pg_beneficiary_id")
      .eq("id", order.restaurant_id)
      .maybeSingle();

    const restaurant = restData as RestaurantForCancel | null;
    const beneficiaryId = restaurant?.pg_beneficiary_id?.trim() ?? "";

    if (beneficiaryId.length === 0) {
      if (existingTransfer) {
        await admin
          .from("payout_transfers")
          .update({
            status: "FAILED",
            last_error: "MERCHANT_PAYOUT_NOT_CONFIGURED",
          })
          .eq("id", existingTransfer.id);
      } else {
        await admin.from("payout_transfers").insert({
          order_id: order.id,
          recipient_type: "RESTAURANT",
          recipient_id: order.restaurant_id,
          amount_paise: foodBasePaise,
          status: "FAILED",
          retry_count: 0,
          last_error: "MERCHANT_PAYOUT_NOT_CONFIGURED",
          idempotency_key: cancelKey,
        });
      }
      settlement.restaurant_payout_status = "FAILED";
      return settlement;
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
        settlement.restaurant_payout_status = "INITIATED";
        return settlement;
      }
      transferId = existingTransfer.id;
    } else {
      const { data: inserted, error: insertError } = await admin
        .from("payout_transfers")
        .insert({
          order_id: order.id,
          recipient_type: "RESTAURANT",
          recipient_id: restaurant?.id ?? order.restaurant_id,
          amount_paise: foodBasePaise,
          status: "INITIATED",
          retry_count: 0,
          idempotency_key: cancelKey,
        })
        .select("id")
        .single();

      if (insertError || !inserted) {
        if (
          insertError?.message.toLowerCase().includes("duplicate") ||
          insertError?.code === "23505"
        ) {
          settlement.restaurant_payout_status = "INITIATED";
          return settlement;
        }
        settlement.restaurant_payout_status = "FAILED";
        return settlement;
      }
      transferId = inserted.id as string;
    }

    let payoutResult;
    try {
      payoutResult = await disburseInstantPayout({
        beneficiaryId,
        amountPaise: foodBasePaise,
        idempotencyKey: cancelKey,
        orderCode: order.order_code,
        restaurantName: restaurant?.name ?? "Restaurant",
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

    if (payoutResult.ok) {
      await admin
        .from("payout_transfers")
        .update({
          status: "SUCCESS",
          pg_transfer_ref: payoutResult.pg_transfer_ref,
          last_error: null,
        })
        .eq("id", transferId);
      settlement.restaurant_payout_status = "SUCCESS";
    } else {
      await admin
        .from("payout_transfers")
        .update({
          status: "RETRY",
          retry_count: prevRetryCount + 1,
          last_error: payoutResult.error,
        })
        .eq("id", transferId);
      settlement.restaurant_payout_status = "RETRY";
    }
  }

  return settlement;
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const user = await requireRole(request, ["customer"]);

    const { id } = await context.params;
    const validId = uuidSchema.safeParse(id);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid order ID (must be UUID).", code: "INVALID_ID" },
        { status: 400 }
      );
    }

    let unpaidOnly = false;
    try {
      const contentType = request.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        const body = (await request.json().catch(() => null)) as {
          unpaid_only?: unknown;
        } | null;
        unpaidOnly = body?.unpaid_only === true;
      }
    } catch {
      unpaidOnly = false;
    }

    const admin = createAdminClient();
    const { data: orderData, error: fetchError } = await admin
      .from("orders")
      .select(ORDER_SELECT_COLUMNS)
      .eq("id", validId.data)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json(
        { error: fetchError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const order = orderData as OrderForCancel | null;
    if (!order) {
      return NextResponse.json(
        { error: "Order not found.", code: "ORDER_NOT_FOUND" },
        { status: 404 }
      );
    }

    if (order.customer_id !== user.id) {
      return NextResponse.json(
        { error: "You cannot cancel another customer's order.", code: "FORBIDDEN" },
        { status: 403 }
      );
    }

    // -------------------------------------------------------------------------
    // Already Cancelled: Crash-heal any pending idempotent side effects safely
    // -------------------------------------------------------------------------
    if (order.status === "CANCELLED_FREE") {
      let customerRefundPaise = 0;

      if (
        order.cancel_stage === "CUSTOMER_STAGE_1_PRE_PAY" &&
        order.wallet_used_paise > 0
      ) {
        await releaseWalletHoldAtomic({
          userId: order.customer_id,
          amountPaise: order.wallet_used_paise,
          orderId: order.id,
          note: `Released wallet hold on pre-payment cancellation for ${order.order_code}`,
          idempotencyKey: `release_cancel_${order.id}`,
        });
        customerRefundPaise = order.wallet_used_paise;
      } else if (
        order.cancel_stage === "PAYMENT_FAILED" &&
        order.wallet_used_paise > 0
      ) {
        await releaseWalletHoldAtomic({
          userId: order.customer_id,
          amountPaise: order.wallet_used_paise,
          orderId: order.id,
          note: `Released wallet hold after failed payment for ${order.order_code}`,
          idempotencyKey: `release_fail_${order.id}`,
        });
        customerRefundPaise = order.wallet_used_paise;
      } else if (
        order.cancel_stage === "PAYMENT_EXPIRED" &&
        order.wallet_used_paise > 0
      ) {
        await releaseWalletHoldAtomic({
          userId: order.customer_id,
          amountPaise: order.wallet_used_paise,
          orderId: order.id,
          note: `Released wallet hold after expired payment for ${order.order_code}`,
          idempotencyKey: `release_exp_${order.id}`,
        });
        customerRefundPaise = order.wallet_used_paise;
      } else if (
        (order.cancel_stage === "CUSTOMER_STAGE_1_FREE" ||
          order.cancel_stage === "MERCHANT_OUT_OF_STOCK" ||
          order.cancel_stage === "MERCHANT_TIMEOUT") &&
        order.total_paise > 0
      ) {
        await creditWalletAtomic({
          userId: order.customer_id,
          amountPaise: order.total_paise,
          entryType: "CREDIT",
          orderId: order.id,
          note: `100% Stage 1 free cancellation refund for ${order.order_code}`,
          idempotencyKey: `refund_free_${order.id}`,
        });
        customerRefundPaise = order.total_paise;
      }

      return NextResponse.json(
        {
          cancelled: true,
          already_cancelled: true,
          status: order.status,
          cancel_stage: order.cancel_stage,
          customer_refund_paise: customerRefundPaise,
          driver_travel_comp_paise: 0,
          restaurant_food_retained_paise: 0,
        },
        { status: 200 }
      );
    }

    if (order.status === "CANCELLED_POST_ACCEPT") {
      const settlement = await settleStage2SideEffects(admin, order);
      return NextResponse.json(
        {
          cancelled: true,
          already_cancelled: true,
          status: order.status,
          cancel_stage: order.cancel_stage,
          ...settlement,
        },
        { status: 200 }
      );
    }

    // Strict guard for Razorpay "Cancel & Return": never cancel an already-paid/progressed order
    if (unpaidOnly && order.status !== "CREATED") {
      return NextResponse.json(
        {
          error:
            "This order has already been paid or progressed and cannot be cancelled as unpaid.",
          code: "ORDER_ALREADY_PAID",
          status: order.status,
        },
        { status: 409 }
      );
    }

    // -------------------------------------------------------------------------
    // Rule 5 (90-Min Delay Protection) & Rule 1 (60-Second Free Cancel Window)
    // -------------------------------------------------------------------------
    const createdMs = order.created_at ? Date.parse(order.created_at) : Number.NaN;
    const elapsedMs = Number.isFinite(createdMs)
      ? Math.max(0, Date.now() - createdMs)
      : 0;
    const isDelay90m =
      order.status !== "CREATED" &&
      order.status !== "DELIVERED" &&
      Number.isFinite(createdMs) &&
      elapsedMs >= DELAY_PROTECTION_CANCEL_MS;
    const isWithin60sGrace =
      order.status === "CONFIRMED" &&
      order.driver_id === null &&
      Boolean(order.accepted_at) &&
      Number.isFinite(createdMs) &&
      elapsedMs <= FREE_CANCEL_GRACE_MS;

    if (isDelay90m || isWithin60sGrace) {
      const freeStage = isDelay90m
        ? "DELAY_90M_FREE_CANCEL"
        : "CUSTOMER_STAGE_1_FREE_60S";
      const { data: updatedData, error: updateErr } = await admin
        .from("orders")
        .update({
          status: "CANCELLED_FREE",
          cancel_stage: freeStage,
        })
        .eq("id", order.id)
        .eq("status", order.status)
        .select(ORDER_RETURNING_COLUMNS)
        .maybeSingle();

      if (updateErr) {
        return NextResponse.json(
          { error: updateErr.message, code: "DB_ERROR" },
          { status: 500 }
        );
      }
      const updated = updatedData as OrderForCancel | null;
      if (!updated) {
        return NextResponse.json(
          {
            error: "Order state changed concurrently. Please refresh and try again.",
            code: "ORDER_STATE_CHANGED",
          },
          { status: 409 }
        );
      }

      await creditWalletAtomic({
        userId: updated.customer_id,
        amountPaise: updated.total_paise,
        entryType: "CREDIT",
        orderId: updated.id,
        note: isDelay90m
          ? `100% penalty-free delay protection refund for ${updated.order_code}`
          : `100% free cancellation (within 60s window) for ${updated.order_code}`,
        idempotencyKey: `refund_free_${updated.id}`,
      });

      await markSplitRefundedReversed(admin, updated.id, true);

      await createOrGetRefundTicket(admin, {
        orderId: updated.id,
        customerId: updated.customer_id,
        issueType: freeStage,
        refundAmountPaise: updated.total_paise,
        destination: "WALLET",
        status: "CREDITED",
        faultParty: isDelay90m ? "PLATFORM" : "CUSTOMER",
        priority: isDelay90m ? 1 : 2,
        notes: isDelay90m
          ? "Order exceeded 90 minutes — 100% penalty-free refund credited."
          : "Cancelled within 60-second grace window — 100% refund credited.",
        idempotencyKey: `refund_free_${updated.id}`,
        resolvedAt: new Date().toISOString(),
      });

      return NextResponse.json(
        {
          cancelled: true,
          already_cancelled: false,
          status: "CANCELLED_FREE",
          cancel_stage: freeStage,
          customer_refund_paise: updated.total_paise,
          driver_travel_comp_paise: 0,
          restaurant_food_retained_paise: 0,
        },
        { status: 200 }
      );
    }

    // -------------------------------------------------------------------------
    // Non-Cancellable States
    // -------------------------------------------------------------------------
    if (
      order.status === "QR_SCANNED_PAID" ||
      order.status === "OUT_FOR_DELIVERY" ||
      order.status === "DELIVERED"
    ) {
      return NextResponse.json(
        {
          error: "Order cannot be cancelled after counter payment or pickup.",
          code: "ORDER_CANNOT_BE_CANCELLED",
        },
        { status: 409 }
      );
    }

    // -------------------------------------------------------------------------
    // Stage 1A: Unpaid / Pending UPI (`CREATED`)
    // -------------------------------------------------------------------------
    if (order.status === "CREATED") {
      const { data: updatedData, error: updateErr } = await admin
        .from("orders")
        .update({
          status: "CANCELLED_FREE",
          cancel_stage: "CUSTOMER_STAGE_1_PRE_PAY",
        })
        .eq("id", order.id)
        .eq("status", "CREATED")
        .select(ORDER_RETURNING_COLUMNS)
        .maybeSingle();

      if (updateErr) {
        return NextResponse.json(
          { error: updateErr.message, code: "DB_ERROR" },
          { status: 500 }
        );
      }

      // Guard #3: 0 rows updated means concurrent transition — abort with zero side effects
      const updated = updatedData as OrderForCancel | null;
      if (!updated) {
        return NextResponse.json(
          {
            error: "Order state changed concurrently. Please refresh and try again.",
            code: "ORDER_STATE_CHANGED",
          },
          { status: 409 }
        );
      }

      if (updated.wallet_used_paise > 0) {
        await releaseWalletHoldAtomic({
          userId: updated.customer_id,
          amountPaise: updated.wallet_used_paise,
          orderId: updated.id,
          note: `Released wallet hold on pre-payment cancellation for ${updated.order_code}`,
          idempotencyKey: `release_cancel_${updated.id}`,
        });
      }

      return NextResponse.json(
        {
          cancelled: true,
          already_cancelled: false,
          status: "CANCELLED_FREE",
          cancel_stage: "CUSTOMER_STAGE_1_PRE_PAY",
          customer_refund_paise: updated.wallet_used_paise,
          driver_travel_comp_paise: 0,
          restaurant_food_retained_paise: 0,
        },
        { status: 200 }
      );
    }

    // -------------------------------------------------------------------------
    // Stage 1B: Paid Escrow before Restaurant Confirmation (`PAID_ESCROW`)
    // -------------------------------------------------------------------------
    if (order.status === "PAID_ESCROW") {
      const { data: updatedData, error: updateErr } = await admin
        .from("orders")
        .update({
          status: "CANCELLED_FREE",
          cancel_stage: "CUSTOMER_STAGE_1_FREE",
        })
        .eq("id", order.id)
        .eq("status", "PAID_ESCROW")
        .select(ORDER_RETURNING_COLUMNS)
        .maybeSingle();

      if (updateErr) {
        return NextResponse.json(
          { error: updateErr.message, code: "DB_ERROR" },
          { status: 500 }
        );
      }

      // Guard #3: 0 rows updated means concurrent transition — abort with zero side effects
      const updated = updatedData as OrderForCancel | null;
      if (!updated) {
        return NextResponse.json(
          {
            error: "Order state changed concurrently. Please refresh and try again.",
            code: "ORDER_STATE_CHANGED",
          },
          { status: 409 }
        );
      }

      await creditWalletAtomic({
        userId: updated.customer_id,
        amountPaise: updated.total_paise,
        entryType: "CREDIT",
        orderId: updated.id,
        note: `100% Stage 1 free cancellation refund for ${updated.order_code}`,
        idempotencyKey: `refund_free_${updated.id}`,
      });

      await markSplitRefundedReversed(admin, updated.id, true);

      await createOrGetRefundTicket(admin, {
        orderId: updated.id,
        customerId: updated.customer_id,
        issueType: "CUSTOMER_STAGE_1_FREE",
        refundAmountPaise: updated.total_paise,
        destination: "WALLET",
        status: "CREDITED",
        faultParty: "CUSTOMER",
        priority: 2,
        notes: "100% free cancellation before restaurant acceptance.",
        idempotencyKey: `refund_free_${updated.id}`,
        resolvedAt: new Date().toISOString(),
      });

      return NextResponse.json(
        {
          cancelled: true,
          already_cancelled: false,
          status: "CANCELLED_FREE",
          cancel_stage: "CUSTOMER_STAGE_1_FREE",
          customer_refund_paise: updated.total_paise,
          driver_travel_comp_paise: 0,
          restaurant_food_retained_paise: 0,
        },
        { status: 200 }
      );
    }

    // -------------------------------------------------------------------------
    // Stage 2: Post-Accept (`CONFIRMED`, `DRIVER_ASSIGNED`, `DRIVER_AT_RESTAURANT`)
    // -------------------------------------------------------------------------
    // Guard #2: Reject if a Counter QR payout transfer (`payout_<uuidNoHyphens>`)
    // already exists in INITIATED, SUCCESS, or RETRY so we never trigger dual payouts.
    const qrPayoutKey = formatOrderPayoutIdempotencyKey(order.id);
    const { data: existingQrPayoutData, error: qrCheckError } = await admin
      .from("payout_transfers")
      .select("id, status")
      .eq("idempotency_key", qrPayoutKey)
      .maybeSingle();

    if (qrCheckError) {
      return NextResponse.json(
        { error: qrCheckError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const existingQrPayout = existingQrPayoutData as {
      id: string;
      status: PayoutStatus;
    } | null;

    if (
      existingQrPayout &&
      (existingQrPayout.status === "INITIATED" ||
        existingQrPayout.status === "SUCCESS" ||
        existingQrPayout.status === "RETRY" ||
        existingQrPayout.status === "MANUAL_PAID")
    ) {
      return NextResponse.json(
        {
          error:
            "Counter QR payout has already been initiated or settled for this order.",
          code: "ORDER_CANNOT_BE_CANCELLED",
        },
        { status: 409 }
      );
    }

    const { data: updatedData, error: updateErr } = await admin
      .from("orders")
      .update({
        status: "CANCELLED_POST_ACCEPT",
        cancel_stage: "CUSTOMER_STAGE_2_TRAVEL_COMP",
      })
      .eq("id", order.id)
      .in("status", ["CONFIRMED", "DRIVER_ASSIGNED", "DRIVER_AT_RESTAURANT"])
      .select(ORDER_RETURNING_COLUMNS)
      .maybeSingle();

    if (updateErr) {
      return NextResponse.json(
        { error: updateErr.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    // Guard #3: 0 rows updated means concurrent transition — abort with zero side effects
    const updatedOrder = updatedData as OrderForCancel | null;
    if (!updatedOrder) {
      return NextResponse.json(
        {
          error: "Order state changed concurrently. Please refresh and try again.",
          code: "ORDER_STATE_CHANGED",
        },
        { status: 409 }
      );
    }

    // Guard #1: Read `driver_id` strictly from `updatedOrder` (post-UPDATE returned row)
    const settlement = await settleStage2SideEffects(admin, updatedOrder);

    return NextResponse.json(
      {
        cancelled: true,
        already_cancelled: false,
        status: "CANCELLED_POST_ACCEPT",
        cancel_stage: "CUSTOMER_STAGE_2_TRAVEL_COMP",
        ...settlement,
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
