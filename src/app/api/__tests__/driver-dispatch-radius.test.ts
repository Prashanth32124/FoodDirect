import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";
import { haversineDistanceMeters } from "@/lib/geo";
import {
  computeDriverJobMetrics,
  evaluateDriverAcceptRadius,
} from "@/lib/orders/driver-dispatch";

const DRIVER_ID = DEV_SEED_USERS.driver.id;
const DRIVER_LAT = 16.4971;
const DRIVER_LNG = 80.656;

// Helpers: 1 deg latitude ≈ 111.32 km
const latOffsetKm = (km: number) => DRIVER_LAT + km / 111.32;

const REST_NEAR = "11111111-1111-4111-8111-111111111101"; // ~1.2 km
const REST_NEAR_2 = "11111111-1111-4111-8111-111111111102"; // ~0.6 km
const REST_PREVIEW = "11111111-1111-4111-8111-111111111103"; // ~3.5 km
const REST_PREVIEW_2 = "11111111-1111-4111-8111-111111111104"; // ~4.2 km
const REST_FAR = "11111111-1111-4111-8111-111111111105"; // ~6.2 km
const REST_EDGE_260 = "11111111-1111-4111-8111-111111111106"; // ~2.60 km
const REST_EDGE_270 = "11111111-1111-4111-8111-111111111107"; // ~2.70 km

const ORDER_NEAR = "22222222-2222-4222-8222-222222222201";
const ORDER_NEAR_2 = "22222222-2222-4222-8222-222222222202";
const ORDER_PREVIEW = "22222222-2222-4222-8222-222222222203";
const ORDER_PREVIEW_2 = "22222222-2222-4222-8222-222222222204";
const ORDER_FAR = "22222222-2222-4222-8222-222222222205";
const ORDER_EDGE_260 = "22222222-2222-4222-8222-222222222206";
const ORDER_EDGE_270 = "22222222-2222-4222-8222-222222222207";

const state = {
  driver_profiles: new Map<string, Record<string, unknown>>(),
  restaurants: new Map<string, Record<string, unknown>>(),
  orders: new Map<string, Record<string, unknown>>(),
  order_items: [] as Array<Record<string, unknown>>,
};

