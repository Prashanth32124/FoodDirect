import { NextResponse } from "next/server";
import { authErrorResponse, requireRole } from "@/lib/auth";
import {
  expireUnconfirmedOrders,
  UNPAID_ORDER_EXPIRY_MS,
} from "@/lib/orders/expire";
import { canRevealDeliveryOtpToCustomer } from "@/lib/orders/otp-gate";
import { canExposeDriverContactToCustomer } from "@/lib/orders/privacy";
import { signOrderEvidencePhotos } from "@/lib/storage/evidence";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OrderRow } from "@/types/database";

export async function GET(request: Request) {
  try {
    const user = await requireRole(request, ["customer", "admin"]);
    const admin = createAdminClient();
    const url = new URL(request.url);
    const rawLimit = Number(url.searchParams.get("limit"));
    const limit =
      Number.isFinite(rawLimit) && rawLimit >= 1
        ? Math.min(50, Math.floor(rawLimit))
        : 30;
    const rawOffset = Number(url.searchParams.get("offset"));
    const offset =
      Number.isFinite(rawOffset) && rawOffset >= 0
        ? Math.floor(rawOffset)
        : 0;

    const ordersSelectCols =
      "id, order_code, customer_id, restaurant_id, driver_id, status, delivery_address, delivery_lat, delivery_lng, house_flat_no, building_street, landmark, area_locality, city, pincode, delivery_accuracy_m, location_source, distance_meters, food_base_paise, food_gst_paise, food_subtotal_paise, delivery_base_paise, delivery_gst_paise, delivery_fee_paise, platform_fee_paise, tip_paise, wallet_used_paise, upi_paid_paise, total_paise, qr_scanned_at, delivered_at, merchant_deadline_at, merchant_ready_at, driver_arrived_at, pickup_bill_photo_url, handover_photo_url, all_items_confirmed, handover_mode, otp_unlocked_at, otp_verified_at, cancel_stage, created_at, updated_at";

    const ordersQuery = admin
      .from("orders")
      .select(ordersSelectCols)
      .eq("customer_id", user.id)
      .order("created_at", { ascending: false });

    const { data: orders, error } =
      offset > 0
        ? await ordersQuery.range(offset, offset + limit)
        : await ordersQuery.limit(limit + 1);

    if (error) {
      return NextResponse.json(
        { error: error.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const fetchedOrders = (orders ?? []) as OrderRow[];
    let hasMore = fetchedOrders.length > limit;
    let orderList = fetchedOrders.slice(0, limit);

    // Lazy expiry only when this customer has an overdue PAID_ESCROW or stale CREATED order
    const nowMs = Date.now();
    const hasExpirableOrder = orderList.some(
      (o) =>
        (o.status === "PAID_ESCROW" &&
          Boolean(o.merchant_deadline_at) &&
          Date.parse(o.merchant_deadline_at as string) < nowMs) ||
        (o.status === "CREATED" &&
          Date.parse(o.created_at) < nowMs - UNPAID_ORDER_EXPIRY_MS)
    );
    if (hasExpirableOrder) {
      await expireUnconfirmedOrders({ customerId: user.id }).catch((err) => {
        console.warn("[FoodDirect][OrdersList] lazy expire error:", err);
      });
      const refreshQuery = admin
        .from("orders")
        .select(ordersSelectCols)
        .eq("customer_id", user.id)
        .order("created_at", { ascending: false });
      const { data: refreshed } =
        offset > 0
          ? await refreshQuery.range(offset, offset + limit)
          : await refreshQuery.limit(limit + 1);
      if (refreshed) {
        const refreshedRows = refreshed as OrderRow[];
        hasMore = refreshedRows.length > limit;
        orderList = refreshedRows.slice(0, limit);
      }
    }
    const restaurantIds = [...new Set(orderList.map((o) => o.restaurant_id))];
    const orderIds = orderList.map((o) => o.id);
    const activeDriverIds = [
      ...new Set(
        orderList
          .filter(
            (o) =>
              o.driver_id &&
              canExposeDriverContactToCustomer(
                o.status,
                o.customer_id === user.id,
                true
              )
          )
          .map((o) => o.driver_id as string)
      ),
    ];

    // STRICT SECURITY RULE: Only query/return OTPs for orders explicitly unlocked via Path 1 or Path 2
    const unlockedOtpIds = orderList
      .filter((o) => canRevealDeliveryOtpToCustomer(o, user.id))
      .map((o) => o.id);

    const [restsRes, driverUsersRes, itemRowsRes, otpRowsRes] =
      await Promise.all([
        restaurantIds.length > 0
          ? admin
              .from("restaurants")
              .select("id, name, area, lat, lng")
              .in("id", restaurantIds)
          : Promise.resolve({ data: null }),
        activeDriverIds.length > 0
          ? admin
              .from("users")
              .select("id, full_name, phone")
              .in("id", activeDriverIds)
          : Promise.resolve({ data: null }),
        orderIds.length > 0
          ? admin
              .from("order_items")
              .select("order_id, qty")
              .in("order_id", orderIds)
          : Promise.resolve({ data: null }),
        unlockedOtpIds.length > 0
          ? admin
              .from("order_delivery_otps")
              .select("order_id, otp_code")
              .in("order_id", unlockedOtpIds)
          : Promise.resolve({ data: null }),
      ]);

    const restaurantMap = new Map<
      string,
      { id: string; name: string; area: string; lat?: number; lng?: number }
    >();
    for (const r of (restsRes.data ?? []) as {
      id: string;
      name: string;
      area: string;
      lat?: number;
      lng?: number;
    }[]) {
      restaurantMap.set(r.id, r);
    }

    const driverContactMap = new Map<
      string,
      { full_name: string | null; phone: string | null }
    >();
    for (const du of (driverUsersRes.data ?? []) as Array<{
      id: string;
      full_name: string | null;
      phone: string | null;
    }>) {
      driverContactMap.set(du.id, {
        full_name: du.full_name ?? null,
        phone: du.phone ?? null,
      });
    }

    const itemCounts = new Map<string, number>();
    for (const row of (itemRowsRes.data ?? []) as {
      order_id: string;
      qty: number;
    }[]) {
      itemCounts.set(row.order_id, (itemCounts.get(row.order_id) ?? 0) + row.qty);
    }

    const otpMap = new Map<string, string>();
    for (const row of (otpRowsRes.data ?? []) as {
      order_id: string;
      otp_code: string;
    }[]) {
      otpMap.set(row.order_id, row.otp_code);
    }

    const signedOrders = await Promise.all(
      orderList.map(async (order) => {
        const exposeDriver =
          order.driver_id &&
          canExposeDriverContactToCustomer(
            order.status,
            order.customer_id === user.id,
            true
          );
        const driverContact = exposeDriver
          ? driverContactMap.get(order.driver_id as string)
          : undefined;
        const allowOtp = canRevealDeliveryOtpToCustomer(order, user.id);
        return signOrderEvidencePhotos(admin, {
          ...order,
          driver_arrived_at: order.driver_arrived_at ?? null,
          pickup_bill_photo_url: order.pickup_bill_photo_url ?? null,
          handover_photo_url: order.handover_photo_url ?? null,
          all_items_confirmed: Boolean(order.all_items_confirmed),
          handover_mode: order.handover_mode ?? null,
          otp_unlocked_at: order.otp_unlocked_at ?? null,
          driver_name: driverContact?.full_name ?? null,
          driver_phone: driverContact?.phone ?? null,
          delivery_otp: allowOtp ? (otpMap.get(order.id) ?? null) : null,
          restaurant: restaurantMap.get(order.restaurant_id) ?? null,
          item_count: itemCounts.get(order.id) ?? 0,
        });
      })
    );

    return NextResponse.json({
      orders: signedOrders,
      has_more: hasMore,
      next_offset: hasMore ? offset + limit : null,
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
