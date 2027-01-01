import { NextResponse } from "next/server";
import { authErrorResponse, requireRole } from "@/lib/auth";
import {
  computeDriverJobMetrics,
  getDriverAcceptRadiusKm,
  getDriverPreviewRadiusKm,
  getRoadDistanceFactor,
  resolveLockedDriverPayoutPaise,
  roundKm1,
} from "@/lib/orders/driver-dispatch";
import { canExposeCustomerContactToDriver } from "@/lib/orders/privacy";
import { formatOrderPayoutIdempotencyKey } from "@/lib/payments/payouts";
import { resolveEffectiveSettlementMode } from "@/lib/settlement-display";
import { signOrderEvidencePhotos } from "@/lib/storage/evidence";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OrderStatus } from "@/types/database";

const DRIVER_ACTIVE_STATUSES: OrderStatus[] = [
  "DRIVER_ASSIGNED",
  "DRIVER_AT_RESTAURANT",
  "QR_SCANNED_PAID",
  "OUT_FOR_DELIVERY",
];

interface SafeDriverOrderRow {
  id: string;
  order_code: string;
  customer_id?: string | null;
  restaurant_id: string;
  driver_id: string | null;
  status: OrderStatus;
  delivery_address: string;
  delivery_lat: number;
  delivery_lng: number;
  house_flat_no?: string | null;
  building_street?: string | null;
  landmark?: string | null;
  area_locality?: string | null;
  city?: string | null;
  pincode?: string | null;
  delivery_accuracy_m?: number | null;
  location_source?: string | null;
  distance_meters: number;
  delivery_base_paise?: number | null;
  delivery_fee_paise: number;
  tip_paise?: number | null;
  food_base_paise?: number | null;
  food_subtotal_paise: number;
  qr_scanned_at: string | null;
  merchant_ready_at?: string | null;
  driver_arrived_at?: string | null;
  pickup_bill_photo_url?: string | null;
  pickup_photo_meta?: Record<string, unknown> | null;
  handover_photo_url?: string | null;
  handover_photo_meta?: Record<string, unknown> | null;
  dispute_open_bag_photo_url?: string | null;
  dispute_open_bag_photo_meta?: Record<string, unknown> | null;
  all_items_confirmed?: boolean;
  handover_mode?: string | null;
  otp_unlocked_at?: string | null;
  doorstep_dispute_json?: Record<string, unknown> | null;
  deadlock_escalated_at?: string | null;
  created_at: string;
}

interface SafeRestaurantRow {
  id: string;
  name: string;
  area: string;
  address: string;
  lat: number;
  lng: number;
  settlement_mode?: string | null;
  payu_child_merchant_key?: string | null;
  payout_upi_id?: string | null;
  payout_bank_last4?: string | null;
  payout_ifsc?: string | null;
}

interface SafeRestaurantPublicRow {
  id: string;
  name: string;
  area: string;
  address: string;
  lat: number;
  lng: number;
  settlement_mode: "ledger_manual" | "payu_split";
  has_payu_child_merchant_key: boolean;
  payout_upi_id: string | null;
  payout_bank_last4: string | null;
  payout_ifsc: string | null;
}

function parseFiniteCoord(
  raw: string | number | null | undefined,
  min: number,
  max: number
): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num) || num < min || num > max) return null;
  return num;
}

