import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { checkRateLimit, rateLimitExceededResponse } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { holdWalletAtomic, WalletError } from "@/lib/wallet";
import {
  BANK_ACCOUNT_REGEX,
  IFSC_REGEX,
  isOrderEligibleForSourceRefund,
  MIN_DRIVER_PAYOUT_PAISE,
  MIN_SOURCE_REFUND_PAISE,
  sanitizeWithdrawalForUser,
  UPI_VPA_REGEX,
  type RawWithdrawalRow,
} from "@/lib/withdrawals";

const createWithdrawalSchema = z.object({
  role_context: z.enum(["customer", "driver"]),
  request_type: z.enum([
    "driver_payout",
    "order_source_refund",
    "manual_bank_withdrawal",
  ]),
  amount_paise: z.number().int().positive(),
  source_order_id: z.string().uuid().nullable().optional(),
  payout_method: z.enum(["original_source", "upi", "bank_transfer"]),
  upi_id: z.string().trim().max(200).nullable().optional(),
  account_holder_name: z.string().trim().max(120).nullable().optional(),
  bank_account_number: z.string().trim().max(30).nullable().optional(),
  ifsc_code: z.string().trim().max(20).nullable().optional(),
  idempotency_key: z.string().trim().min(4).max(128).optional(),
});

