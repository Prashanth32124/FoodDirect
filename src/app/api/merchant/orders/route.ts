import { NextResponse } from "next/server";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { expireUnconfirmedOrders } from "@/lib/orders/expire";
import { resolveEffectiveSettlementMode } from "@/lib/settlement-display";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OrderItemRow, OrderStatus } from "@/types/database";

const ACTIVE_STATUSES: ReadonlySet<OrderStatus> = new Set([
  "CONFIRMED",
  "DRIVER_ASSIGNED",
  "DRIVER_AT_RESTAURANT",
  "QR_SCANNED_PAID",
  "OUT_FOR_DELIVERY",
]);

const HISTORY_STATUSES: ReadonlySet<OrderStatus> = new Set([
  "DELIVERED",
  "CANCELLED_FREE",
  "CANCELLED_POST_ACCEPT",
]);

interface MerchantOrderDbRow {
  id: string;
  order_code: string;
  restaurant_id: string;
  driver_id: string | null;
  status: OrderStatus;
  delivery_address: string;
  distance_meters: number;
  food_base_paise?: number | null;
  food_subtotal_paise: number;
  total_paise: number;
  merchant_deadline_at: string | null;
  merchant_ready_at?: string | null;
  cancel_stage: string | null;
  created_at: string;
  updated_at: string;
}

