import { NextResponse } from "next/server";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { expireUnconfirmedOrders } from "@/lib/orders/expire";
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
      .select("id, name, area, is_open")
      .eq("owner_user_id", user.id)
      .order("created_at", { ascending: true });

    if (restError) {
      return NextResponse.json(
        { error: restError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const restaurants = (restRows ?? []) as {
      id: string;
      name: string;
      area: string;
      is_open: boolean;
    }[];

    if (restaurants.length === 0) {
      return NextResponse.json({
        restaurants: [],
        incoming: [],
        active: [],
        history: [],
        payouts: [],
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

    const enrich = (order: MerchantOrderDbRow) => ({
      ...order,
      food_base_paise:
        typeof order.food_base_paise === "number" && order.food_base_paise > 0
          ? order.food_base_paise
          : order.food_subtotal_paise,
      restaurant: restaurantMap.get(order.restaurant_id) ?? null,
      items: itemsByOrder.get(order.id) ?? [],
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
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
