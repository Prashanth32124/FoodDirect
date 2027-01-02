import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import type { OrderStatus, PayoutStatus, WalletEntryType } from "@/types/database";

export const IST_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const IST_OFFSET_MS = 330 * 60 * 1000; // UTC+05:30 (Asia/Kolkata, no DST)
const DAY_MS = 24 * 60 * 60 * 1000;

export function getTodayIstDateString(now: Date = new Date()): string {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function isValidIstDateString(dateIst: string): boolean {
  if (!IST_DATE_REGEX.test(dateIst)) {
    return false;
  }
  const startMs = Date.parse(`${dateIst}T00:00:00+05:30`);
  if (!Number.isFinite(startMs)) {
    return false;
  }
  return new Date(startMs + IST_OFFSET_MS).toISOString().slice(0, 10) === dateIst;
}

export function getIstDayUtcBounds(dateIst: string): {
  startIso: string;
  endIso: string;
} {
  if (!isValidIstDateString(dateIst)) {
    throw new RangeError(`Invalid IST date string: ${dateIst}`);
  }
  const startMs = Date.parse(`${dateIst}T00:00:00+05:30`);
  return {
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(startMs + DAY_MS).toISOString(),
  };
}

export interface DailyReconciliationSummary {
  date_ist: string;
  order_counts: {
    total: number;
    delivered: number;
    active: number;
    cancelled_free: number;
    cancelled_post_accept: number;
  };
  gross_customer_upi_paise: number;
  gross_wallet_credits_used_paise: number;
  total_inflow_paise: number;
  restaurant_payouts_settled_paise: number;
  restaurant_payouts_pending_paise: number;
  driver_earnings_paise: number;
  driver_travel_comp_paise: number;
  customer_refunds_paise: number;
  food_gst_payable_paise: number;
  delivery_gst_payable_paise: number;
  gst_payable_paise: number;
  net_platform_margin_paise: number;
  active_escrow_held_paise: number;
  reconciliation_diff_paise: number;
  is_reconciled: boolean;
}

export interface WalletIntegritySummary {
  status: "OK" | "DRIFT";
  total_accounts: number;
  drifted_accounts: number;
  total_cached_paise: number;
  total_held_paise: number;
  total_actual_paise: number;
  total_expected_paise: number;
  total_diff_paise: number;
  total_held_diff_paise: number;
}

export interface EnrichedPayoutTransfer {
  id: string;
  order_id: string;
  order_code: string;
  order_status: OrderStatus | null;
  restaurant_id: string;
  restaurant_name: string;
  recipient_type: string;
  amount_paise: number;
  pg_transfer_ref: string | null;
  status: PayoutStatus;
  retry_count: number;
  last_error: string | null;
  idempotency_key: string;
  created_at: string;
  updated_at: string;
}

interface ReconOrderRow {
  id: string;
  order_code: string;
  restaurant_id: string;
  driver_id: string | null;
  status: OrderStatus;
  cancel_stage: string | null;
  is_test_archived?: boolean | null;
  tip_paise?: number | null;
  food_base_paise?: number | null;
  food_gst_paise?: number | null;
  food_subtotal_paise: number;
  delivery_base_paise?: number | null;
  delivery_gst_paise?: number | null;
  delivery_fee_paise: number;
  platform_fee_paise: number;
  wallet_used_paise: number;
  upi_paid_paise: number;
  total_paise: number;
  created_at: string;
}

interface ReconTransferRow {
  id: string;
  order_id: string;
  recipient_type: string;
  recipient_id: string;
  amount_paise: number;
  pg_transfer_ref: string | null;
  status: PayoutStatus;
  retry_count: number;
  last_error: string | null;
  idempotency_key: string;
  created_at: string;
  updated_at: string;
}

interface ReconLedgerRow {
  order_id: string | null;
  entry_type: WalletEntryType;
  amount_paise: number;
}

const ACTIVE_STATUSES = new Set<OrderStatus>([
  "CREATED",
  "PAID_ESCROW",
  "CONFIRMED",
  "DRIVER_ASSIGNED",
  "DRIVER_AT_RESTAURANT",
  "QR_SCANNED_PAID",
  "OUT_FOR_DELIVERY",
]);

function isFundedOrder(order: ReconOrderRow): boolean {
  if (order.status === "CREATED") {
    return false;
  }
  if (
    order.status === "CANCELLED_FREE" &&
    (order.cancel_stage === "CUSTOMER_STAGE_1_PRE_PAY" ||
      order.cancel_stage === "PAYMENT_FAILED" ||
      order.cancel_stage === "PAYMENT_EXPIRED" ||
      order.cancel_stage === "PAYMENT_INIT_FAILED" ||
      order.cancel_stage === "WALLET_HOLD_FAILED" ||
      order.cancel_stage === "OTP_INSERT_FAILED" ||
      order.cancel_stage === "ITEMS_INSERT_FAILED" ||
      order.cancel_stage === "WALLET_CAPTURE_FAILED" ||
      order.cancel_stage === "POST_CAPTURE_ROLLBACK")
  ) {
    return false;
  }
  return true;
}

/**
 * Pure integer-paise daily reconciliation calculator over an IST calendar day.
 * Safeguard #1:
 *  - Avoids double-counting `food_subtotal_paise` on active orders that already
 *    have a restaurant `payout_transfers` row (in any status).
 *  - Scopes `wallet_ledger` strictly to `order_id IN (fundedOrderIds)` so
 *    non-order seed/promo credits never skew `customer_refunds_paise`.
 */
export async function computeDailyReconciliation(dateIst: string): Promise<{
  reconciliation: DailyReconciliationSummary;
  day_payouts: EnrichedPayoutTransfer[];
}> {
  const { startIso, endIso } = getIstDayUtcBounds(dateIst);
  const admin = createAdminClient();

  const { data: orderRowsData, error: ordersError } = await admin
    .from("orders")
    .select(
      "id, order_code, restaurant_id, driver_id, status, cancel_stage, is_test_archived, tip_paise, food_base_paise, food_gst_paise, food_subtotal_paise, delivery_base_paise, delivery_gst_paise, delivery_fee_paise, platform_fee_paise, wallet_used_paise, upi_paid_paise, total_paise, created_at"
    )
    .gte("created_at", startIso)
    .lt("created_at", endIso);

  if (ordersError) {
    throw new Error(`Failed to fetch orders for reconciliation: ${ordersError.message}`);
  }

  const allDayOrders = ((orderRowsData ?? []) as ReconOrderRow[]).filter(
    (o) => !o.is_test_archived
  );

  const orderCounts = {
    total: allDayOrders.length,
    delivered: 0,
    active: 0,
    cancelled_free: 0,
    cancelled_post_accept: 0,
  };

  for (const order of allDayOrders) {
    if (order.status === "DELIVERED") {
      orderCounts.delivered += 1;
    } else if (order.status === "CANCELLED_FREE") {
      orderCounts.cancelled_free += 1;
    } else if (order.status === "CANCELLED_POST_ACCEPT") {
      orderCounts.cancelled_post_accept += 1;
    } else if (ACTIVE_STATUSES.has(order.status)) {
      orderCounts.active += 1;
    }
  }

  const fundedOrders = allDayOrders.filter(isFundedOrder);
  const fundedOrderIds = fundedOrders.map((o) => o.id);
  const fundedOrderIdSet = new Set(fundedOrderIds);
  const orderMap = new Map<string, ReconOrderRow>(
    fundedOrders.map((o) => [o.id, o])
  );

  let splits: { order_id: string; restaurant_amount_paise: number; restaurant_status: string }[] = [];
  let transfers: ReconTransferRow[] = [];
  let ledgerRows: ReconLedgerRow[] = [];
  const restaurantNameMap = new Map<string, string>();

  if (fundedOrderIds.length > 0) {
    const [transferResult, ledgerResult, splitResult] = await Promise.all([
      admin
        .from("payout_transfers")
        .select(
          "id, order_id, recipient_type, recipient_id, amount_paise, pg_transfer_ref, status, retry_count, last_error, idempotency_key, created_at, updated_at"
        )
        .in("order_id", fundedOrderIds)
        .eq("recipient_type", "RESTAURANT"),
      admin
        .from("wallet_ledger")
        .select("order_id, entry_type, amount_paise")
        .in("order_id", fundedOrderIds),
      admin.from("order_settlement_splits")
        .select("order_id, restaurant_amount_paise, restaurant_status")
        .in("order_id", fundedOrderIds),
    ]);
    for (const result of [transferResult, ledgerResult, splitResult]) {
      if (result.error) throw new Error(result.error.message);
    }
    splits = splitResult.data ?? [];
    const ledgerData = ledgerResult.data;
    transfers = (transferResult.data ?? []) as ReconTransferRow[];
    // Defensive filter ensuring non-order seed/promo credits never skew refunds
    ledgerRows = ((ledgerData ?? []) as ReconLedgerRow[]).filter(
      (row) => row.order_id !== null && fundedOrderIdSet.has(row.order_id)
    );

    const restIds = [...new Set(fundedOrders.map((o) => o.restaurant_id))];
    if (restIds.length > 0) {
      const { data: restRows } = await admin
        .from("restaurants")
        .select("id, name")
        .in("id", restIds);
      for (const r of (restRows ?? []) as Array<{ id: string; name: string }>) {
        restaurantNameMap.set(r.id, r.name);
      }
    }
  }

  let grossCustomerUpiPaise = 0;
  let grossWalletCreditsUsedPaise = 0;
  let netPlatformMarginPaise = 0;
  let activeEscrowHeldPaise = 0;
  let foodGstPayablePaise = 0;
  let deliveryGstPayablePaise = 0;

  let restaurantPayoutsSettledPaise = 0;
  let restaurantPayoutsPendingPaise = 0;
  const ordersWithRestaurantTransfer = new Set<string>();

  for (const t of transfers) {
    ordersWithRestaurantTransfer.add(t.order_id);
    if (t.status === "SUCCESS" || t.status === "MANUAL_PAID") {
      restaurantPayoutsSettledPaise += t.amount_paise;
    } else if (
      t.status === "INITIATED" ||
      t.status === "RETRY" ||
      t.status === "FAILED"
    ) {
      restaurantPayoutsPendingPaise += t.amount_paise;
    }
  }

  // A legacy transfer already accounts for the same restaurant obligation.
  for (const split of splits) {
    if (ordersWithRestaurantTransfer.has(split.order_id)) continue;
    if (split.restaurant_status === "SETTLED") {
      restaurantPayoutsSettledPaise += split.restaurant_amount_paise;
    } else if (["RELEASED_ON_QR_SCAN", "PAYU_RELEASE_REQUESTED"].includes(split.restaurant_status)) {
      restaurantPayoutsPendingPaise += split.restaurant_amount_paise;
    } else continue;
    ordersWithRestaurantTransfer.add(split.order_id);
  }

  for (const order of fundedOrders) {
    grossCustomerUpiPaise += order.upi_paid_paise;
    // On LATE_PAYMENT_REFUNDED orders, held wallet credits were released rather than captured.
    if (
      !(
        order.status === "CANCELLED_FREE" &&
        order.cancel_stage === "LATE_PAYMENT_REFUNDED"
      )
    ) {
      grossWalletCreditsUsedPaise += order.wallet_used_paise;
    }

    const foodBase =
      typeof order.food_base_paise === "number" && order.food_base_paise > 0
        ? order.food_base_paise
        : order.food_subtotal_paise;
    const foodGst =
      typeof order.food_gst_paise === "number" && order.food_gst_paise >= 0
        ? order.food_gst_paise
        : 0;
    const deliveryBase =
      typeof order.delivery_base_paise === "number" && order.delivery_base_paise >= 0
        ? order.delivery_base_paise
        : order.delivery_fee_paise;
    const deliveryGst =
      typeof order.delivery_gst_paise === "number" && order.delivery_gst_paise >= 0
        ? order.delivery_gst_paise
        : 0;

    if (order.status !== "CANCELLED_FREE" && order.status !== "PAID_ESCROW") {
      netPlatformMarginPaise += order.platform_fee_paise;
    }

    if (order.status === "PAID_ESCROW") {
      // Stage 1 refundable escrow — GST is not yet payable
      activeEscrowHeldPaise += order.total_paise;
    } else if (
      order.status === "CONFIRMED" ||
      order.status === "DRIVER_ASSIGNED" ||
      order.status === "DRIVER_AT_RESTAURANT"
    ) {
      foodGstPayablePaise += foodGst;
      deliveryGstPayablePaise += deliveryGst;
      activeEscrowHeldPaise += deliveryBase + (order.tip_paise ?? 0);
      // Safeguard #1: avoid double-counting food base if a restaurant transfer row already exists
      if (!ordersWithRestaurantTransfer.has(order.id)) {
        activeEscrowHeldPaise += foodBase;
      }
    } else if (
      order.status === "QR_SCANNED_PAID" ||
      order.status === "OUT_FOR_DELIVERY"
    ) {
      foodGstPayablePaise += foodGst;
      deliveryGstPayablePaise += deliveryGst;
      // Delivery base awaiting OTP completion; food base must be in payout_transfers
      activeEscrowHeldPaise += deliveryBase + (order.tip_paise ?? 0);
      // Guard the narrow window between locking QR_SCANNED_PAID and inserting payout_transfers
      if (
        order.status === "QR_SCANNED_PAID" &&
        !ordersWithRestaurantTransfer.has(order.id)
      ) {
        activeEscrowHeldPaise += foodBase;
      }
    } else if (order.status === "DELIVERED") {
      foodGstPayablePaise += foodGst;
      deliveryGstPayablePaise += deliveryGst;
    } else if (order.status === "CANCELLED_POST_ACCEPT") {
      foodGstPayablePaise += foodGst;
      // When no driver was assigned, full GST-inclusive delivery fee is refunded to customer
      if (order.driver_id !== null) {
        deliveryGstPayablePaise += deliveryGst;
      }
    }
  }

  let driverEarningsPaise = 0;
  let driverTravelCompPaise = 0;
  let customerRefundsPaise = 0;

  for (const entry of ledgerRows) {
    if (entry.entry_type === "DRIVER_EARNING") {
      driverEarningsPaise += entry.amount_paise;
    } else if (entry.entry_type === "TRAVEL_COMP") {
      driverTravelCompPaise += entry.amount_paise;
    } else if (entry.entry_type === "CREDIT") {
      customerRefundsPaise += entry.amount_paise;
    }
  }

  const gstPayablePaise = foodGstPayablePaise + deliveryGstPayablePaise;
  const totalInflowPaise = grossCustomerUpiPaise + grossWalletCreditsUsedPaise;
  const totalAllocatedPaise =
    restaurantPayoutsSettledPaise +
    restaurantPayoutsPendingPaise +
    driverEarningsPaise +
    driverTravelCompPaise +
    customerRefundsPaise +
    gstPayablePaise +
    netPlatformMarginPaise +
    activeEscrowHeldPaise;

  const reconciliationDiffPaise = totalInflowPaise - totalAllocatedPaise;

  const dayPayouts: EnrichedPayoutTransfer[] = transfers.map((t) => {
    const order = orderMap.get(t.order_id);
    const restId = order?.restaurant_id ?? t.recipient_id;
    return {
      id: t.id,
      order_id: t.order_id,
      order_code: order?.order_code ?? t.order_id.slice(0, 8),
      order_status: order?.status ?? null,
      restaurant_id: restId,
      restaurant_name: restaurantNameMap.get(restId) ?? "Restaurant",
      recipient_type: t.recipient_type,
      amount_paise: t.amount_paise,
      pg_transfer_ref: t.pg_transfer_ref,
      status: t.status,
      retry_count: t.retry_count,
      last_error: t.last_error,
      idempotency_key: t.idempotency_key,
      created_at: t.created_at,
      updated_at: t.updated_at,
    };
  });

  return {
    reconciliation: {
      date_ist: dateIst,
      order_counts: orderCounts,
      gross_customer_upi_paise: grossCustomerUpiPaise,
      gross_wallet_credits_used_paise: grossWalletCreditsUsedPaise,
      total_inflow_paise: totalInflowPaise,
      restaurant_payouts_settled_paise: restaurantPayoutsSettledPaise,
      restaurant_payouts_pending_paise: restaurantPayoutsPendingPaise,
      driver_earnings_paise: driverEarningsPaise,
      driver_travel_comp_paise: driverTravelCompPaise,
      customer_refunds_paise: customerRefundsPaise,
      food_gst_payable_paise: foodGstPayablePaise,
      delivery_gst_payable_paise: deliveryGstPayablePaise,
      gst_payable_paise: gstPayablePaise,
      net_platform_margin_paise: netPlatformMarginPaise,
      active_escrow_held_paise: activeEscrowHeldPaise,
      reconciliation_diff_paise: reconciliationDiffPaise,
      is_reconciled: reconciliationDiffPaise === 0,
    },
    day_payouts: dayPayouts,
  };
}

/**
 * Verifies aggregate `wallet_accounts` balances (`cached + held` and `held`)
 * strictly against immutable `wallet_ledger` sums across all wallets.
 */
export async function computeWalletIntegrity(): Promise<WalletIntegritySummary> {
  const admin = createAdminClient();
  const [{ data: accountRows, error: accErr }, { data: ledgerRows, error: ledErr }] =
    await Promise.all([
      admin
        .from("wallet_accounts")
        .select("id, cached_balance_paise, held_balance_paise"),
      admin
        .from("wallet_ledger")
        .select("wallet_id, entry_type, amount_paise"),
    ]);

  if (accErr) {
    throw new Error(`Failed to fetch wallet_accounts for integrity check: ${accErr.message}`);
  }
  if (ledErr) {
    throw new Error(`Failed to fetch wallet_ledger for integrity check: ${ledErr.message}`);
  }

  const expectedByWallet = new Map<
    string,
    { total: number; held: number }
  >();

  for (const row of (ledgerRows ?? []) as Array<{
    wallet_id: string;
    entry_type: WalletEntryType;
    amount_paise: number;
  }>) {
    const current = expectedByWallet.get(row.wallet_id) ?? {
      total: 0,
      held: 0,
    };
    if (
      row.entry_type === "CREDIT" ||
      row.entry_type === "TRAVEL_COMP" ||
      row.entry_type === "DRIVER_EARNING"
    ) {
      current.total += row.amount_paise;
    } else if (row.entry_type === "HOLD") {
      current.held += row.amount_paise;
    } else if (row.entry_type === "RELEASE") {
      current.held -= row.amount_paise;
    } else if (row.entry_type === "DEBIT") {
      current.total -= row.amount_paise;
      current.held -= row.amount_paise;
    }
    expectedByWallet.set(row.wallet_id, current);
  }

  const accounts = (accountRows ?? []) as Array<{
    id: string;
    cached_balance_paise: number;
    held_balance_paise: number;
  }>;

  let totalCachedPaise = 0;
  let totalHeldPaise = 0;
  let totalExpectedPaise = 0;
  let totalExpectedHeldPaise = 0;
  let driftedAccounts = 0;

  for (const acc of accounts) {
    const actualTotal = acc.cached_balance_paise + acc.held_balance_paise;
    const expected = expectedByWallet.get(acc.id) ?? { total: 0, held: 0 };
    totalCachedPaise += acc.cached_balance_paise;
    totalHeldPaise += acc.held_balance_paise;
    totalExpectedPaise += expected.total;
    totalExpectedHeldPaise += expected.held;

    if (actualTotal !== expected.total || acc.held_balance_paise !== expected.held) {
      driftedAccounts += 1;
    }
  }

  const totalActualPaise = totalCachedPaise + totalHeldPaise;
  const totalDiffPaise = totalActualPaise - totalExpectedPaise;
  const totalHeldDiffPaise = totalHeldPaise - totalExpectedHeldPaise;

  return {
    status:
      driftedAccounts === 0 && totalDiffPaise === 0 && totalHeldDiffPaise === 0
        ? "OK"
        : "DRIFT",
    total_accounts: accounts.length,
    drifted_accounts: driftedAccounts,
    total_cached_paise: totalCachedPaise,
    total_held_paise: totalHeldPaise,
    total_actual_paise: totalActualPaise,
    total_expected_paise: totalExpectedPaise,
    total_diff_paise: totalDiffPaise,
    total_held_diff_paise: totalHeldDiffPaise,
  };
}
