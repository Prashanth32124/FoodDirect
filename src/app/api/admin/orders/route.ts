import { NextResponse } from "next/server";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { resolveEffectiveSettlementMode } from "@/lib/settlement-display";
import { signOrderEvidencePhotos } from "@/lib/storage/evidence";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OrderStatus, PayoutStatus } from "@/types/database";

const ACTIVE_STATUSES: OrderStatus[] = [
  "CREATED",
  "PAID_ESCROW",
  "CONFIRMED",
  "DRIVER_ASSIGNED",
  "DRIVER_AT_RESTAURANT",
  "QR_SCANNED_PAID",
  "OUT_FOR_DELIVERY",
];

const CANCELLED_STATUSES: OrderStatus[] = [
  "CANCELLED_FREE",
  "CANCELLED_POST_ACCEPT",
];

const VALID_EXACT_STATUSES = new Set<OrderStatus>([
  ...ACTIVE_STATUSES,
  "DELIVERED",
  ...CANCELLED_STATUSES,
]);

interface AdminOrderRaw {
  id: string;
  order_code: string;
  customer_id: string;
  restaurant_id: string;
  driver_id: string | null;
  status: OrderStatus;
  delivery_address: string;
  delivery_lat?: number | null;
  delivery_lng?: number | null;
  house_flat_no?: string | null;
  building_street?: string | null;
  landmark?: string | null;
  area_locality?: string | null;
  city?: string | null;
  pincode?: string | null;
  delivery_accuracy_m?: number | null;
  location_source?: string | null;
  distance_meters: number;
  food_subtotal_paise: number;
  delivery_fee_paise: number;
  platform_fee_paise: number;
  wallet_used_paise: number;
  upi_paid_paise: number;
  total_paise: number;
  cancel_stage: string | null;
  qr_scanned_at: string | null;
  pickup_bill_photo_url?: string | null;
  handover_photo_url?: string | null;
  dispute_open_bag_photo_url?: string | null;
  handover_mode?: string | null;
  all_items_confirmed?: boolean;
  merchant_ready_at?: string | null;
  deadlock_escalated_at?: string | null;
  created_at: string;
  updated_at: string;
}

