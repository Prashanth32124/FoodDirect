import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import {
  formatStructuredDeliveryAddress,
  structuredDeliveryAddressSchema,
  toNullableOrderAddressColumns,
  validateStructuredDeliveryAddress,
} from "@/lib/delivery-address";
import { dispatchMerchantNewOrderAlert } from "@/lib/notifications";
import { getOrderingHoursStatus } from "@/lib/orders/ordering-hours";
import {
  createEscrowCheckoutSession,
  getAppBaseUrl,
  getPaymentMode,
  getPaymentProvider,
  PaymentGatewayConfigError,
} from "@/lib/payments/provider";
import { computeOrderSettlementSplit } from "@/lib/payments/payu-split";
import {
  buildAuthoritativeQuote,
  MAX_ITEM_QTY,
  MAX_QUOTE_ITEMS,
  MAX_TIP_PAISE,
  MIN_CUSTOM_TIP_PAISE,
  PricingError,
} from "@/lib/pricing";
import { checkRateLimit, rateLimitExceededResponse } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { isVerifiedPhoneNumber } from "@/lib/whatsapp-verify";
import {
  captureWalletHoldAtomic,
  creditWalletAtomic,
  holdWalletAtomic,
  releaseWalletHoldAtomic,
  WalletError,
} from "@/lib/wallet";

const ORDER_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generateOrderCode(): string {
  let code = "";
  for (let i = 0; i < 6; i += 1) {
    code += ORDER_CODE_ALPHABET[crypto.randomInt(0, ORDER_CODE_ALPHABET.length)];
  }
  return `FD-${code}`;
}

const createOrderSchema = z
  .object({
    restaurant_id: z.string().uuid(),
    items: z
      .array(
        z.object({
          menu_item_id: z.string().uuid(),
          qty: z.number().int().min(1).max(MAX_ITEM_QTY),
        })
      )
      .min(1)
      .max(MAX_QUOTE_ITEMS),
    delivery_address: z.string().trim().max(400).optional(),
    use_wallet: z.boolean().default(false),
    wallet_only: z.boolean().default(false),
    tip_paise: z
      .number()
      .finite()
      .int()
      .refine(
        (v) => v === 0 || (v >= MIN_CUSTOM_TIP_PAISE && v <= MAX_TIP_PAISE),
        {
          message: `Tip must be ₹0 or between ₹${MIN_CUSTOM_TIP_PAISE / 100} and ₹${MAX_TIP_PAISE / 100}.`,
        }
      )
      .optional(),
    client_idempotency_key: z.string().trim().min(1).max(128).optional(),
  })
  .and(structuredDeliveryAddressSchema);

function maskOrderForResponse<T extends Record<string, unknown>>(order: T) {
  const { delivery_otp: _ignoredOtp, ...safeOrder } = order;
  void _ignoredOtp;
  return { ...safeOrder, delivery_otp: null };
}

function buildIdempotentOrderResponse(existingOrder: Record<string, unknown>) {
  const mode = getPaymentMode();
  const provider = getPaymentProvider();
  const upiPaidPaise =
    typeof existingOrder.upi_paid_paise === "number"
      ? existingOrder.upi_paid_paise
      : 0;
  const status =
    typeof existingOrder.status === "string" ? existingOrder.status : "";
  const id = typeof existingOrder.id === "string" ? existingOrder.id : "";
  const requiresPayment = upiPaidPaise > 0 && status === "CREATED";
  const persistedSessionId =
    typeof existingOrder.pg_payment_session_id === "string" &&
    existingOrder.pg_payment_session_id.trim().length > 0
      ? existingOrder.pg_payment_session_id
      : null;
  const isRazorpay = provider === "razorpay";
  const isPayu = provider === "payu";
  const keyId = isRazorpay
    ? process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID?.trim() ||
      process.env.RAZORPAY_KEY_ID?.trim() ||
      null
    : null;

  return NextResponse.json(
    {
      order: maskOrderForResponse(existingOrder),
      idempotent: true,
      payment: requiresPayment
        ? {
            required: true,
            mode,
            provider,
            payment_session_id:
              persistedSessionId ??
              (mode === "mock" ? `mock_session_${id}` : null),
            payment_url:
              isPayu && persistedSessionId
                ? `${getAppBaseUrl()}/pay/payu/${encodeURIComponent(persistedSessionId)}`
                : isRazorpay && persistedSessionId
                  ? `${getAppBaseUrl()}/pay/razorpay/${encodeURIComponent(persistedSessionId)}`
                  : null,
            upi_payable_paise: upiPaidPaise,
            ...(isRazorpay
              ? {
                  razorpay_order_id: persistedSessionId,
                  amount: upiPaidPaise,
                  currency: "INR",
                  key_id: keyId,
                }
              : {}),
          }
        : {
            required: false,
          },
    },
    { status: 200 }
  );
}