function resetState() {
  state.driver_profiles.clear();
  state.restaurants.clear();
  state.orders.clear();
  state.order_items = [];

  state.driver_profiles.set(DRIVER_ID, {
    user_id: DRIVER_ID,
    vehicle_number: "AP16FD1001",
    is_online: true,
    current_lat: null,
    current_lng: null,
    last_ping_at: null,
  });

  state.restaurants.set(REST_NEAR, {
    id: REST_NEAR,
    name: "Near Kitchen",
    area: "Benz Circle",
    address: "Benz Circle",
    lat: latOffsetKm(1.2),
    lng: DRIVER_LNG,
  });
  state.restaurants.set(REST_NEAR_2, {
    id: REST_NEAR_2,
    name: "Closer Tiffins",
    area: "Patamata",
    address: "Patamata",
    lat: latOffsetKm(0.6),
    lng: DRIVER_LNG,
  });
  state.restaurants.set(REST_PREVIEW, {
    id: REST_PREVIEW,
    name: "Midtown Biryani",
    area: "MG Road",
    address: "MG Road",
    lat: latOffsetKm(3.5),
    lng: DRIVER_LNG,
  });
  state.restaurants.set(REST_PREVIEW_2, {
    id: REST_PREVIEW_2,
    name: "Outer Mess",
    area: "Governorpet",
    address: "Governorpet",
    lat: latOffsetKm(4.2),
    lng: DRIVER_LNG,
  });
  state.restaurants.set(REST_FAR, {
    id: REST_FAR,
    name: "Far Highway Dhaba",
    area: "Gannavaram",
    address: "Gannavaram",
    lat: latOffsetKm(6.2),
    lng: DRIVER_LNG,
  });
  state.restaurants.set(REST_EDGE_260, {
    id: REST_EDGE_260,
    name: "Edge Cafe 260",
    area: "Border",
    address: "Border",
    lat: latOffsetKm(2.6),
    lng: DRIVER_LNG,
  });
  state.restaurants.set(REST_EDGE_270, {
    id: REST_EDGE_270,
    name: "Edge Cafe 270",
    area: "Border",
    address: "Border",
    lat: latOffsetKm(2.7),
    lng: DRIVER_LNG,
  });

  const makeOrder = (
    id: string,
    code: string,
    restId: string,
    dropOffsetKm: number,
    deliveryBasePaise: number,
    deliveryFeePaise: number,
    createdAt: string
  ) => ({
    id,
    order_code: code,
    customer_id: DEV_SEED_USERS.customer.id,
    restaurant_id: restId,
    driver_id: null,
    status: "CONFIRMED",
    delivery_address: "Test Drop Address",
    delivery_lat: Number(state.restaurants.get(restId)!.lat) + dropOffsetKm / 111.32,
    delivery_lng: DRIVER_LNG,
    distance_meters: Math.round(dropOffsetKm * 1000),
    delivery_base_paise: deliveryBasePaise,
    delivery_fee_paise: deliveryFeePaise,
    food_base_paise: 20000,
    food_subtotal_paise: 21000,
    qr_scanned_at: null,
    merchant_ready_at: null,
    created_at: createdAt,
  });

  state.orders.set(
    ORDER_NEAR,
    makeOrder(ORDER_NEAR, "FD-NEAR01", REST_NEAR, 2.0, 2900, 3045, "2026-12-27T10:00:00Z")
  );
  state.orders.set(
    ORDER_NEAR_2,
    makeOrder(ORDER_NEAR_2, "FD-NEAR02", REST_NEAR_2, 1.0, 2500, 2625, "2026-12-27T10:01:00Z")
  );
  state.orders.set(
    ORDER_PREVIEW,
    makeOrder(ORDER_PREVIEW, "FD-PREV01", REST_PREVIEW, 1.5, 2500, 2625, "2026-12-27T09:59:00Z")
  );
  state.orders.set(
    ORDER_PREVIEW_2,
    makeOrder(ORDER_PREVIEW_2, "FD-PREV02", REST_PREVIEW_2, 1.5, 2500, 2625, "2026-12-27T09:58:00Z")
  );
  state.orders.set(
    ORDER_FAR,
    makeOrder(ORDER_FAR, "FD-FAR001", REST_FAR, 1.0, 2500, 2625, "2026-12-27T09:57:00Z")
  );
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      let mode: "select" | "update" = "select";
      let payload: Record<string, unknown> | null = null;

      const getRows = (): Record<string, unknown>[] => {
        if (table === "driver_profiles") return [...state.driver_profiles.values()];
        if (table === "restaurants") return [...state.restaurants.values()];
        if (table === "orders") return [...state.orders.values()];
        if (table === "order_items") return state.order_items;
        return [];
      };

      const execute = () => {
        const matched = getRows().filter((r) => filters.every((f) => f(r)));
        if (mode === "update" && payload) {
          for (const r of matched) {
            Object.assign(r, payload);
          }
        }
        return { rows: matched, error: null };
      };

      const builder = {
        select() {
          return builder;
        },
        update(data: Record<string, unknown>) {
          mode = "update";
          payload = data;
          return builder;
        },
        eq(col: string, val: unknown) {
          filters.push((r) => r[col] === val);
          return builder;
        },
        is(col: string, val: unknown) {
          filters.push((r) => (val === null ? r[col] === null || r[col] === undefined : r[col] === val));
          return builder;
        },
        in(col: string, vals: unknown[]) {
          filters.push((r) => vals.includes(r[col]));
          return builder;
        },
        order() {
          return builder;
        },
        limit() {
          return builder;
        },
        async maybeSingle() {
          const { rows, error } = execute();
          return { data: rows[0] ?? null, error };
        },
        then(resolve: (value: { data: Record<string, unknown>[]; error: null }) => unknown) {
          const { rows, error } = execute();
          return Promise.resolve(resolve({ data: rows, error: error as null }));
        },
      };

      return builder;
    },
  }),
}));

import { GET as getDriverJobs } from "@/app/api/driver/jobs/route";
import { POST as acceptJob } from "@/app/api/driver/jobs/[id]/accept/route";

