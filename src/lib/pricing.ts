import "server-only";

import { haversineDistanceMeters } from "@/lib/geo";
import { computeGst5Paise } from "@/lib/gst";
import { assertPositiveInt } from "@/lib/money";
import { getOrderingHoursStatus } from "@/lib/orders/ordering-hours";
import { evaluateRestaurantHoursIst } from "@/lib/restaurant-hours";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  DEFAULT_SERVICE_CENTER_LAT,
  DEFAULT_SERVICE_CENTER_LNG,
  DEFAULT_SERVICE_RADIUS_KM,
  resolveRestaurantDeliveryRadiusMeters,
  SERVICE_ZONE_CITY,
  type ServiceZoneConfig,
} from "@/lib/service-zone";
import type { MenuItemRow, RestaurantRow } from "@/types/database";

export const DELIVERY_BASE_MAX_METERS = 3000; // Up to 3.0 km road distance
export const DELIVERY_BASE_FEE_PAISE = 2200; // ₹22.00 flat base (excl. 5% GST)
export const DELIVERY_EXTRA_PER_KM_PAISE = 800; // +₹8.00/km beyond 3.0 km, pro-rated per meter
export const PLATFORM_FEE_PAISE = 0; // Default ₹0.00 handling fee (configurable via PLATFORM_FEE_PAISE env var)

/**
 * Reads PLATFORM_FEE_PAISE strictly as a non-negative safe integer (zero floats).
 * Defaults to 0 paise when unset or invalid.
 */
