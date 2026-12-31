import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { dispatchMerchantNewOrderAlert } from "@/lib/notifications";
import {
  fetchPaymentOrderStatus,
  getPaymentMode,
  getPaymentProvider,
} from "@/lib/payments/provider";
import { verifyPayuResponseHash } from "@/lib/payments/payu";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  captureWalletHoldAtomic,
  creditWalletAtomic,
  releaseWalletHoldAtomic,
} from "@/lib/wallet";
import type { OrderStatus } from "@/types/database";

const uuidSchema = z.string().uuid();

const UNPAID_CANCEL_STAGES: ReadonlySet<string> = new Set([
  "CUSTOMER_STAGE_1_PRE_PAY",
  "PAYMENT_FAILED",
  "PAYMENT_EXPIRED",
  "PAYMENT_INIT_FAILED",
  "WALLET_HOLD_FAILED",
  "LATE_PAYMENT_REFUNDED",
]);

interface RouteContext {
  params: Promise<{ id: string }>;
}

interface OrderVerifyRow {
  id: string;
  customer_id: string;
  status: OrderStatus;
  wallet_used_paise: number;
  upi_paid_paise: number;
  cancel_stage: string | null;
  pg_payment_session_id: string | null;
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

    const admin = createAdminClient();
    const { data: orderData, error: fetchError } = await admin
      .from("orders")
      .select(
        "id, customer_id, status, wallet_used_paise, upi_paid_paise, cancel_stage, pg_payment_session_id"
      )
      .eq("id", validId.data)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json(
        { error: fetchError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const order = orderData as OrderVerifyRow | null;
    if (!order) {
      return NextResponse.json(
        { error: "Order not found.", code: "ORDER_NOT_FOUND" },
        { status: 404 }
      );
    }

    if (order.customer_id !== user.id) {
      return NextResponse.json(
        { error: "Not authorized to verify this order.", code: "FORBIDDEN" },
        { status: 403 }
      );
    }

    if (order.status !== "CREATED") {
      // Crash-heal any orphaned wallet hold when order is already PAID_ESCROW+
      if (
        order.status !== "CANCELLED_FREE" &&
        order.status !== "CANCELLED_POST_ACCEPT" &&
        order.wallet_used_paise > 0
      ) {
        await captureWalletHoldAtomic({
          userId: order.customer_id,
          amountPaise: order.wallet_used_paise,
          orderId: order.id,
          note: "Capture held wallet funds on UPI payment verify crash-heal",
          idempotencyKey: `capture_${order.id}`,
        });
      }

      // Recover late payment on pre-pay CANCELLED_FREE / PAYMENT_EXPIRED orders
      if (
        order.status === "CANCELLED_FREE" &&
        order.upi_paid_paise > 0 &&
        order.cancel_stage &&
        UNPAID_CANCEL_STAGES.has(order.cancel_stage) &&
        getPaymentMode() !== "mock"
      ) {
        const cfLate = await fetchPaymentOrderStatus(
          order.id,
          order.pg_payment_session_id
        );
        if (
          cfLate.order_status === "PAID" &&
          (cfLate.order_currency === null || cfLate.order_currency === "INR") &&
          cfLate.order_amount_paise === order.upi_paid_paise
        ) {
          await creditWalletAtomic({
            userId: order.customer_id,
            amountPaise: order.upi_paid_paise,
            entryType: "CREDIT",
            orderId: order.id,
            note: "Automatic refund credit for late UPI payment on cancelled order",
            idempotencyKey: `late_pay_refund_${order.id}`,
          });

          await admin
            .from("orders")
            .update({ cancel_stage: "LATE_PAYMENT_REFUNDED" })
            .eq("id", order.id)
            .eq("status", "CANCELLED_FREE");

          return NextResponse.json(
            {
              order_id: order.id,
              status: order.status,
              paid: false,
              late_payment_refunded_paise: order.upi_paid_paise,
            },
            { status: 200 }
          );
        }
      }

      return NextResponse.json(
        {
          order_id: order.id,
          status: order.status,
          paid:
            order.status !== "CANCELLED_FREE" &&
            order.status !== "CANCELLED_POST_ACCEPT",
        },
        { status: 200 }
      );
    }

    if (getPaymentMode() === "mock") {
      return NextResponse.json(
        { order_id: order.id, status: order.status, paid: false },
        { status: 200 }
      );
    }

    const activeProvider = getPaymentProvider();

    // Optional Bolt in-page modal response payload: verify reverse SHA-512 hash if provided.
    // Zero-body calls remain fully supported for mobile & redirect returns.
    if (activeProvider === "payu") {
      try {
        const contentType = request.headers.get("content-type") ?? "";
        if (contentType.includes("application/json")) {
          const body = (await request.json().catch(() => null)) as {
            payu_response?: Record<string, unknown>;
          } | null;
          const resp = body?.payu_response;
          if (resp && typeof resp === "object" && typeof resp.hash === "string" && resp.hash.trim()) {
            const validHash = verifyPayuResponseHash(
              {
                key: String(resp.key ?? "").trim(),
                txnid: String(resp.txnid ?? "").trim(),
                amount: String(resp.amount ?? "").trim(),
                productinfo: String(resp.productinfo ?? "").trim(),
                firstname: String(resp.firstname ?? "").trim(),
                email: String(resp.email ?? "").trim(),
                status: String(resp.status ?? "").trim(),
                udf1: String(resp.udf1 ?? "").trim(),
                udf2: String(resp.udf2 ?? "").trim(),
                udf3: String(resp.udf3 ?? "").trim(),
                udf4: String(resp.udf4 ?? "").trim(),
                udf5: String(resp.udf5 ?? "").trim(),
                additionalCharges: resp.additionalCharges
                  ? String(resp.additionalCharges).trim()
                  : undefined,
              },
              resp.hash
            );
            if (!validHash) {
              return NextResponse.json(
                {
                  error: "Invalid PayU payment response signature.",
                  code: "INVALID_SIGNATURE",
                },
                { status: 400 }
              );
            }
          }
        }
      } catch {
        // Proceed strictly with server-to-server verify_payment reconciliation below
      }
    }

    const providerLabel =
      activeProvider === "payu"
        ? "PayU"
        : activeProvider === "razorpay"
          ? "Razorpay"
          : activeProvider === "instamojo"
            ? "Instamojo"
            : "Cashfree";
    const cfStatus = await fetchPaymentOrderStatus(
      order.id,
      order.pg_payment_session_id
    );

    if (cfStatus.order_status === "PAID") {
      if (cfStatus.order_currency !== null && cfStatus.order_currency !== "INR") {
        return NextResponse.json(
          {
            error: `${providerLabel} order currency must be INR.`,
            code: "CURRENCY_MISMATCH",
          },
          { status: 400 }
        );
      }

      if (
        cfStatus.order_amount_paise !== null &&
        cfStatus.order_amount_paise !== order.upi_paid_paise
      ) {
        return NextResponse.json(
          {
            error: `${providerLabel} paid amount does not match order upi_paid_paise.`,
            code: "AMOUNT_MISMATCH",
          },
          { status: 400 }
        );
      }

      const merchantDeadline = new Date(Date.now() + 3 * 60_000).toISOString();
      const { data: transitioned } = await admin
        .from("orders")
        .update({
          status: "PAID_ESCROW",
          merchant_deadline_at: merchantDeadline,
          ...(cfStatus.cf_order_id &&
          (cfStatus.cf_order_id.startsWith("pay_") || activeProvider === "payu")
            ? { pg_payment_id: cfStatus.cf_order_id }
            : {}),
        })
        .eq("id", order.id)
        .eq("status", "CREATED")
        .select("id, status")
        .maybeSingle();

      if (order.wallet_used_paise > 0) {
        await captureWalletHoldAtomic({
          userId: order.customer_id,
          amountPaise: order.wallet_used_paise,
          orderId: order.id,
          note: "Capture held wallet funds on UPI payment success",
          idempotencyKey: `capture_${order.id}`,
        });
      }

      if (transitioned) {
        void dispatchMerchantNewOrderAlert(order.id).catch((err) => {
          console.warn("[FoodDirect][Notify] verify-payment alert failed:", err);
        });
      }

      return NextResponse.json(
        {
          order_id: order.id,
          status: "PAID_ESCROW",
          paid: true,
        },
        { status: 200 }
      );
    }

    if (
      cfStatus.order_status === "EXPIRED" ||
      cfStatus.order_status === "TERMINATED"
    ) {
      await admin
        .from("orders")
        .update({
          status: "CANCELLED_FREE",
          cancel_stage: "PAYMENT_FAILED",
        })
        .eq("id", order.id)
        .eq("status", "CREATED");

      if (order.wallet_used_paise > 0) {
        await releaseWalletHoldAtomic({
          userId: order.customer_id,
          amountPaise: order.wallet_used_paise,
          orderId: order.id,
          note: "Release held wallet funds on expired/terminated UPI payment",
          idempotencyKey: `release_fail_${order.id}`,
        });
      }

      return NextResponse.json(
        {
          order_id: order.id,
          status: "CANCELLED_FREE",
          paid: false,
        },
        { status: 200 }
      );
    }

    return NextResponse.json(
      {
        order_id: order.id,
        status: "CREATED",
        paid: false,
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
