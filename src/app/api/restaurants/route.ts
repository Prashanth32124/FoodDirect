import { NextResponse } from "next/server";
import { haversineDistanceMeters } from "@/lib/geo";
import { computeGstInclusivePaise } from "@/lib/gst";
import { getOrderingHoursStatus } from "@/lib/orders/ordering-hours";
import { getPilotConfig } from "@/lib/pricing";
import { sortRestaurantsOpenFirst } from "@/lib/restaurant-discovery";
import {
  evaluateRestaurantHoursIst,
  type RestaurantOpeningHoursIst,
} from "@/lib/restaurant-hours";
import { resolveRestaurantDeliveryRadiusMeters } from "@/lib/service-zone";
import { createAdminClient } from "@/lib/supabase/admin";

interface PublicRestaurantDbRow {
  id: string;
  name: string;
  area: string;
  address: string;
  lat: number;
  lng: number;
  is_open: boolean;
  opening_hours_ist?: RestaurantOpeningHoursIst | null;
  avg_prep_mins: number;
  delivery_radius_km?: number | string | null;
  created_at: string;
}

export async function GET(request: Request) {
  const pilot = getPilotConfig();
  const url = new URL(request.url);
  const rawLat = url.searchParams.get("lat");
  const rawLng = url.searchParams.get("lng");

  if ((rawLat !== null && rawLng === null) || (rawLat === null && rawLng !== null)) {
    return NextResponse.json(
      { error: "Provide both lat and lng query parameters.", code: "INVALID_COORDS" },
      { status: 400 }
    );
  }

  let userLat = pilot.centerLat;
  let userLng = pilot.centerLng;

  if (rawLat !== null && rawLng !== null) {
    userLat = Number(rawLat);
    userLng = Number(rawLng);
    if (
      !Number.isFinite(userLat) ||
      userLat < -90 ||
      userLat > 90 ||
      !Number.isFinite(userLng) ||
      userLng < -180 ||
      userLng > 180
    ) {
      return NextResponse.json(
        { error: "Invalid lat/lng coordinates.", code: "INVALID_COORDS" },
        { status: 400 }
      );
    }
  }

  const admin = createAdminClient();

  // CRITICAL: Project ONLY safe public columns.
  // NEVER return qr_secret_token or pg_beneficiary_id.
  const [
    { data: rows, error: restError },
    { data: menuRows },
    globalHours,
  ] = await Promise.all([
    admin
      .from("restaurants")
      .select(
        "id, name, area, address, lat, lng, is_open, opening_hours_ist, avg_prep_mins, delivery_radius_km, created_at"
      ),
    admin
      .from("menu_items")
      .select("restaurant_id, name, category, is_veg, is_available, dine_in_price_paise"),
    getOrderingHoursStatus(admin),
  ]);

  if (restError) {
    return NextResponse.json(
      { error: restError.message, code: "DB_ERROR" },
      { status: 500 }
    );
  }

  interface MenuMetaRow {
    restaurant_id: string;
    name: string;
    category: string;
    is_veg: boolean;
    is_available: boolean;
    dine_in_price_paise: number;
  }

  const menuAgg = new Map<
    string,
    {
      totalCount: number;
      availCount: number;
      minPricePaise: number | null;
      allVeg: boolean;
      categories: Set<string>;
      dishNames: string[];
    }
  >();

  for (const row of (menuRows ?? []) as MenuMetaRow[]) {
    const current = menuAgg.get(row.restaurant_id) ?? {
      totalCount: 0,
      availCount: 0,
      minPricePaise: null,
      allVeg: true,
      categories: new Set<string>(),
      dishNames: [],
    };
    current.totalCount += 1;
    // Compute pure-veg across ALL menu items so out-of-stock non-veg dishes
    // never misclassify a mixed restaurant as Pure Veg.
    if (!row.is_veg) current.allVeg = false;

    if (row.is_available) {
      const inclusivePaise = computeGstInclusivePaise(row.dine_in_price_paise);
      current.availCount += 1;
      current.minPricePaise =
        current.minPricePaise === null
          ? inclusivePaise
          : Math.min(current.minPricePaise, inclusivePaise);
      if (row.category) current.categories.add(row.category);
      if (row.name) current.dishNames.push(row.name);
    }
    menuAgg.set(row.restaurant_id, current);
  }

  const userInsideServiceZone =
    haversineDistanceMeters(
      userLat,
      userLng,
      pilot.centerLat,
      pilot.centerLng
    ) <= pilot.maxRadiusMeters;

  const restaurants = userInsideServiceZone
    ? ((rows ?? []) as PublicRestaurantDbRow[])
        .map((r) => {
          const distanceMeters = Math.round(
            haversineDistanceMeters(userLat, userLng, r.lat, r.lng)
          );
          const deliveryRadiusMeters = resolveRestaurantDeliveryRadiusMeters(
            r.delivery_radius_km,
            pilot.maxRadiusMeters
          );
          const agg = menuAgg.get(r.id);
          const hours = evaluateRestaurantHoursIst(r, globalHours);
          return {
            id: r.id,
            name: r.name,
            area: r.area,
            address: r.address,
            lat: r.lat,
            lng: r.lng,
            is_open: hours.isOpen,
            opening_hours_ist: r.opening_hours_ist ?? null,
            today_hours_label: hours.todayHoursLabel,
            next_open_label: hours.nextOpenLabel,
            avg_prep_mins: r.avg_prep_mins,
            delivery_radius_km: Number((deliveryRadiusMeters / 1000).toFixed(2)),
            distance_meters: distanceMeters,
            _delivery_radius_meters: deliveryRadiusMeters,
            verified_dine_in: true as const,
            menu_item_count: agg?.availCount ?? 0,
            min_price_paise: agg?.minPricePaise ?? null,
            is_pure_veg: agg ? agg.totalCount > 0 && agg.allVeg : false,
            categories: agg ? [...agg.categories].sort() : [],
            dish_names: agg ? agg.dishNames : [],
          };
        })
        .filter((r) => r.distance_meters <= r._delivery_radius_meters)
        .map(({ _delivery_radius_meters: _ignored, ...rest }) => {
          void _ignored;
          return rest;
        })
    : [];

  const sortedRestaurants = sortRestaurantsOpenFirst(restaurants, "nearest");

  return NextResponse.json({
    restaurants: sortedRestaurants,
    pilot_center: {
      lat: pilot.centerLat,
      lng: pilot.centerLng,
      radius_km: pilot.radiusKm,
    },
  });
}