export function getPlatformFeePaise(): number {
  const raw = process.env.PLATFORM_FEE_PAISE?.trim();
  if (!raw || !/^\d+$/.test(raw)) {
    return PLATFORM_FEE_PAISE;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : PLATFORM_FEE_PAISE;
}

export const MAX_QUOTE_ITEMS = 30;
export const MAX_ITEM_QTY = 50;
export const TIP_PRESETS_PAISE = [0, 1000, 2000, 3000, 5000] as const;
export const MIN_CUSTOM_TIP_PAISE = 100; // ₹1.00
export const MAX_TIP_PAISE = 50000; // ₹500.00

/**
 * Validates optional delivery partner tip strictly in integer paise.
 * Accepts 0 / undefined / null, or integer 100..50000 paise (₹1–₹500).
 * 0% platform cut and ZERO extra tax applied on tip.
 */
export function validateTipPaise(raw: unknown): number {
  if (raw === undefined || raw === null || raw === 0) {
    return 0;
  }
  if (typeof raw !== "number" || !Number.isFinite(raw) || !Number.isInteger(raw)) {
    throw new PricingError(
      400,
      "INVALID_INPUT",
      "Tip amount must be a whole integer in paise."
    );
  }
  if (raw < 0) {
    throw new PricingError(
      400,
      "INVALID_INPUT",
      "Tip amount cannot be negative."
    );
  }
  if (raw < MIN_CUSTOM_TIP_PAISE || raw > MAX_TIP_PAISE) {
    throw new PricingError(
      400,
      "INVALID_INPUT",
      `Tip must be ₹0 or between ₹${MIN_CUSTOM_TIP_PAISE / 100} and ₹${MAX_TIP_PAISE / 100}.`
    );
  }
  return raw;
}

export type PricingErrorCode =
  | "INVALID_INPUT"
  | "RESTAURANT_NOT_FOUND"
  | "RESTAURANT_CLOSED"
  | "OUT_OF_PILOT_ZONE"
  | "OUT_OF_DELIVERY_RANGE"
  | "ITEM_NOT_FOUND"
  | "CROSS_RESTAURANT_ITEM"
  | "ITEM_UNAVAILABLE";

export class PricingError extends Error {
  readonly status: 400 | 404;
  readonly code: PricingErrorCode;

  constructor(status: 400 | 404, code: PricingErrorCode, message: string) {
    super(message);
    this.name = "PricingError";
    this.status = status;
    this.code = code;
  }
}

export type PilotConfig = ServiceZoneConfig;

export function getPilotConfig(): PilotConfig {
  const rawLat =
    process.env.SERVICE_CENTER_LAT?.trim() ||
    process.env.PILOT_CENTER_LAT?.trim();
  const rawLng =
    process.env.SERVICE_CENTER_LNG?.trim() ||
    process.env.PILOT_CENTER_LNG?.trim();
  const rawRadius =
    process.env.SERVICE_RADIUS_KM?.trim() ||
    process.env.PILOT_RADIUS_KM?.trim();

  const centerLat = rawLat ? Number(rawLat) : DEFAULT_SERVICE_CENTER_LAT;
  const centerLng = rawLng ? Number(rawLng) : DEFAULT_SERVICE_CENTER_LNG;
  const radiusKm = rawRadius ? Number(rawRadius) : DEFAULT_SERVICE_RADIUS_KM;

  const safeLat =
    Number.isFinite(centerLat) && centerLat >= -90 && centerLat <= 90
      ? centerLat
      : DEFAULT_SERVICE_CENTER_LAT;
  const safeLng =
    Number.isFinite(centerLng) && centerLng >= -180 && centerLng <= 180
      ? centerLng
      : DEFAULT_SERVICE_CENTER_LNG;
  const safeRadiusKm =
    Number.isFinite(radiusKm) && radiusKm > 0
      ? radiusKm
      : DEFAULT_SERVICE_RADIUS_KM;

  return {
    centerLat: safeLat,
    centerLng: safeLng,
    radiusKm: safeRadiusKm,
    maxRadiusMeters: Math.round(safeRadiusKm * 1000),
  };
}

/**
 * Ownly-style km-based delivery fee calculation (excl. 5% GST):
 * - Up to 3,000m road distance: ₹22.00 (2200 paise)
 * - Beyond 3,000m: +₹8.00/km (800 paise/km), pro-rated smoothly per meter
 */
export function calculateDeliveryFeePaise(distanceMeters: number): number {
  if (typeof distanceMeters !== "number" || !Number.isFinite(distanceMeters)) {
    throw new RangeError("distanceMeters must be a finite number.");
  }

  const meters = Math.max(0, Math.round(distanceMeters));
  if (meters <= DELIVERY_BASE_MAX_METERS) {
    return DELIVERY_BASE_FEE_PAISE;
  }

  return (
    DELIVERY_BASE_FEE_PAISE +
    Math.round(
      ((meters - DELIVERY_BASE_MAX_METERS) * DELIVERY_EXTRA_PER_KM_PAISE) / 1000
    )
  );
}

/**
 * Computes road distance in meters between two coordinates.
 * Uses Google Maps Distance Matrix API when GOOGLE_MAPS_API_KEY is configured,
 * otherwise falls back cleanly to Math.round(haversine * 1.25).
 */
export async function computeRoadDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): Promise<number> {
  const straightMeters = haversineDistanceMeters(lat1, lng1, lat2, lng2);
  if (straightMeters === 0) {
    return 0;
  }

  const apiKey = process.env.GOOGLE_MAPS_API_KEY?.trim();
  if (apiKey) {
    try {
      const url =
        "https://maps.googleapis.com/maps/api/distancematrix/json" +
        `?origins=${encodeURIComponent(`${lat1},${lng1}`)}` +
        `&destinations=${encodeURIComponent(`${lat2},${lng2}`)}` +
        "&mode=driving" +
        `&key=${encodeURIComponent(apiKey)}`;

      const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (response.ok) {
        const json = (await response.json()) as {
          rows?: Array<{
            elements?: Array<{
              status?: string;
              distance?: { value?: number };
            }>;
          }>;
        };
        const element = json.rows?.[0]?.elements?.[0];
        const value = element?.distance?.value;
        if (
          element?.status === "OK" &&
          typeof value === "number" &&
          Number.isFinite(value) &&
          value >= 0
        ) {
          return Math.round(value);
        }
      }
    } catch {
      // Fall back gracefully to Haversine road approximation
    }
  }

  return Math.round(straightMeters * 1.25);
}

export interface QuoteItemInput {
  menu_item_id: string;
  qty: number;
}

export interface QuoteItemSnapshot {
  menu_item_id: string;
  name: string;
  category: string;
  is_veg: boolean;
  qty: number;
  unit_base_price_paise: number;
  unit_gst_paise: number;
  unit_price_paise: number;
  line_base_paise: number;
  line_gst_paise: number;
  line_total_paise: number;
}

export interface AuthoritativeQuote {
  restaurant_id: string;
  restaurant_name: string;
  restaurant_area: string;
  delivery_lat: number;
  delivery_lng: number;
  distance_meters: number;
  estimated_mins: number;
  food_base_paise: number;
  food_gst_paise: number;
  food_subtotal_paise: number;
  delivery_base_paise: number;
  delivery_gst_paise: number;
  delivery_fee_paise: number;
  platform_fee_paise: number;
  tip_paise: number;
  total_paise: number;
  items: QuoteItemSnapshot[];
}

export interface BuildQuoteInput {
  restaurantId: string;
  items: QuoteItemInput[];
  deliveryLat: number;
  deliveryLng: number;
  tipPaise?: number;
}