export async function GET(request: Request) {
  try {
    const user = await requireRole(request, ["merchant"]);
    const admin = createAdminClient();

    const { data: restRows, error: restError } = await admin
      .from("restaurants")
      .select(
        "id, name, area, is_open, settlement_mode, payu_child_merchant_key, payout_account_holder, payout_upi_id, payout_bank_last4, payout_ifsc"
      )
      .eq("owner_user_id", user.id)
      .order("created_at", { ascending: true });

    if (restError) {
      return NextResponse.json(
        { error: restError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const restaurants = ((restRows ?? []) as Array<{
      id: string;
      name: string;
      area: string;
      is_open: boolean;
      settlement_mode?: string | null;
      payu_child_merchant_key?: string | null;
      payout_account_holder?: string | null;
      payout_upi_id?: string | null;
      payout_bank_last4?: string | null;
      payout_ifsc?: string | null;
    }>).map((r) => ({
      id: r.id,
      name: r.name,
      area: r.area,
      is_open: r.is_open,
      settlement_mode: resolveEffectiveSettlementMode(r),
      has_payu_child_merchant_key: Boolean(
        typeof r.payu_child_merchant_key === "string" &&
          r.payu_child_merchant_key.trim()
      ),
      payout_account_holder: r.payout_account_holder ?? null,
      payout_upi_id: r.payout_upi_id ?? null,
      payout_bank_last4: r.payout_bank_last4 ?? null,
      payout_ifsc: r.payout_ifsc ?? null,
    }));

    if (restaurants.length === 0) {
      return NextResponse.json({
        restaurants: [],
        incoming: [],
        active: [],
        history: [],
        payouts: [],
        settlement_splits: [],
      });
    }

    const restaurantIds = restaurants.map((r) => r.id);
    const restaurantMap = new Map(restaurants.map((r) => [r.id, r]));

    // Safeguard #3: auto-expire any overdue PAID_ESCROW orders for this merchant
    await expireUnconfirmedOrders({ restaurantIds }).catch((err) => {
      console.warn("[FoodDirect][MerchantOrders] expire check failed:", err);
    });

    // Explicitly omit delivery_otp (never leaked to merchants)
    const { data: orderRows, error: orderError } = await admin
      .from("orders")
      .select(
        "id, order_code, restaurant_id, driver_id, status, delivery_address, distance_meters, food_base_paise, food_subtotal_paise, total_paise, merchant_deadline_at, merchant_ready_at, cancel_stage, created_at, updated_at"
      )
      .in("restaurant_id", restaurantIds)
      .order("created_at", { ascending: false })
      .limit(100);

    if (orderError) {
      return NextResponse.json(
        { error: orderError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const orders = (orderRows ?? []) as MerchantOrderDbRow[];
    const orderIds = orders.map((o) => o.id);

    const itemsByOrder = new Map<
      string,
      Array<{
        id: string;
        item_name_snapshot: string;
        qty: number;
        unit_base_price_paise?: number | null;
        unit_price_paise: number;
      }>
    >();
    if (orderIds.length > 0) {
      const { data: itemRows } = await admin
        .from("order_items")
        .select("id, order_id, item_name_snapshot, qty, unit_base_price_paise, unit_price_paise")
        .in("order_id", orderIds);

      for (const row of (itemRows ?? []) as Array<
        Pick<OrderItemRow, "id" | "order_id" | "item_name_snapshot" | "qty" | "unit_price_paise"> & {
          unit_base_price_paise?: number | null;
        }
      >) {
        const list = itemsByOrder.get(row.order_id) ?? [];
        list.push({
          id: row.id,
          item_name_snapshot: row.item_name_snapshot,
          qty: row.qty,
          unit_base_price_paise: row.unit_base_price_paise ?? row.unit_price_paise,
          unit_price_paise: row.unit_price_paise,
        });
        itemsByOrder.set(row.order_id, list);
      }
    }

    let settlementSplits: Array<{
      id: string;
      order_id: string;
      order_code: string | null;
      restaurant_id: string;
      restaurant_name: string;
      restaurant_amount_paise: number;
      restaurant_status: string;
      qr_scanned_at: string | null;
      payu_split_ref: string | null;
      settlement_utr: string | null;
      settled_at: string | null;
      created_at: string;
      updated_at: string;
      settlement_mode: "ledger_manual" | "payu_split";
      has_payu_child_merchant_key: boolean;
      payout_upi_id: string | null;
      payout_bank_last4: string | null;
      payout_ifsc: string | null;
    }> = [];
    const splitByOrderId = new Map<
      string,
      (typeof settlementSplits)[number]
    >();

    const orderCodeById = new Map(orders.map((o) => [o.id, o.order_code]));
    try {
      const { data: splitRows } = await admin
        .from("order_settlement_splits")
        .select(
          "id, order_id, restaurant_id, restaurant_amount_paise, restaurant_status, qr_scanned_at, payu_split_ref, settlement_utr, settled_at, created_at, updated_at"
        )
        .in("restaurant_id", restaurantIds)
        .order("updated_at", { ascending: false })
        .limit(50);

      settlementSplits = ((splitRows ?? []) as Array<Record<string, unknown>>).map(
        (s) => {
          const rest = restaurantMap.get(String(s.restaurant_id));
          const enriched = {
            id: String(s.id),
            order_id: String(s.order_id),
            order_code: orderCodeById.get(String(s.order_id)) ?? null,
            restaurant_id: String(s.restaurant_id),
            restaurant_name: rest?.name ?? "Restaurant",
            restaurant_amount_paise: Number(s.restaurant_amount_paise ?? 0),
            restaurant_status: String(s.restaurant_status),
            qr_scanned_at: (s.qr_scanned_at as string | null) ?? null,
            payu_split_ref: (s.payu_split_ref as string | null) ?? null,
            settlement_utr: (s.settlement_utr as string | null) ?? null,
            settled_at: (s.settled_at as string | null) ?? null,
            created_at: String(s.created_at ?? ""),
            updated_at: String(s.updated_at ?? s.created_at ?? ""),
            settlement_mode: rest?.settlement_mode ?? "ledger_manual",
            has_payu_child_merchant_key: Boolean(
              rest?.has_payu_child_merchant_key
            ),
            payout_upi_id: rest?.payout_upi_id ?? null,
            payout_bank_last4: rest?.payout_bank_last4 ?? null,
            payout_ifsc: rest?.payout_ifsc ?? null,
          };
          splitByOrderId.set(enriched.order_id, enriched);
          return enriched;
        }
      );
    } catch {
      // Non-blocking for legacy mocked unit tests
    }

    const enrich = (order: MerchantOrderDbRow) => ({
      ...order,
      food_base_paise:
        typeof order.food_base_paise === "number" && order.food_base_paise > 0
          ? order.food_base_paise
          : order.food_subtotal_paise,
      restaurant: restaurantMap.get(order.restaurant_id) ?? null,
      items: itemsByOrder.get(order.id) ?? [],
      settlement_split: splitByOrderId.get(order.id) ?? null,
    });

    const incoming = orders
      .filter((o) => o.status === "PAID_ESCROW")
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
      .map(enrich);

    const active = orders
      .filter((o) => ACTIVE_STATUSES.has(o.status))
      .map(enrich);

    const history = orders
      .filter((o) => HISTORY_STATUSES.has(o.status))
      .slice(0, 20)
      .map(enrich);

    const { data: payoutRows } = await admin
      .from("payout_transfers")
      .select(
        "id, order_id, recipient_id, amount_paise, pg_transfer_ref, status, created_at"
      )
      .eq("recipient_type", "RESTAURANT")
      .in("recipient_id", restaurantIds)
      .order("created_at", { ascending: false })
      .limit(20);

    return NextResponse.json({
      restaurants,
      incoming,
      active,
      history,
      payouts: payoutRows ?? [],
      settlement_splits: settlementSplits,
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