export async function GET(request: Request) {
  try {
    const user = await requireRole(request, ["customer", "driver", "merchant", "admin"]);
    const admin = createAdminClient();
    const canWithdrawDriverEarnings =
      user.role === "driver" || user.driver_status === "APPROVED";

    const [withdrawalsRes, walletRes, cancelledOrdersRes] = await Promise.all([
      admin
        .from("withdrawal_requests")
        .select("*")
        .eq("user_id", user.id)
        .order("created_at", { ascending: false })
        .limit(50),
      admin
        .from("wallet_accounts")
        .select("cached_balance_paise, held_balance_paise")
        .eq("user_id", user.id)
        .maybeSingle(),
      admin
        .from("orders")
        .select(
          "id, order_code, status, cancel_stage, total_paise, wallet_used_paise, upi_paid_paise, pg_payment_id, created_at"
        )
        .eq("customer_id", user.id)
        .in("status", ["CANCELLED_FREE", "CANCELLED_POST_ACCEPT"])
        .order("created_at", { ascending: false })
        .limit(30),
    ]);

    if (withdrawalsRes.error) {
      return NextResponse.json(
        { error: withdrawalsRes.error.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const rawRows = (withdrawalsRes.data ?? []) as RawWithdrawalRow[];
    const ACTIVE_STATUSES = new Set([
      "PENDING",
      "APPROVED_PROCESSING",
      "PROCESSING_PAYU",
    ]);
    const COMMITTED_STATUSES = new Set([
      "PENDING",
      "APPROVED_PROCESSING",
      "PROCESSING_PAYU",
      "PAID",
    ]);

    const committedByOrder = new Map<string, number>();
    const activeByOrder = new Map<string, RawWithdrawalRow>();
    const latestByOrder = new Map<string, RawWithdrawalRow>();

    for (const r of rawRows) {
      if (r.request_type !== "order_source_refund" || !r.source_order_id) {
        continue;
      }
      if (!latestByOrder.has(r.source_order_id)) {
        latestByOrder.set(r.source_order_id, r);
      }
      if (ACTIVE_STATUSES.has(r.status) && !activeByOrder.has(r.source_order_id)) {
        activeByOrder.set(r.source_order_id, r);
      }
      if (COMMITTED_STATUSES.has(r.status)) {
        committedByOrder.set(
          r.source_order_id,
          (committedByOrder.get(r.source_order_id) ?? 0) + Number(r.amount_paise ?? 0)
        );
      }
    }

    const cancelledOrders = (cancelledOrdersRes.data ?? []) as Array<{
      id: string;
      order_code: string;
      status: string;
      cancel_stage: string | null;
      total_paise?: number;
      wallet_used_paise?: number;
      upi_paid_paise: number;
      pg_payment_id: string | null;
      created_at: string;
    }>;

    const cancelledOrdersRefundOptions = cancelledOrders.map((o) => {
      const paidOnlinePaise = Number(o.upi_paid_paise ?? 0);
      const walletUsedPaise = Number(o.wallet_used_paise ?? 0);
      const totalPaise = Number(o.total_paise ?? paidOnlinePaise + walletUsedPaise);
      const committedPaise = committedByOrder.get(o.id) ?? 0;
      const eligible = isOrderEligibleForSourceRefund(o);
      const remainingRefundablePaise = eligible
        ? Math.max(0, paidOnlinePaise - committedPaise)
        : 0;
      const activeReq = activeByOrder.get(o.id) ?? null;
      const latestReq = latestByOrder.get(o.id) ?? null;

      let ineligibleReason: string | null = null;
      if (!eligible) {
        if (paidOnlinePaise <= 0 && walletUsedPaise > 0) {
          ineligibleReason = "Paid with Refund Credits — cannot refund to bank";
        } else {
          ineligibleReason =
            "Cancelled before online payment — no bank refund applicable";
        }
      }

      return {
        order_id: o.id,
        order_code: o.order_code,
        status: o.status,
        cancel_stage: o.cancel_stage ?? null,
        created_at: o.created_at,
        total_paise: totalPaise,
        wallet_used_paise: walletUsedPaise,
        paid_online_paise: paidOnlinePaise,
        already_committed_paise: committedPaise,
        remaining_refundable_paise: remainingRefundablePaise,
        eligible,
        ineligible_reason: ineligibleReason,
        active_withdrawal_id: activeReq?.id ?? null,
        latest_withdrawal_status: latestReq?.status ?? null,
        latest_payu_request_id: latestReq?.payu_request_id ?? null,
      };
    });

    const eligibleRefundOrders = cancelledOrdersRefundOptions
      .filter(
        (o) =>
          o.eligible &&
          !o.active_withdrawal_id &&
          o.remaining_refundable_paise > 0
      )
      .map((o) => ({
        order_id: o.order_id,
        order_code: o.order_code,
        status: o.status,
        max_refund_paise: o.remaining_refundable_paise,
        has_online_payment_ref: true,
        created_at: o.created_at,
      }));

    const sourceOrderIds = [
      ...new Set(
        rawRows
          .map((r) => r.source_order_id)
          .filter((id): id is string => Boolean(id))
      ),
    ];
    const orderMetaMap = new Map<
      string,
      { order_code: string; has_payu_payment_id: boolean }
    >();
    for (const o of cancelledOrders) {
      orderMetaMap.set(o.id, {
        order_code: o.order_code,
        has_payu_payment_id: Boolean(o.pg_payment_id?.trim()),
      });
    }

    const missingOrderIds = sourceOrderIds.filter((id) => !orderMetaMap.has(id));
    const creditIssuedMap = new Map<string, string>();
    if (sourceOrderIds.length > 0) {
      const [creditRes, missingOrdersRes] = await Promise.all([
        admin
          .from("wallet_ledger")
          .select("order_id, created_at")
          .eq("entry_type", "CREDIT")
          .in("order_id", sourceOrderIds)
          .order("created_at", { ascending: true }),
        missingOrderIds.length > 0
          ? admin
              .from("orders")
              .select("id, order_code, pg_payment_id")
              .in("id", missingOrderIds)
          : Promise.resolve({ data: [] }),
      ]);
      for (const c of (creditRes.data ?? []) as Array<{
        order_id: string | null;
        created_at: string;
      }>) {
        if (c.order_id && !creditIssuedMap.has(c.order_id)) {
          creditIssuedMap.set(c.order_id, c.created_at);
        }
      }
      for (const o of (missingOrdersRes.data ?? []) as Array<{
        id: string;
        order_code: string;
        pg_payment_id: string | null;
      }>) {
        orderMetaMap.set(o.id, {
          order_code: o.order_code,
          has_payu_payment_id: Boolean(o.pg_payment_id?.trim()),
        });
      }
    }

    return NextResponse.json({
      withdrawals: rawRows.map((row) => ({
        ...sanitizeWithdrawalForUser(row),
        credit_issued_at: row.source_order_id
          ? creditIssuedMap.get(row.source_order_id) ?? null
          : null,
        source_order_code: row.source_order_id
          ? orderMetaMap.get(row.source_order_id)?.order_code ?? null
          : null,
        has_payu_payment_id: row.source_order_id
          ? orderMetaMap.get(row.source_order_id)?.has_payu_payment_id ?? false
          : true,
      })),
      min_driver_payout_paise: MIN_DRIVER_PAYOUT_PAISE,
      min_source_refund_paise: MIN_SOURCE_REFUND_PAISE,
      can_withdraw_driver_earnings: canWithdrawDriverEarnings,
      cached_balance_paise:
        typeof walletRes.data?.cached_balance_paise === "number"
          ? walletRes.data.cached_balance_paise
          : 0,
      held_balance_paise:
        typeof walletRes.data?.held_balance_paise === "number"
          ? walletRes.data.held_balance_paise
          : 0,
      eligible_refund_orders: eligibleRefundOrders,
      cancelled_orders_refund_options: cancelledOrdersRefundOptions,
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireRole(request, ["customer", "driver", "merchant", "admin"]);

    const limit = checkRateLimit(`withdrawals-create:${user.id}`, {
      maxRequests: 8,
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

    const parsed = createWithdrawalSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid withdrawal request.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const input = parsed.data;
    const admin = createAdminClient();
    const canWithdrawDriverEarnings =
      user.role === "driver" || user.driver_status === "APPROVED";

    // Strict guardrail: customers cannot withdraw arbitrary reloadable credits to a bank/UPI
    if (
      input.request_type === "driver_payout" ||
      input.role_context === "driver"
    ) {
      if (!canWithdrawDriverEarnings) {
        return NextResponse.json(
          {
            error: "Only approved delivery partners can withdraw driver earnings.",
            code: "DRIVER_ONLY",
          },
          { status: 403 }
        );
      }
      if (input.amount_paise < MIN_DRIVER_PAYOUT_PAISE) {
        return NextResponse.json(
          {
            error: `Minimum driver withdrawal is ₹${MIN_DRIVER_PAYOUT_PAISE / 100}.`,
            code: "BELOW_MINIMUM",
          },
          { status: 400 }
        );
      }
      if (input.payout_method === "upi") {
        const upi = input.upi_id?.trim() ?? "";
        if (!UPI_VPA_REGEX.test(upi)) {
          return NextResponse.json(
            { error: "Please enter a valid UPI ID (e.g. name@okaxis).", code: "INVALID_UPI" },
            { status: 400 }
          );
        }
      } else if (input.payout_method === "bank_transfer") {
        const holder = input.account_holder_name?.trim() ?? "";
        const acct = (input.bank_account_number ?? "").replace(/\s+/g, "");
        const ifsc = (input.ifsc_code ?? "").trim().toUpperCase();
        if (holder.length < 2) {
          return NextResponse.json(
            { error: "Account holder name is required.", code: "INVALID_ACCOUNT_HOLDER" },
            { status: 400 }
          );
        }
        if (!BANK_ACCOUNT_REGEX.test(acct)) {
          return NextResponse.json(
            { error: "Bank account number must be 9 to 18 digits.", code: "INVALID_BANK_ACCOUNT" },
            { status: 400 }
          );
        }
        if (!IFSC_REGEX.test(ifsc)) {
          return NextResponse.json(
            { error: "Enter a valid 11-character Indian IFSC code (e.g. HDFC0001234).", code: "INVALID_IFSC" },
            { status: 400 }
          );
        }
      } else {
        return NextResponse.json(
          { error: "Select UPI or Bank Transfer for driver payouts.", code: "INVALID_METHOD" },
          { status: 400 }
        );
      }
    } else if (input.request_type === "order_source_refund") {
      if (!input.source_order_id) {
        return NextResponse.json(
          { error: "Select an eligible cancelled order for source refund.", code: "SOURCE_ORDER_REQUIRED" },
          { status: 400 }
        );
      }
      if (input.amount_paise < MIN_SOURCE_REFUND_PAISE) {
        return NextResponse.json(
          { error: "Minimum refund request is ₹1.00.", code: "BELOW_MINIMUM" },
          { status: 400 }
        );
      }

      const { data: sourceOrder, error: orderErr } = await admin
        .from("orders")
        .select("id, customer_id, status, cancel_stage, upi_paid_paise, pg_payment_id")
        .eq("id", input.source_order_id)
        .maybeSingle();

      if (orderErr || !sourceOrder || sourceOrder.customer_id !== user.id) {
        return NextResponse.json(
          { error: "Eligible cancelled order not found.", code: "ORDER_NOT_FOUND" },
          { status: 404 }
        );
      }
      if (
        sourceOrder.status !== "CANCELLED_FREE" &&
        sourceOrder.status !== "CANCELLED_POST_ACCEPT"
      ) {
        return NextResponse.json(
          {
            error: "Source refunds can only be requested for cancelled orders.",
            code: "ORDER_NOT_ELIGIBLE",
          },
          { status: 400 }
        );
      }
      if (!isOrderEligibleForSourceRefund(sourceOrder)) {
        return NextResponse.json(
          {
            error:
              "This order has no confirmed online payment (it may have been paid with Wallet Credits or cancelled before payment). Select a cancelled order paid online via PayU.",
            code: "ORDER_NOT_PAID_ONLINE",
          },
          { status: 400 }
        );
      }
      // Per-order guard: allow simultaneous source refunds on DIFFERENT orders,
      // but block duplicate active request on the SAME order and enforce paid-online cap.
      const { data: orderRefundRows } = await admin
        .from("withdrawal_requests")
        .select("id, request_type, status, amount_paise")
        .eq("source_order_id", input.source_order_id);

      const sameOrderSourceRefunds = (
        (orderRefundRows ?? []) as Array<{
          id: string;
          request_type?: string;
          status: string;
          amount_paise: number;
        }>
      ).filter((r) => !r.request_type || r.request_type === "order_source_refund");

      const activeForOrder = sameOrderSourceRefunds.find(
        (r) =>
          r.status === "PENDING" ||
          r.status === "APPROVED_PROCESSING" ||
          r.status === "PROCESSING_PAYU"
      );
      if (activeForOrder) {
        return NextResponse.json(
          {
            error: "An active source refund request already exists for this order.",
            code: "ACTIVE_ORDER_REFUND_EXISTS",
          },
          { status: 409 }
        );
      }

      const alreadyCommittedPaise = sameOrderSourceRefunds
        .filter(
          (r) =>
            r.status === "PENDING" ||
            r.status === "APPROVED_PROCESSING" ||
            r.status === "PROCESSING_PAYU" ||
            r.status === "PAID"
        )
        .reduce((sum, r) => sum + Number(r.amount_paise ?? 0), 0);

      const remainingPaise = Math.max(
        0,
        Number(sourceOrder.upi_paid_paise ?? 0) - alreadyCommittedPaise
      );
      if (input.amount_paise > remainingPaise) {
        return NextResponse.json(
          {
            error:
              remainingPaise <= 0
                ? "This order's online payment has already been fully refunded."
                : "Refund amount exceeds the remaining refundable online payment on this order.",
            code: "AMOUNT_EXCEEDS_ORDER_PAID",
          },
          { status: 400 }
        );
      }
    } else {
      // manual_bank_withdrawal strictly forbidden for customers unless tied to an offline/COD cancelled order
      if (!input.source_order_id) {
        return NextResponse.json(
          {
            error:
              "Direct bank withdrawals are only available for delivery partner earnings. Customers can request a refund back to the original payment source of an eligible cancelled order.",
            code: "ARBITRARY_WITHDRAWAL_NOT_ALLOWED",
          },
          { status: 403 }
        );
      }

      const { data: sourceOrder } = await admin
        .from("orders")
        .select("id, customer_id, status, upi_paid_paise, pg_payment_id")
        .eq("id", input.source_order_id)
        .maybeSingle();

      if (!sourceOrder || sourceOrder.customer_id !== user.id) {
        return NextResponse.json(
          { error: "Eligible cancelled order not found.", code: "ORDER_NOT_FOUND" },
          { status: 404 }
        );
      }
      if (sourceOrder.pg_payment_id) {
        return NextResponse.json(
          {
            error:
              "This order was paid online. Please request Refund to Original Source instead.",
            code: "USE_ORIGINAL_SOURCE_REFUND",
          },
          { status: 403 }
        );
      }
    }

    // Single-active-per-user guard applies strictly to non-source-refund payouts
    // (driver payouts & manual bank withdrawals). Customers may hold concurrent
    // order_source_refund requests across DIFFERENT cancelled online orders.
    if (input.request_type !== "order_source_refund") {
      const { data: activeRows } = await admin
        .from("withdrawal_requests")
        .select("id, request_type, status")
        .eq("user_id", user.id)
        .in("status", ["PENDING", "APPROVED_PROCESSING", "PROCESSING_PAYU"]);

      const activeNonRefund = (
        (activeRows ?? []) as Array<{
          id: string;
          request_type?: string;
          status: string;
        }>
      ).find((r) => r.request_type !== "order_source_refund");

      if (activeNonRefund) {
        return NextResponse.json(
          {
            error:
              "You already have an active withdrawal request pending review.",
            code: "ACTIVE_WITHDRAWAL_EXISTS",
          },
          { status: 409 }
        );
      }
    }

    const requestId = crypto.randomUUID();
    const idempotencyKey = input.idempotency_key ?? `wd_req_${requestId}`;
    const cleanAcct =
      input.payout_method === "bank_transfer"
        ? (input.bank_account_number ?? "").replace(/\s+/g, "")
        : null;
    const cleanIfsc =
      input.payout_method === "bank_transfer"
        ? (input.ifsc_code ?? "").trim().toUpperCase()
        : null;

    const { data: inserted, error: insertErr } = await admin
      .from("withdrawal_requests")
      .insert({
        id: requestId,
        user_id: user.id,
        role_context: input.role_context,
        request_type: input.request_type,
        amount_paise: input.amount_paise,
        source_order_id: input.source_order_id ?? null,
        payout_method: input.payout_method,
        upi_id: input.payout_method === "upi" ? input.upi_id?.trim() ?? null : null,
        account_holder_name:
          input.payout_method === "bank_transfer"
            ? input.account_holder_name?.trim() ?? null
            : null,
        bank_account_number: cleanAcct,
        bank_account_number_last4: cleanAcct ? cleanAcct.slice(-4) : null,
        ifsc_code: cleanIfsc,
        status: "PENDING",
        idempotency_key: idempotencyKey,
      })
      .select("*")
      .single();

    if (insertErr || !inserted) {
      const msg = insertErr?.message ?? "Failed to create withdrawal request.";
      if (msg.includes("idx_withdrawal_requests_one_active_per_order")) {
        return NextResponse.json(
          {
            error: "An active source refund request already exists for this order.",
            code: "ACTIVE_ORDER_REFUND_EXISTS",
          },
          { status: 409 }
        );
      }
      if (msg.includes("AMOUNT_EXCEEDS_ORDER_PAID")) {
        return NextResponse.json(
          {
            error:
              "Refund amount exceeds the remaining refundable online payment on this order.",
            code: "AMOUNT_EXCEEDS_ORDER_PAID",
          },
          { status: 400 }
        );
      }
      if (
        insertErr?.code === "23505" ||
        msg.includes("idx_withdrawal_requests_one_active_per_user")
      ) {
        return NextResponse.json(
          {
            error:
              "You already have an active withdrawal request pending review.",
            code: "ACTIVE_WITHDRAWAL_EXISTS",
          },
          { status: 409 }
        );
      }
      return NextResponse.json({ error: msg, code: "DB_ERROR" }, { status: 500 });
    }

    // Atomically lock funds via HOLD so user cannot double-spend at checkout or withdraw twice
    let holdLedgerId: string | null = null;
    try {
      const holdRow = await holdWalletAtomic({
        userId: user.id,
        amountPaise: input.amount_paise,
        orderId: input.source_order_id ?? null,
        note: `Withdrawal hold (${input.request_type})`,
        idempotencyKey: `wd_hold_${requestId}`,
      });
      holdLedgerId = holdRow.id;
    } catch (err) {
      // Remove orphaned PENDING row since hold did not succeed
      await admin
        .from("withdrawal_requests")
        .update({ status: "CANCELLED", admin_note: "Cancelled: insufficient available balance." })
        .eq("id", requestId);

      if (err instanceof WalletError && err.code === "INSUFFICIENT_WALLET_BALANCE") {
        return NextResponse.json(
          {
            error: "Insufficient available balance for this withdrawal request.",
            code: "INSUFFICIENT_WALLET_BALANCE",
          },
          { status: 409 }
        );
      }
      throw err;
    }

    const { data: finalRow } = await admin
      .from("withdrawal_requests")
      .update({ hold_ledger_entry_id: holdLedgerId })
      .eq("id", requestId)
      .select("*")
      .single();

    return NextResponse.json(
      {
        withdrawal: sanitizeWithdrawalForUser(
          (finalRow ?? inserted) as RawWithdrawalRow
        ),
      },
      { status: 201 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