/**
 * Computes an authoritative server-side pricing quote strictly from database
 * `menu_items.dine_in_price_paise` values. Never trusts client-supplied prices.
 *
 * Geofencing uses straight-line Haversine distance against PILOT_RADIUS_KM so the
 * 1.25x road multiplier does not reject customers living at 2.1–2.4 km.
 * Road distance is used for delivery fee calculation and ETA.
 */
export async function buildAuthoritativeQuote(
  input: BuildQuoteInput
): Promise<AuthoritativeQuote> {
  if (input.items.length < 1 || input.items.length > MAX_QUOTE_ITEMS) {
    throw new PricingError(
      400,
      "INVALID_INPUT",
      `Cart must contain between 1 and ${MAX_QUOTE_ITEMS} items.`
    );
  }

  // Merge duplicate menu_item_id entries safely
  const qtyByItemId = new Map<string, number>();
  for (const line of input.items) {
    assertPositiveInt(line.qty, "qty");
    const nextQty = (qtyByItemId.get(line.menu_item_id) ?? 0) + line.qty;
    if (nextQty > MAX_ITEM_QTY) {
      throw new PricingError(
        400,
        "INVALID_INPUT",
        `Maximum quantity per item is ${MAX_ITEM_QTY}.`
      );
    }
    qtyByItemId.set(line.menu_item_id, nextQty);
  }

  const pilot = getPilotConfig();
  const admin = createAdminClient();

  const [{ data: restaurantData, error: restError }, globalHours] =
    await Promise.all([
      admin
        .from("restaurants")
        .select(
          "id, name, area, lat, lng, is_open, opening_hours_ist, avg_prep_mins, delivery_radius_km"
        )
        .eq("id", input.restaurantId)
        .maybeSingle(),
      getOrderingHoursStatus(admin),
    ]);

  if (restError) {
    throw new Error(`Failed to fetch restaurant for quote: ${restError.message}`);
  }

  const restaurant = restaurantData as Pick<
    RestaurantRow,
    | "id"
    | "name"
    | "area"
    | "lat"
    | "lng"
    | "is_open"
    | "opening_hours_ist"
    | "avg_prep_mins"
    | "delivery_radius_km"
  > | null;

  if (!restaurant) {
    throw new PricingError(
      404,
      "RESTAURANT_NOT_FOUND",
      "Restaurant not found."
    );
  }

  const hoursEval = evaluateRestaurantHoursIst(restaurant, globalHours);
  if (!hoursEval.isOpen) {
    if (!restaurant.is_open) {
      throw new PricingError(
        400,
        "RESTAURANT_CLOSED",
        `${restaurant.name} is currently closed.`
      );
    }
    if (!globalHours.ordering_open) {
      throw new PricingError(
        400,
        "RESTAURANT_CLOSED",
        globalHours.reason ??
          "Ordering is currently paused outside live support hours."
      );
    }
    throw new PricingError(
      400,
      "RESTAURANT_CLOSED",
      hoursEval.nextOpenLabel
        ? `${restaurant.name} is currently closed. ${hoursEval.nextOpenLabel} IST.`
        : `${restaurant.name} is currently closed outside its scheduled IST hours.`
    );
  }

  // Straight-line Haversine geofence check against city service zone
  const distanceFromPilotCenter = haversineDistanceMeters(
    pilot.centerLat,
    pilot.centerLng,
    input.deliveryLat,
    input.deliveryLng
  );
  if (distanceFromPilotCenter > pilot.maxRadiusMeters) {
    throw new PricingError(
      400,
      "OUT_OF_PILOT_ZONE",
      `Delivery location is outside the ${pilot.radiusKm} km ${SERVICE_ZONE_CITY} service zone.`
    );
  }

  const restaurantMaxMeters = resolveRestaurantDeliveryRadiusMeters(
    restaurant.delivery_radius_km,
    pilot.maxRadiusMeters
  );
  const restaurantRadiusKm = Number((restaurantMaxMeters / 1000).toFixed(2));
  const straightDistanceFromRestaurant = haversineDistanceMeters(
    restaurant.lat,
    restaurant.lng,
    input.deliveryLat,
    input.deliveryLng
  );
  if (straightDistanceFromRestaurant > restaurantMaxMeters) {
    throw new PricingError(
      400,
      "OUT_OF_DELIVERY_RANGE",
      `Delivery address is beyond ${restaurantRadiusKm} km from ${restaurant.name}.`
    );
  }

  const itemIds = [...qtyByItemId.keys()];
  const { data: menuData, error: menuError } = await admin
    .from("menu_items")
    .select(
      "id, restaurant_id, name, category, is_veg, dine_in_price_paise, is_available"
    )
    .in("id", itemIds);

  if (menuError) {
    throw new Error(`Failed to fetch menu items for quote: ${menuError.message}`);
  }

  const itemMap = new Map<
    string,
    Pick<
      MenuItemRow,
      | "id"
      | "restaurant_id"
      | "name"
      | "category"
      | "is_veg"
      | "dine_in_price_paise"
      | "is_available"
    >
  >();

  for (const row of (menuData ?? []) as Pick<
    MenuItemRow,
    | "id"
    | "restaurant_id"
    | "name"
    | "category"
    | "is_veg"
    | "dine_in_price_paise"
    | "is_available"
  >[]) {
    itemMap.set(row.id, row);
  }

  const snapshots: QuoteItemSnapshot[] = [];
  let foodBasePaise = 0;
  let foodGstPaise = 0;

  for (const [menuItemId, qty] of qtyByItemId.entries()) {
    const dbItem = itemMap.get(menuItemId);
    if (!dbItem) {
      throw new PricingError(
        400,
        "ITEM_NOT_FOUND",
        `Menu item ${menuItemId} does not exist.`
      );
    }

    if (dbItem.restaurant_id !== restaurant.id) {
      throw new PricingError(
        400,
        "CROSS_RESTAURANT_ITEM",
        `Item "${dbItem.name}" does not belong to ${restaurant.name}.`
      );
    }

    if (!dbItem.is_available) {
      throw new PricingError(
        400,
        "ITEM_UNAVAILABLE",
        `Item "${dbItem.name}" is currently out of stock.`
      );
    }

    assertPositiveInt(dbItem.dine_in_price_paise, "dine_in_price_paise");

    const unitBasePricePaise = dbItem.dine_in_price_paise;
    const unitGstPaise = computeGst5Paise(unitBasePricePaise);
    const unitPricePaise = unitBasePricePaise + unitGstPaise;
    const lineBasePaise = unitBasePricePaise * qty;
    const lineGstPaise = computeGst5Paise(lineBasePaise);
    const lineTotalPaise = lineBasePaise + lineGstPaise;
    assertPositiveInt(lineTotalPaise, "line_total_paise");
    foodBasePaise += lineBasePaise;
    foodGstPaise += lineGstPaise;

    snapshots.push({
      menu_item_id: dbItem.id,
      name: dbItem.name,
      category: dbItem.category,
      is_veg: dbItem.is_veg,
      qty,
      unit_base_price_paise: unitBasePricePaise,
      unit_gst_paise: unitGstPaise,
      unit_price_paise: unitPricePaise,
      line_base_paise: lineBasePaise,
      line_gst_paise: lineGstPaise,
      line_total_paise: lineTotalPaise,
    });
  }

  const foodSubtotalPaise = foodBasePaise + foodGstPaise;
  const roadDistanceMeters = await computeRoadDistanceMeters(
    restaurant.lat,
    restaurant.lng,
    input.deliveryLat,
    input.deliveryLng
  );
  const deliveryBasePaise = calculateDeliveryFeePaise(roadDistanceMeters);
  const deliveryGstPaise = computeGst5Paise(deliveryBasePaise);
  const deliveryFeePaise = deliveryBasePaise + deliveryGstPaise;
  const platformFeePaise = getPlatformFeePaise();
  const tipPaise = validateTipPaise(input.tipPaise);
  // Tip has 0% platform cut and ZERO extra tax — added directly to total_paise
  const totalPaise =
    foodSubtotalPaise + deliveryFeePaise + platformFeePaise + tipPaise;
  assertPositiveInt(totalPaise, "total_paise");

  const estimatedMins =
    restaurant.avg_prep_mins + Math.max(5, Math.ceil(roadDistanceMeters / 350));

  return {
    restaurant_id: restaurant.id,
    restaurant_name: restaurant.name,
    restaurant_area: restaurant.area,
    delivery_lat: input.deliveryLat,
    delivery_lng: input.deliveryLng,
    distance_meters: roadDistanceMeters,
    estimated_mins: estimatedMins,
    food_base_paise: foodBasePaise,
    food_gst_paise: foodGstPaise,
    food_subtotal_paise: foodSubtotalPaise,
    delivery_base_paise: deliveryBasePaise,
    delivery_gst_paise: deliveryGstPaise,
    delivery_fee_paise: deliveryFeePaise,
    platform_fee_paise: platformFeePaise,
    tip_paise: tipPaise,
    total_paise: totalPaise,
    items: snapshots,
  };
}