describe("driver dispatch radius (2.5km accept / 5.0km preview)", () => {
  beforeEach(() => {
    vi.stubEnv("DEV_AUTH_SECRET", "test-dev-auth-secret-dispatch");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("BYPASS_GPS_FOR_LOCAL_DEV", "false");
    vi.stubEnv("DRIVER_ACCEPT_RADIUS_KM", "2.5");
    vi.stubEnv("DRIVER_PREVIEW_RADIUS_KM", "5.0");
    vi.stubEnv("ROAD_DISTANCE_FACTOR", "1.3");
    resetState();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("computes road distances (1.3x) and straight-line radius gates accurately", () => {
    const restNear = state.restaurants.get(REST_NEAR)!;
    const straightPickup =
      haversineDistanceMeters(
        DRIVER_LAT,
        DRIVER_LNG,
        Number(restNear.lat),
        Number(restNear.lng)
      ) / 1000;
    const metrics = computeDriverJobMetrics({
      driverLat: DRIVER_LAT,
      driverLng: DRIVER_LNG,
      restaurantLat: Number(restNear.lat),
      restaurantLng: Number(restNear.lng),
      customerLat: Number(restNear.lat) + 2.0 / 111.32,
      customerLng: DRIVER_LNG,
    });
    expect(metrics.can_accept).toBe(true);
    expect(metrics.within_preview_radius).toBe(true);
    expect(metrics.distance_to_zone_km).toBe(0);
    expect(metrics.pickup_distance_km).toBeCloseTo(
      Math.round(straightPickup * 1.3 * 10) / 10,
      1
    );
    expect(metrics.drop_distance_km).toBe(2.6);
    expect(metrics.total_distance_km).toBeCloseTo(
      (metrics.pickup_distance_km ?? 0) + metrics.drop_distance_km,
      1
    );
  });

  it("sorts actionable jobs first (nearest first), locked preview jobs second, and excludes >5km", async () => {
    const token = await signDevSessionToken(DEV_SEED_USERS.driver);
    const res = await getDriverJobs(
      new Request(
        `http://localhost:3000/api/driver/jobs?lat=${DRIVER_LAT}&lng=${DRIVER_LNG}`,
        { headers: { Authorization: `Bearer ${token}` } }
      )
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      available_jobs: Array<{
        id: string;
        can_accept: boolean;
        distance_to_zone_km: number | null;
        driver_payout: number;
        driver_payout_paise: number;
        delivery_fee_paise: number;
        pickup_distance_km: number | null;
        drop_distance_km: number;
        total_distance_km: number | null;
      }>;
    };

    expect(body.available_jobs.map((j) => j.id)).toEqual([
      ORDER_NEAR_2, // ~0.6 km (can_accept: true)
      ORDER_NEAR, // ~1.2 km (can_accept: true)
      ORDER_PREVIEW, // ~3.5 km (can_accept: false)
      ORDER_PREVIEW_2, // ~4.2 km (can_accept: false)
    ]);

    // Far order (>5km) must be excluded
    expect(body.available_jobs.find((j) => j.id === ORDER_FAR)).toBeUndefined();

    // Verify lock flags & distance_to_zone_km
    expect(body.available_jobs[0].can_accept).toBe(true);
    expect(body.available_jobs[0].distance_to_zone_km).toBe(0);
    expect(body.available_jobs[2].can_accept).toBe(false);
    expect(body.available_jobs[2].distance_to_zone_km).toBe(1.0);

    // Driver payout must strictly equal locked delivery fee base and never exceed delivery_fee_paise
    for (const job of body.available_jobs) {
      expect(job.driver_payout).toBe(job.driver_payout_paise);
      expect(job.driver_payout_paise).toBeLessThanOrEqual(job.delivery_fee_paise);
    }
    expect(body.available_jobs[1].driver_payout_paise).toBe(2900);
    expect(body.available_jobs[2].driver_payout_paise).toBe(2500);
  });

  it("falls back to saved driver_profiles current_lat/current_lng when query params are omitted", async () => {
    const profile = state.driver_profiles.get(DRIVER_ID)!;
    profile.current_lat = DRIVER_LAT;
    profile.current_lng = DRIVER_LNG;

    const token = await signDevSessionToken(DEV_SEED_USERS.driver);
    const res = await getDriverJobs(
      new Request("http://localhost:3000/api/driver/jobs", {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      available_jobs: Array<{ id: string }>;
    };
    expect(body.available_jobs.map((j) => j.id)).not.toContain(ORDER_FAR);
    expect(body.available_jobs[0].id).toBe(ORDER_NEAR_2);
  });

  it("allows accepting inside 2.5km and rejects missing GPS or out-of-range accepts with 400/403", async () => {
    const token = await signDevSessionToken(DEV_SEED_USERS.driver);
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    };

    // Missing GPS -> 400 GPS_REQUIRED
    const missingGps = await acceptJob(
      new Request(`http://localhost:3000/api/driver/jobs/${ORDER_NEAR}/accept`, {
        method: "POST",
        headers,
      }),
      { params: Promise.resolve({ id: ORDER_NEAR }) }
    );
    expect(missingGps.status).toBe(400);
    expect(((await missingGps.json()) as { code: string }).code).toBe(
      "GPS_REQUIRED"
    );

    // Between 2.5km and 5.0km -> 403 OUTSIDE_ACCEPT_RADIUS
    const previewAttempt = await acceptJob(
      new Request(`http://localhost:3000/api/driver/jobs/${ORDER_PREVIEW}/accept`, {
        method: "POST",
        headers,
        body: JSON.stringify({ lat: DRIVER_LAT, lng: DRIVER_LNG }),
      }),
      { params: Promise.resolve({ id: ORDER_PREVIEW }) }
    );
    expect(previewAttempt.status).toBe(403);
    const previewErr = (await previewAttempt.json()) as {
      code: string;
      error: string;
    };
    expect(previewErr.code).toBe("OUTSIDE_ACCEPT_RADIUS");
    expect(previewErr.error).toContain("Move within 2.5 km of Midtown Biryani");
    expect(previewErr.error).toContain("3.5 km away");

    // Beyond 5.0km -> 403 OUTSIDE_ACCEPT_RADIUS
    const farAttempt = await acceptJob(
      new Request(`http://localhost:3000/api/driver/jobs/${ORDER_FAR}/accept`, {
        method: "POST",
        headers,
        body: JSON.stringify({ lat: DRIVER_LAT, lng: DRIVER_LNG }),
      }),
      { params: Promise.resolve({ id: ORDER_FAR }) }
    );
    expect(farAttempt.status).toBe(403);
    expect(((await farAttempt.json()) as { code: string }).code).toBe(
      "OUTSIDE_ACCEPT_RADIUS"
    );

    // Inside 2.5km -> 200 OK
    const nearOk = await acceptJob(
      new Request(`http://localhost:3000/api/driver/jobs/${ORDER_NEAR}/accept`, {
        method: "POST",
        headers,
        body: JSON.stringify({ lat: DRIVER_LAT, lng: DRIVER_LNG }),
      }),
      { params: Promise.resolve({ id: ORDER_NEAR }) }
    );
    expect(nearOk.status).toBe(200);
    expect(state.orders.get(ORDER_NEAR)?.driver_id).toBe(DRIVER_ID);
  });

  it("caps accept accuracy buffer at 150m", () => {
    const rest260 = state.restaurants.get(REST_EDGE_260)!;
    const rest270 = state.restaurants.get(REST_EDGE_270)!;

    // 2.60km allowed with 150m accuracy (effective limit 2.65km)
    const edgeOk = evaluateDriverAcceptRadius({
      driverLat: DRIVER_LAT,
      driverLng: DRIVER_LNG,
      restaurantLat: Number(rest260.lat),
      restaurantLng: Number(rest260.lng),
      restaurantName: "Edge Cafe 260",
      accuracyMeters: 150,
    });
    expect(edgeOk.allowed).toBe(true);
    expect(edgeOk.effectiveLimitKm).toBe(2.65);

    // 2.70km rejected even with 500m accuracy (capped at 150m -> 2.65km limit)
    const edgeBlocked = evaluateDriverAcceptRadius({
      driverLat: DRIVER_LAT,
      driverLng: DRIVER_LNG,
      restaurantLat: Number(rest270.lat),
      restaurantLng: Number(rest270.lng),
      restaurantName: "Edge Cafe 270",
      accuracyMeters: 500,
    });
    expect(edgeBlocked.allowed).toBe(false);
    expect(edgeBlocked.effectiveLimitKm).toBe(2.65);
    expect(ORDER_EDGE_260).toBeTruthy();
    expect(ORDER_EDGE_270).toBeTruthy();
  });
});