export async function GET(request: Request) {
  try {
    await requireRole(request, ["admin"]);

    const url = new URL(request.url);
    const statusParam = url.searchParams.get("status")?.trim().toUpperCase() ?? "";
    const searchParam = url.searchParams.get("search")?.trim() ?? "";
    const sanitizedSearch = searchParam.replace(/[%_,()]/g, "").trim();
    const limitRaw = Number(url.searchParams.get("limit") ?? "50");
    const limit =
      Number.isFinite(limitRaw) && limitRaw >= 1
        ? Math.min(100, Math.floor(limitRaw))
        : 50;
    const offsetRaw = Number(url.searchParams.get("offset") ?? "0");
    const offset =
      Number.isFinite(offsetRaw) && offsetRaw >= 0
        ? Math.floor(offsetRaw)
        : 0;

    const admin = createAdminClient();
    let query = admin
      .from("orders")
      .select(
        "id, order_code, customer_id, restaurant_id, driver_id, status, delivery_address, delivery_lat, delivery_lng, house_flat_no, building_street, landmark, area_locality, city, pincode, delivery_accuracy_m, location_source, distance_meters, food_subtotal_paise, delivery_fee_paise, platform_fee_paise, wallet_used_paise, upi_paid_paise, total_paise, cancel_stage, qr_scanned_at, pickup_bill_photo_url, handover_photo_url, dispute_open_bag_photo_url, handover_mode, all_items_confirmed, merchant_ready_at, deadlock_escalated_at, created_at, updated_at"
      )
      .order("created_at", { ascending: false });

    if (statusParam === "ACTIVE") {
      query = query.in("status", ACTIVE_STATUSES);
    } else if (statusParam === "CANCELLED") {
      query = query.in("status", CANCELLED_STATUSES);
    } else if (
      statusParam.length > 0 &&
      statusParam !== "ALL" &&
      VALID_EXACT_STATUSES.has(statusParam as OrderStatus)
    ) {
      query = query.eq("status", statusParam);
    }

    if (sanitizedSearch.length > 0) {
      query = query.ilike("order_code", `%${sanitizedSearch}%`);
    }

    if (offset === 0) {
      query = query.limit(limit + 1);
    } else {
      query = query.range(offset, offset + limit);
    }

    const { data: orderRowsData, error: ordersError } = await query;
    if (ordersError) {
      return NextResponse.json(
        { error: ordersError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const rawOrdersFetched = (orderRowsData ?? []) as AdminOrderRaw[];
    const hasMore = rawOrdersFetched.length > limit;
    const rawOrders = hasMore
      ? rawOrdersFetched.slice(0, limit)
      : rawOrdersFetched;

    if (rawOrders.length === 0) {
      return NextResponse.json({ orders: [], has_more: false });
    }

    const orderIds = rawOrders.map((o) => o.id);
    const restIds = [...new Set(rawOrders.map((o) => o.restaurant_id))];
    const userIds = [
      ...new Set(
        rawOrders.flatMap((o) => (o.driver_id ? [o.customer_id, o.driver_id] : [o.customer_id]))
      ),
    ];

    const [{ data: restRows }, { data: userRows }, { data: itemRows }, { data: transferRows }] =
      await Promise.all([
        admin
          .from("restaurants")
          .select(
            "id, name, area, settlement_mode, payu_child_merchant_key, payout_upi_id, payout_bank_last4, payout_ifsc"
          )
          .in("id", restIds),
        admin.from("users").select("id, full_name, phone").in("id", userIds),
        admin.from("order_items").select("order_id, qty").in("order_id", orderIds),
        admin
          .from("payout_transfers")
          .select(
            "id, order_id, recipient_type, status, amount_paise, pg_transfer_ref, idempotency_key, retry_count, created_at"
          )
          .in("order_id", orderIds)
          .eq("recipient_type", "RESTAURANT")
          .order("created_at", { ascending: false }),
      ]);

    type SplitSummary = {
      id: string;
      restaurant_status: string;
      driver_status: string;
      restaurant_amount_paise: number;
      payu_split_ref: string | null;
      settlement_utr: string | null;
      settled_at: string | null;
      qr_scanned_at: string | null;
    };
    const splitsMap = new Map<string, SplitSummary>();
    try {
      const { data: splitRows } = await admin
        .from("order_settlement_splits")
        .select(
          "id, order_id, restaurant_status, driver_status, restaurant_amount_paise, payu_split_ref, settlement_utr, settled_at, qr_scanned_at"
        )
        .in("order_id", orderIds);
      for (const s of (splitRows ?? []) as Array<
        SplitSummary & { order_id: string }
      >) {
        splitsMap.set(s.order_id, {
          id: s.id,
          restaurant_status: s.restaurant_status,
          driver_status: s.driver_status,
          restaurant_amount_paise: s.restaurant_amount_paise,
          payu_split_ref: s.payu_split_ref ?? null,
          settlement_utr: s.settlement_utr ?? null,
          settled_at: s.settled_at ?? null,
          qr_scanned_at: s.qr_scanned_at ?? null,
        });
      }
    } catch {
      // Non-blocking for legacy mocked unit tests
    }

    const restMap = new Map<
      string,
      {
        id: string;
        name: string;
        area: string;
        settlement_mode: "ledger_manual" | "payu_split";
        has_payu_child_merchant_key: boolean;
        payout_upi_id: string | null;
        payout_bank_last4: string | null;
        payout_ifsc: string | null;
      }
    >();
    for (const r of (restRows ?? []) as Array<{
      id: string;
      name: string;
      area: string;
      settlement_mode?: string | null;
      payu_child_merchant_key?: string | null;
      payout_upi_id?: string | null;
      payout_bank_last4?: string | null;
      payout_ifsc?: string | null;
    }>) {
      restMap.set(r.id, {
        id: r.id,
        name: r.name,
        area: r.area,
        settlement_mode: resolveEffectiveSettlementMode(r),
        has_payu_child_merchant_key: Boolean(
          typeof r.payu_child_merchant_key === "string" &&
            r.payu_child_merchant_key.trim()
        ),
        payout_upi_id: r.payout_upi_id ?? null,
        payout_bank_last4: r.payout_bank_last4 ?? null,
        payout_ifsc: r.payout_ifsc ?? null,
      });
    }

    const userMap = new Map<string, { id: string; full_name: string | null; phone: string }>();
    for (const u of (userRows ?? []) as Array<{
      id: string;
      full_name: string | null;
      phone: string;
    }>) {
      userMap.set(u.id, u);
    }

    const itemCountMap = new Map<string, number>();
    for (const i of (itemRows ?? []) as Array<{ order_id: string; qty: number }>) {
      itemCountMap.set(i.order_id, (itemCountMap.get(i.order_id) ?? 0) + i.qty);
    }

    type TransferSummary = {
      id: string;
      status: PayoutStatus;
      amount_paise: number;
      pg_transfer_ref: string | null;
      idempotency_key: string;
      retry_count: number;
    };
    const payoutsMap = new Map<string, TransferSummary[]>();
    for (const t of (transferRows ?? []) as Array<
      TransferSummary & { order_id: string }
    >) {
      const list = payoutsMap.get(t.order_id) ?? [];
      list.push({
        id: t.id,
        status: t.status,
        amount_paise: t.amount_paise,
        pg_transfer_ref: t.pg_transfer_ref,
        idempotency_key: t.idempotency_key,
        retry_count: t.retry_count,
      });
      payoutsMap.set(t.order_id, list);
    }

    const orders = await Promise.all(
      rawOrders.map(async (o) => {
        const transfers = payoutsMap.get(o.id) ?? [];
        const signed = await signOrderEvidencePhotos(admin, {
          ...o,
          pickup_bill_photo_url: o.pickup_bill_photo_url ?? null,
          handover_photo_url: o.handover_photo_url ?? null,
          dispute_open_bag_photo_url: o.dispute_open_bag_photo_url ?? null,
        });
        return {
          ...signed,
          item_count: itemCountMap.get(o.id) ?? 0,
          restaurant: restMap.get(o.restaurant_id) ?? null,
          customer: userMap.get(o.customer_id) ?? null,
          driver: o.driver_id ? (userMap.get(o.driver_id) ?? null) : null,
          payout: transfers[0] ?? null,
          payout_transfers: transfers,
          settlement_split: splitsMap.get(o.id) ?? null,
        };
      })
    );

    return NextResponse.json({ orders, has_more: hasMore });
  } catch (error) {
    return authErrorResponse(error);
  }
}