export async function GET(request: Request) {
  try {
    const user = await requireRole(request, ["driver"]);
    const admin = createAdminClient();
    const url = new URL(request.url);
    const acceptRadiusKm = getDriverAcceptRadiusKm();
    const previewRadiusKm = getDriverPreviewRadiusKm();
    const roadDistanceFactor = getRoadDistanceFactor();

    const { data: profileData } = await admin
      .from("driver_profiles")
      .select("user_id, vehicle_number, is_online, current_lat, current_lng, last_ping_at")
      .eq("user_id", user.id)
      .maybeSingle();

    const profile = {
      is_online: Boolean(profileData?.is_online),
      vehicle_number: (profileData?.vehicle_number as string | null) ?? null,
    };

    const queryLat = parseFiniteCoord(url.searchParams.get("lat"), -90, 90);
    const queryLng = parseFiniteCoord(url.searchParams.get("lng"), -180, 180);
    const hasQueryCoords = queryLat !== null && queryLng !== null;

    const savedLat = parseFiniteCoord(
      profileData?.current_lat as number | null | undefined,
      -90,
      90
    );
    const savedLng = parseFiniteCoord(
      profileData?.current_lng as number | null | undefined,
      -180,
      180
    );
    const hasSavedCoords = savedLat !== null && savedLng !== null;

    const driverLat = hasQueryCoords ? queryLat : hasSavedCoords ? savedLat : null;
    const driverLng = hasQueryCoords ? queryLng : hasSavedCoords ? savedLng : null;

    // Active order assigned to this driver (no delivery_otp exposed)
    const { data: activeRows } = await admin
      .from("orders")
      .select(
        "id, order_code, customer_id, restaurant_id, driver_id, status, delivery_address, delivery_lat, delivery_lng, house_flat_no, building_street, landmark, area_locality, city, pincode, delivery_accuracy_m, location_source, distance_meters, delivery_base_paise, delivery_fee_paise, tip_paise, food_base_paise, food_subtotal_paise, qr_scanned_at, merchant_ready_at, driver_arrived_at, pickup_bill_photo_url, pickup_photo_meta, handover_photo_url, handover_photo_meta, dispute_open_bag_photo_url, dispute_open_bag_photo_meta, all_items_confirmed, handover_mode, otp_unlocked_at, doorstep_dispute_json, deadlock_escalated_at, created_at"
      )
      .eq("driver_id", user.id)
      .in("status", DRIVER_ACTIVE_STATUSES)
      .order("created_at", { ascending: false })
      .limit(1);

    const activeRaw = ((activeRows ?? []) as SafeDriverOrderRow[])[0] ?? null;

    // Safeguard #3: return empty available_jobs when driver is offline
    let availableRaw: SafeDriverOrderRow[] = [];
    if (profile.is_online) {
      // ONLY return CONFIRMED unassigned jobs — NEVER PAID_ESCROW or CREATED!
      const { data: openRows, error: openError } = await admin
        .from("orders")
        .select(
          "id, order_code, restaurant_id, driver_id, status, delivery_address, delivery_lat, delivery_lng, house_flat_no, building_street, landmark, area_locality, city, pincode, delivery_accuracy_m, location_source, distance_meters, delivery_base_paise, delivery_fee_paise, tip_paise, food_base_paise, food_subtotal_paise, qr_scanned_at, merchant_ready_at, created_at"
        )
        .eq("status", "CONFIRMED")
        .order("created_at", { ascending: true })
        .limit(50);

      if (openError) {
        return NextResponse.json(
          { error: openError.message, code: "DB_ERROR" },
          { status: 500 }
        );
      }

      availableRaw = ((openRows ?? []) as SafeDriverOrderRow[]).filter(
        (o) => o.status === "CONFIRMED" && o.driver_id === null
      );
    }

    const allOrders = activeRaw ? [activeRaw, ...availableRaw] : availableRaw;
    const restaurantIds = [...new Set(allOrders.map((o) => o.restaurant_id))];
    const orderIds = allOrders.map((o) => o.id);

    const restaurantMap = new Map<string, SafeRestaurantPublicRow>();
    if (restaurantIds.length > 0) {
      // Safe columns ONLY — never qr_secret_token, pg_beneficiary_id, or raw payu_child_merchant_key in output
      const { data: restRows } = await admin
        .from("restaurants")
        .select(
          "id, name, area, address, lat, lng, settlement_mode, payu_child_merchant_key, payout_upi_id, payout_bank_last4, payout_ifsc"
        )
        .in("id", restaurantIds);

      for (const r of (restRows ?? []) as SafeRestaurantRow[]) {
        restaurantMap.set(r.id, {
          id: r.id,
          name: r.name,
          area: r.area,
          address: r.address,
          lat: r.lat,
          lng: r.lng,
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
    }

    const itemCounts = new Map<string, number>();
    const itemsByOrder = new Map<
      string,
      Array<{ id: string; item_name_snapshot: string; qty: number; unit_price_paise: number }>
    >();
    if (orderIds.length > 0) {
      const { data: itemRows } = await admin
        .from("order_items")
        .select("id, order_id, item_name_snapshot, qty, unit_price_paise")
        .in("order_id", orderIds);

      for (const row of (itemRows ?? []) as {
        id: string;
        order_id: string;
        item_name_snapshot: string;
        qty: number;
        unit_price_paise: number;
      }[]) {
        itemCounts.set(row.order_id, (itemCounts.get(row.order_id) ?? 0) + row.qty);
        const list = itemsByOrder.get(row.order_id) ?? [];
        list.push({
          id: row.id,
          item_name_snapshot: row.item_name_snapshot,
          qty: row.qty,
          unit_price_paise: row.unit_price_paise,
        });
        itemsByOrder.set(row.order_id, list);
      }
    }

    let activePayoutRef: string | null = null;
    let activePayoutStatus: string | null = null;
    let activeSettlementSplit: {
      restaurant_status: string;
      driver_status: string;
      restaurant_amount_paise: number;
      driver_delivery_paise: number;
      driver_tip_paise: number;
      qr_scanned_at: string | null;
      payu_split_ref: string | null;
      settlement_utr: string | null;
      settled_at: string | null;
    } | null = null;
    let activeCustomerName: string | null = null;
    let activeCustomerPhone: string | null = null;
    if (activeRaw) {
      const payoutKey = formatOrderPayoutIdempotencyKey(activeRaw.id);
      const { data: transferData } = await admin
        .from("payout_transfers")
        .select("pg_transfer_ref, status")
        .eq("idempotency_key", payoutKey)
        .maybeSingle();

      if (transferData) {
        activePayoutRef =
          (transferData.pg_transfer_ref as string | null) ?? null;
        activePayoutStatus = (transferData.status as string | null) ?? null;
      }

      try {
        const { data: splitData } = await admin
          .from("order_settlement_splits")
          .select(
            "restaurant_status, driver_status, restaurant_amount_paise, driver_delivery_paise, driver_tip_paise, qr_scanned_at, payu_split_ref, settlement_utr, settled_at"
          )
          .eq("order_id", activeRaw.id)
          .maybeSingle();
        if (splitData) {
          activeSettlementSplit = {
            restaurant_status: String(splitData.restaurant_status),
            driver_status: String(splitData.driver_status),
            restaurant_amount_paise: Number(splitData.restaurant_amount_paise ?? 0),
            driver_delivery_paise: Number(splitData.driver_delivery_paise ?? 0),
            driver_tip_paise: Number(splitData.driver_tip_paise ?? 0),
            qr_scanned_at: (splitData.qr_scanned_at as string | null) ?? null,
            payu_split_ref: (splitData.payu_split_ref as string | null) ?? null,
            settlement_utr: (splitData.settlement_utr as string | null) ?? null,
            settled_at: (splitData.settled_at as string | null) ?? null,
          };
        }
      } catch {
        // Non-blocking for legacy mocked unit tests
      }

      // Privacy gate: ONLY expose customer contact to assigned driver during OUT_FOR_DELIVERY
      if (
        activeRaw.customer_id &&
        canExposeCustomerContactToDriver(
          activeRaw.status,
          activeRaw.driver_id === user.id
        )
      ) {
        const { data: custData } = await admin
          .from("users")
          .select("full_name, phone")
          .eq("id", activeRaw.customer_id)
          .maybeSingle();

        if (custData) {
          activeCustomerName = (custData.full_name as string | null) ?? null;
          activeCustomerPhone = (custData.phone as string | null) ?? null;
        }
      }
    }

    const computeMetricsForOrder = (order: SafeDriverOrderRow) => {
      const rest = restaurantMap.get(order.restaurant_id) ?? null;
      const hasValidCoords =
        rest !== null &&
        typeof rest.lat === "number" &&
        Number.isFinite(rest.lat) &&
        typeof rest.lng === "number" &&
        Number.isFinite(rest.lng) &&
        typeof order.delivery_lat === "number" &&
        Number.isFinite(order.delivery_lat) &&
        typeof order.delivery_lng === "number" &&
        Number.isFinite(order.delivery_lng);

      if (!hasValidCoords) {
        return null;
      }

      return computeDriverJobMetrics({
        driverLat,
        driverLng,
        restaurantLat: rest.lat,
        restaurantLng: rest.lng,
        customerLat: order.delivery_lat,
        customerLng: order.delivery_lng,
        acceptRadiusKm,
        previewRadiusKm,
        roadDistanceFactor,
      });
    };

    const enrich = (order: SafeDriverOrderRow, includeItems = false) => {
      const exposeCustomer =
        includeItems &&
        canExposeCustomerContactToDriver(
          order.status,
          order.driver_id === user.id
        );
      const metrics = computeMetricsForOrder(order);
      const driverPayoutPaise = resolveLockedDriverPayoutPaise(order);

      return {
        id: order.id,
        order_code: order.order_code,
        status: order.status,
        delivery_address: order.delivery_address,
        delivery_lat: order.delivery_lat,
        delivery_lng: order.delivery_lng,
        house_flat_no: order.house_flat_no ?? null,
        building_street: order.building_street ?? null,
        landmark: order.landmark ?? null,
        area_locality: order.area_locality ?? null,
        city: order.city ?? null,
        pincode: order.pincode ?? null,
        delivery_accuracy_m: order.delivery_accuracy_m ?? null,
        location_source: order.location_source ?? null,
        distance_meters: order.distance_meters,
        delivery_base_paise:
          typeof order.delivery_base_paise === "number"
            ? order.delivery_base_paise
            : order.delivery_fee_paise,
        delivery_fee_paise: order.delivery_fee_paise,
        tip_paise:
          typeof order.tip_paise === "number" && order.tip_paise > 0
            ? Math.trunc(order.tip_paise)
            : 0,
        driver_payout_paise: driverPayoutPaise,
        driver_payout: driverPayoutPaise,
        pickup_distance_km: metrics?.pickup_distance_km ?? null,
        drop_distance_km:
          metrics?.drop_distance_km ?? roundKm1((order.distance_meters || 0) / 1000),
        total_distance_km: metrics?.total_distance_km ?? null,
        straight_line_pickup_km: metrics?.straight_line_pickup_km ?? null,
        can_accept: metrics?.can_accept ?? false,
        accept_radius_km: metrics?.accept_radius_km ?? acceptRadiusKm,
        preview_radius_km: metrics?.preview_radius_km ?? previewRadiusKm,
        distance_to_zone_km: metrics?.distance_to_zone_km ?? null,
        food_base_paise:
          typeof order.food_base_paise === "number" && order.food_base_paise > 0
            ? order.food_base_paise
            : order.food_subtotal_paise,
        food_subtotal_paise: order.food_subtotal_paise,
        qr_scanned_at: order.qr_scanned_at,
        merchant_ready_at: order.merchant_ready_at ?? null,
        driver_arrived_at: includeItems ? (order.driver_arrived_at ?? null) : null,
        ...(includeItems
          ? {
              pickup_bill_photo_url: order.pickup_bill_photo_url ?? null,
              pickup_photo_meta: order.pickup_photo_meta ?? null,
              handover_photo_url: order.handover_photo_url ?? null,
              handover_photo_meta: order.handover_photo_meta ?? null,
              dispute_open_bag_photo_url:
                order.dispute_open_bag_photo_url ?? null,
              dispute_open_bag_photo_meta:
                order.dispute_open_bag_photo_meta ?? null,
              all_items_confirmed: Boolean(order.all_items_confirmed),
              handover_mode: order.handover_mode ?? null,
              otp_unlocked_at: order.otp_unlocked_at ?? null,
              doorstep_dispute_json: order.doorstep_dispute_json ?? null,
              deadlock_escalated_at: order.deadlock_escalated_at ?? null,
            }
          : {}),
        customer_name: exposeCustomer ? activeCustomerName : null,
        customer_phone: exposeCustomer ? activeCustomerPhone : null,
        item_count: itemCounts.get(order.id) ?? 0,
        ...(includeItems
          ? {
              items: itemsByOrder.get(order.id) ?? [],
              payout_transfer_ref: activePayoutRef,
              payout_status: activePayoutStatus,
              settlement_split: activeSettlementSplit,
            }
          : {}),
        created_at: order.created_at,
        restaurant: restaurantMap.get(order.restaurant_id) ?? null,
      };
    };

    const enrichedActive = activeRaw
      ? await signOrderEvidencePhotos(admin, enrich(activeRaw, true))
      : null;

    const availableJobs = availableRaw
      .filter((order) => {
        if (driverLat === null || driverLng === null) return true;
        const metrics = computeMetricsForOrder(order);
        if (!metrics) return true;
        return metrics.within_preview_radius;
      })
      .map((o) => enrich(o, false))
      .sort((a, b) => {
        if (a.can_accept !== b.can_accept) {
          return a.can_accept ? -1 : 1;
        }
        const distA =
          typeof a.straight_line_pickup_km === "number"
            ? a.straight_line_pickup_km
            : Number.POSITIVE_INFINITY;
        const distB =
          typeof b.straight_line_pickup_km === "number"
            ? b.straight_line_pickup_km
            : Number.POSITIVE_INFINITY;
        if (distA !== distB) {
          return distA - distB;
        }
        return Date.parse(a.created_at) - Date.parse(b.created_at);
      });

    return NextResponse.json({
      profile,
      active_order: enrichedActive,
      available_jobs: availableJobs,
      dispatch_config: {
        accept_radius_km: acceptRadiusKm,
        preview_radius_km: previewRadiusKm,
        road_distance_factor: roadDistanceFactor,
      },
      driver_location: {
        lat: driverLat,
        lng: driverLng,
      },
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