export async function POST(request: Request) {
  try {
    const user = await requireRole(request, ["customer"]);

    const limit = checkRateLimit(`orders-create:${user.id}`, {
      maxRequests: 10,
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

    const parsed = createOrderSchema.safeParse(rawBody);
    if (!parsed.success) {
      const addressValidation = validateStructuredDeliveryAddress(rawBody);
      const fieldErrors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] ? String(issue.path[0]) : "request";
        if (!fieldErrors[key]) fieldErrors[key] = issue.message;
      }
      if (!addressValidation.valid) {
        Object.assign(fieldErrors, addressValidation.fieldErrors);
      }
      return NextResponse.json(
        {
          error:
            (!addressValidation.valid ? addressValidation.message : null) ??
            Object.values(fieldErrors)[0] ??
            "Invalid order request.",
          code: !addressValidation.valid ? "INVALID_ADDRESS" : "VALIDATION_ERROR",
          field_errors: fieldErrors,
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const validatedAddress = validateStructuredDeliveryAddress(parsed.data);
    if (!validatedAddress.valid) {
      return NextResponse.json(
        {
          error: validatedAddress.message,
          code: "INVALID_ADDRESS",
          field_errors: validatedAddress.fieldErrors,
        },
        { status: 400 }
      );
    }

    const canonicalDeliveryAddress = formatStructuredDeliveryAddress(
      validatedAddress.data
    );

    const admin = createAdminClient();

    // Require verified WhatsApp/OTP phone number before customer checkout
    if (process.env.REQUIRE_VERIFIED_PHONE_FOR_CHECKOUT !== "false") {
      const { data: dbUser } = await admin
        .from("users")
        .select("phone, phone_verified")
        .eq("id", user.id)
        .maybeSingle();

      const isPhoneVerified = dbUser
        ? Boolean(dbUser.phone_verified) &&
          isVerifiedPhoneNumber(
            typeof dbUser.phone === "string" ? dbUser.phone : null
          )
        : Boolean(user.phone_verified) && isVerifiedPhoneNumber(user.phone);

      if (!isPhoneVerified) {
        return NextResponse.json(
          {
            error:
              "Verify your phone number on WhatsApp before placing an order.",
            code: "PHONE_VERIFICATION_REQUIRED",
          },
          { status: 403 }
        );
      }
    }

    const clientIdempotencyKey = parsed.data.client_idempotency_key ?? null;

    // Live ordering-hours guardrail: pause new checkouts 30 mins before support closes
    const hoursStatus = await getOrderingHoursStatus(admin);
    if (!hoursStatus.ordering_open) {
      return NextResponse.json(
        {
          error:
            hoursStatus.reason ??
            "Ordering is currently paused outside live support hours.",
          code: "ORDERING_HOURS_CLOSED",
          ordering_hours: hoursStatus,
        },
        { status: 403 }
      );
    }

    if (clientIdempotencyKey) {
      const { data: existingOrder } = await admin
        .from("orders")
        .select("*")
        .eq("customer_id", user.id)
        .eq("client_idempotency_key", clientIdempotencyKey)
        .maybeSingle();

      if (existingOrder) {
        return buildIdempotentOrderResponse(
          existingOrder as Record<string, unknown>
        );
      }
    }

    // Free manual entry: never block checkout on external geocoder mismatch.
    // Valid GPS/map pin + basic non-empty delivery text were already verified above.
    const orderAddressCols = toNullableOrderAddressColumns(validatedAddress.data);

    // Re-compute authoritative pricing strictly from DB (zero client trust)
    const quote = await buildAuthoritativeQuote({
      restaurantId: parsed.data.restaurant_id,
      items: parsed.data.items,
      deliveryLat: parsed.data.delivery_lat,
      deliveryLng: parsed.data.delivery_lng,
      tipPaise: parsed.data.tip_paise,
    });

    // Determine wallet split (and enforce strict wallet-first gate when requested)
    let walletUsedPaise = 0;
    if (parsed.data.use_wallet || parsed.data.wallet_only) {
      await admin
        .from("wallet_accounts")
        .upsert(
          { user_id: user.id },
          { onConflict: "user_id", ignoreDuplicates: true }
        );

      const { data: wallet } = await admin
        .from("wallet_accounts")
        .select("cached_balance_paise")
        .eq("user_id", user.id)
        .maybeSingle();

      const cachedPaise =
        typeof wallet?.cached_balance_paise === "number"
          ? wallet.cached_balance_paise
          : 0;

      if (parsed.data.wallet_only && cachedPaise < quote.total_paise) {
        return NextResponse.json(
          {
            error: "Insufficient wallet balance — please add funds",
            code: "INSUFFICIENT_WALLET_BALANCE",
            required_paise: quote.total_paise,
            available_paise: cachedPaise,
          },
          { status: 400 }
        );
      }

      walletUsedPaise = parsed.data.wallet_only
        ? quote.total_paise
        : Math.min(cachedPaise, quote.total_paise);
    }

    const upiPaidPaise = quote.total_paise - walletUsedPaise;
    const orderId = crypto.randomUUID();
    const orderCode = generateOrderCode();
    const deliveryOtp = String(crypto.randomInt(1000, 10000));

    const { data: createdOrder, error: orderInsertError } = await admin
      .from("orders")
      .insert({
        id: orderId,
        order_code: orderCode,
        customer_id: user.id,
        restaurant_id: quote.restaurant_id,
        driver_id: null,
        status: "CREATED",
        delivery_address: canonicalDeliveryAddress,
        delivery_lat: validatedAddress.data.delivery_lat,
        delivery_lng: validatedAddress.data.delivery_lng,
        ...orderAddressCols,
        distance_meters: quote.distance_meters,
        food_base_paise: quote.food_base_paise,
        food_gst_paise: quote.food_gst_paise,
        food_subtotal_paise: quote.food_subtotal_paise,
        delivery_base_paise: quote.delivery_base_paise,
        delivery_gst_paise: quote.delivery_gst_paise,
        delivery_fee_paise: quote.delivery_fee_paise,
        platform_fee_paise: quote.platform_fee_paise,
        tip_paise: quote.tip_paise,
        wallet_used_paise: walletUsedPaise,
        upi_paid_paise: upiPaidPaise,
        total_paise: quote.total_paise,
        client_idempotency_key: clientIdempotencyKey,
      })
      .select("*")
      .single();

    if (orderInsertError || !createdOrder) {
      const isUniqueViolation =
        orderInsertError?.code === "23505" ||
        (orderInsertError?.message ?? "").includes("idx_orders_customer_idempotency") ||
        (orderInsertError?.message ?? "").toLowerCase().includes("duplicate key");

      if (clientIdempotencyKey && isUniqueViolation) {
        const { data: existingOrder } = await admin
          .from("orders")
          .select("*")
          .eq("customer_id", user.id)
          .eq("client_idempotency_key", clientIdempotencyKey)
          .maybeSingle();

        if (existingOrder) {
          return buildIdempotentOrderResponse(
            existingOrder as Record<string, unknown>
          );
        }
      }

      return NextResponse.json(
        {
          error: orderInsertError?.message ?? "Failed to create order.",
          code: "DB_ERROR",
        },
        { status: 500 }
      );
    }

    const { error: otpInsertError } = await admin
      .from("order_delivery_otps")
      .insert({
        order_id: orderId,
        otp_code: deliveryOtp,
        failed_attempts: 0,
        locked_until: null,
      });

    if (otpInsertError) {
      await admin
        .from("orders")
        .update({ status: "CANCELLED_FREE", cancel_stage: "OTP_INSERT_FAILED" })
        .eq("id", orderId);

      return NextResponse.json(
        { error: otpInsertError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const { error: itemsInsertError } = await admin.from("order_items").insert(
      quote.items.map((item) => ({
        order_id: orderId,
        menu_item_id: item.menu_item_id,
        item_name_snapshot: item.name,
        qty: item.qty,
        unit_base_price_paise: item.unit_base_price_paise,
        unit_gst_paise: item.unit_gst_paise,
        unit_price_paise: item.unit_price_paise,
      }))
    );

    if (itemsInsertError) {
      await admin
        .from("orders")
        .update({ status: "CANCELLED_FREE", cancel_stage: "ITEMS_INSERT_FAILED" })
        .eq("id", orderId);

      return NextResponse.json(
        { error: itemsInsertError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    // Hold wallet funds atomically if wallet is used
    if (walletUsedPaise > 0) {
      try {
        await holdWalletAtomic({
          userId: user.id,
          amountPaise: walletUsedPaise,
          orderId,
          note: `Escrow hold for order ${orderCode}`,
          idempotencyKey: `hold_${orderId}`,
        });
      } catch (err) {
        await admin
          .from("orders")
          .update({ status: "CANCELLED_FREE", cancel_stage: "WALLET_HOLD_FAILED" })
          .eq("id", orderId);

        if (err instanceof WalletError) {
          return NextResponse.json(
            { error: err.message, code: err.code },
            { status: 409 }
          );
        }
        throw err;
      }
    }

    // 100% Wallet Path: commit capture + PAID_ESCROW BEFORE notifying merchant
    if (upiPaidPaise === 0) {
      try {
        await captureWalletHoldAtomic({
          userId: user.id,
          amountPaise: walletUsedPaise,
          orderId,
          note: `Full wallet settlement for order ${orderCode}`,
          idempotencyKey: `capture_${orderId}`,
        });
      } catch (err) {
        await releaseWalletHoldAtomic({
          userId: user.id,
          amountPaise: walletUsedPaise,
          orderId,
          note: `Release hold after capture failure for ${orderCode}`,
          idempotencyKey: `release_capture_err_${orderId}`,
        }).catch(() => undefined);

        await admin
          .from("orders")
          .update({
            status: "CANCELLED_FREE",
            cancel_stage: "WALLET_CAPTURE_FAILED",
          })
          .eq("id", orderId);

        return NextResponse.json(
          {
            error:
              err instanceof Error
                ? err.message
                : "Failed to lock escrow funds in wallet.",
            code: "WALLET_CAPTURE_FAILED",
          },
          { status: 409 }
        );
      }

      const merchantDeadline = new Date(Date.now() + 3 * 60_000).toISOString();
      const { data: paidOrder, error: paidUpdateError } = await admin
        .from("orders")
        .update({
          status: "PAID_ESCROW",
          merchant_deadline_at: merchantDeadline,
        })
        .eq("id", orderId)
        .select("*")
        .single();

      if (paidUpdateError || !paidOrder) {
        console.error(
          `[FoodDirect][CRITICAL] Failed to mark order ${orderId} as PAID_ESCROW after wallet capture (${walletUsedPaise} paise). Attempting compensating refund.`,
          paidUpdateError
        );
        try {
          await creditWalletAtomic({
            userId: user.id,
            amountPaise: walletUsedPaise,
            entryType: "CREDIT",
            orderId,
            note: `Auto-refund after order status update error for ${orderCode}`,
            idempotencyKey: `refund_capture_err_${orderId}`,
          });
        } catch (refundErr) {
          console.error(
            `[FoodDirect][CRITICAL] Compensating refund FAILED for order ${orderId} (${walletUsedPaise} paise):`,
            refundErr
          );
        }

        await admin
          .from("orders")
          .update({
            status: "CANCELLED_FREE",
            cancel_stage: "POST_CAPTURE_ROLLBACK",
          })
          .eq("id", orderId)
          .then(
            () => undefined,
            (rollbackErr) => {
              console.error(
                `[FoodDirect][CRITICAL] Failed to mark order ${orderId} as POST_CAPTURE_ROLLBACK:`,
                rollbackErr
              );
            }
          );

        return NextResponse.json(
          {
            error:
              paidUpdateError?.message ??
              "Payment could not be finalized; any deducted credits are being refunded.",
            code: "DB_ERROR",
          },
          { status: 500 }
        );
      }

      // Record initial 3-way split (held pending pickup QR & delivery OTP)
      try {
        const split = computeOrderSettlementSplit({
          food_base_paise: quote.food_base_paise,
          food_subtotal_paise: quote.food_subtotal_paise,
          delivery_base_paise: quote.delivery_base_paise,
          delivery_fee_paise: quote.delivery_fee_paise,
          platform_fee_paise: quote.platform_fee_paise,
          tip_paise: quote.tip_paise,
          total_paise: quote.total_paise,
        });
        await admin.from("order_settlement_splits").upsert(
          {
            order_id: orderId,
            restaurant_id: quote.restaurant_id,
            driver_id: null,
            ...split,
            restaurant_status: "HELD_PENDING_PICKUP",
            driver_status: "HELD_PENDING_DELIVERY",
          },
          { onConflict: "order_id", ignoreDuplicates: true }
        );
      } catch {
        // Non-blocking in mock/test environments
      }

      // Notify merchant strictly AFTER escrow debit & PAID_ESCROW commit
      void dispatchMerchantNewOrderAlert(orderId).catch((err) => {
        console.warn("[FoodDirect][Notify] wallet checkout alert failed:", err);
      });

      return NextResponse.json(
        {
          order: maskOrderForResponse(paidOrder as Record<string, unknown>),
          payment: {
            required: false,
          },
        },
        { status: 201 }
      );
    }

    // UPI / Hybrid Path
    const provider = getPaymentProvider();
    const reqOrigin = new URL(request.url).origin;
    const baseUrl = getAppBaseUrl(reqOrigin);
    const returnUrl =
      provider === "payu" ||
      provider === "instamojo" ||
      provider === "razorpay"
        ? `${baseUrl}/app?payment_order_id=${orderId}`
        : `${baseUrl}/app?payment_order_id={order_id}`;
    const notifyUrl =
      provider === "payu"
        ? `${baseUrl}/api/webhooks/payu`
        : provider === "razorpay"
          ? `${baseUrl}/api/webhooks/razorpay`
          : provider === "instamojo"
            ? `${baseUrl}/api/webhooks/instamojo`
            : `${baseUrl}/api/webhooks/cashfree`;
    let session;
    try {
      session = await createEscrowCheckoutSession({
        orderId,
        orderCode,
        amountPaise: upiPaidPaise,
        customerId: user.id,
        customerPhone: user.phone,
        customerName: user.full_name,
        customerEmail: user.email,
        returnUrl,
        notifyUrl,
      });
    } catch (err) {
      // Failure safety: release any held wallet credits immediately so they are never trapped
      if (walletUsedPaise > 0) {
        await releaseWalletHoldAtomic({
          userId: user.id,
          amountPaise: walletUsedPaise,
          orderId,
          note: `Auto-release on checkout init failure for ${orderCode}`,
          idempotencyKey: `release_init_err_${orderId}`,
        });
      }

      await admin
        .from("orders")
        .update({
          status: "CANCELLED_FREE",
          cancel_stage: "PAYMENT_INIT_FAILED",
        })
        .eq("id", orderId);

      if (err instanceof PaymentGatewayConfigError) {
        return NextResponse.json(
          {
            error: err.message,
            code: "PAYMENT_GATEWAY_NOT_CONFIGURED",
          },
          { status: 500 }
        );
      }

      return NextResponse.json(
        {
          error:
            err instanceof Error
              ? err.message
              : "Failed to initialize payment session.",
          code: "PAYMENT_INIT_FAILED",
        },
        { status: 502 }
      );
    }

    if (session.payment_session_id) {
      const { error: sessionSaveError } = await admin
        .from("orders")
        .update({ pg_payment_session_id: session.payment_session_id })
        .eq("id", orderId);
      if (sessionSaveError) {
        console.warn(
          `[FoodDirect][Orders] Failed to persist pg_payment_session_id for ${orderId}:`,
          sessionSaveError.message
        );
      }
    }

    return NextResponse.json(
      {
        order: maskOrderForResponse({
          ...(createdOrder as Record<string, unknown>),
          pg_payment_session_id: session.payment_session_id ?? null,
        }),
        payment: {
          required: true,
          mode: session.mode,
          provider: session.provider ?? provider,
          payment_session_id: session.payment_session_id,
          payment_url: session.payment_url,
          upi_payable_paise: upiPaidPaise,
          ...(session.payu_bolt ? { payu_bolt: session.payu_bolt } : {}),
          ...(session.razorpay_order_id
            ? {
                razorpay_order_id: session.razorpay_order_id,
                amount: session.amount_paise ?? upiPaidPaise,
                currency: session.currency ?? "INR",
                key_id: session.razorpay_key_id ?? null,
              }
            : {}),
        },
      },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof PricingError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    return authErrorResponse(error);
  }
}
