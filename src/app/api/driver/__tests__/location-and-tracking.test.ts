import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetRateLimitStore } from "@/lib/rate-limit";

const { mockRequireRole, mockFrom, mockChannel, mockRemoveChannel } = vi.hoisted(
  () => ({
    mockRequireRole: vi.fn(),
    mockFrom: vi.fn(),
    mockChannel: vi.fn(),
    mockRemoveChannel: vi.fn().mockResolvedValue("ok"),
  })
);

vi.mock("@/lib/auth", () => ({
  requireRole: mockRequireRole,
  authErrorResponse: (err: unknown) => {
    const status =
      typeof err === "object" && err !== null && "status" in err
        ? Number((err as { status: number }).status)
        : 500;
    const message =
      err instanceof Error ? err.message : "Authentication failed";
    return new Response(JSON.stringify({ error: message }), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  },
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: mockFrom,
    channel: mockChannel,
    removeChannel: mockRemoveChannel,
  }),
}));

import { POST as postDriverLocation } from "../location/route";
import { GET as getOrderDetail } from "../../orders/[id]/route";
import { GET as getOrderLocation } from "../../orders/[id]/location/route";
import { resetDirectionsCache } from "@/lib/routing-cache";
import { GET as getDirections } from "../../routing/directions/route";

const ORDER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CUSTOMER_ID = "22222222-2222-4222-8222-222222222222";
const DRIVER_ID = "33333333-3333-4333-8333-333333333333";
const REST_ID = "a1111111-1111-4111-8111-111111111101";

function makeBaseOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: ORDER_ID,
    order_code: "FD-MAP123",
    customer_id: CUSTOMER_ID,
    restaurant_id: REST_ID,
    driver_id: DRIVER_ID,
    status: "OUT_FOR_DELIVERY",
    delivery_address: "MG Road, Benz Circle, Vijayawada",
    delivery_lat: 16.5018,
    delivery_lng: 80.6485,
    distance_meters: 1200,
    food_base_paise: 10000,
    food_gst_paise: 500,
    food_subtotal_paise: 10500,
    delivery_base_paise: 2500,
    delivery_gst_paise: 125,
    delivery_fee_paise: 2625,
    platform_fee_paise: 0,
    wallet_used_paise: 13125,
    upi_paid_paise: 0,
    total_paise: 13125,
    delivery_otp: "4821",
    qr_scanned_at: new Date().toISOString(),
    merchant_deadline_at: null,
    cancel_stage: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

function mockDriverLocationDb(options: {
  isOnline: boolean;
  activeOrder: { id: string; status: string } | null;
  upsertMock?: ReturnType<typeof vi.fn>;
}) {
  const upsertMock =
    options.upsertMock ??
    vi.fn().mockReturnValue({
      select: () => ({
        single: () =>
          Promise.resolve({
            data: {
              user_id: DRIVER_ID,
              current_lat: 16.499,
              current_lng: 80.654,
              current_heading: 120,
              location_updated_at: "2026-12-26T06:00:00.000Z",
            },
            error: null,
          }),
      }),
    });

  mockFrom.mockImplementation((table: string) => {
    if (table === "driver_profiles") {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: () =>
              Promise.resolve({
                data: { is_online: options.isOnline },
                error: null,
              }),
          }),
        }),
        upsert: upsertMock,
      };
    }
    if (table === "orders") {
      return {
        select: () => ({
          eq: () => ({
            in: () => ({
              order: () => ({
                limit: () => ({
                  maybeSingle: () =>
                    Promise.resolve({
                      data: options.activeOrder,
                      error: null,
                    }),
                }),
              }),
            }),
          }),
        }),
      };
    }
    return {};
  });

  return upsertMock;
}

describe("POST /api/driver/location", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimitStore();
  });

  it("rejects non-driver role with 403", async () => {
    mockRequireRole.mockRejectedValueOnce(
      Object.assign(new Error("Forbidden"), { status: 403 })
    );

    const res = await postDriverLocation(
      new Request("http://localhost/api/driver/location", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lat: 16.4971, lng: 80.656 }),
      })
    );
    expect(res.status).toBe(403);
  });

  it("rejects out-of-range coordinates or heading with 400", async () => {
    mockRequireRole.mockResolvedValue({ id: DRIVER_ID, role: "driver" });

    for (const body of [
      { lat: 95, lng: 80.656 },
      { lat: 16.4971, lng: -190 },
      { lat: 16.4971, lng: 80.656, heading: 400 },
    ]) {
      const res = await postDriverLocation(
        new Request("http://localhost/api/driver/location", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
      );
      expect(res.status).toBe(400);
    }
  });

  it("rejects offline driver with no active order (409 DRIVER_OFFLINE)", async () => {
    mockRequireRole.mockResolvedValue({ id: DRIVER_ID, role: "driver" });
    const upsertMock = mockDriverLocationDb({
      isOnline: false,
      activeOrder: null,
    });

    const res = await postDriverLocation(
      new Request("http://localhost/api/driver/location", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lat: 16.499, lng: 80.654 }),
      })
    );
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.code).toBe("DRIVER_OFFLINE");
    expect(upsertMock).not.toHaveBeenCalled();
    expect(mockChannel).not.toHaveBeenCalled();
  });

  it("upserts online idle driver without emitting broadcast", async () => {
    mockRequireRole.mockResolvedValue({ id: DRIVER_ID, role: "driver" });
    const upsertMock = mockDriverLocationDb({
      isOnline: true,
      activeOrder: null,
    });

    const res = await postDriverLocation(
      new Request("http://localhost/api/driver/location", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lat: 16.499, lng: 80.654, heading: 120 }),
      })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.broadcast_order_id).toBeNull();
    expect(upsertMock).toHaveBeenCalledTimes(1);
    expect(mockChannel).not.toHaveBeenCalled();
  });

  it("upserts and sends private HTTP Broadcast when driver has an active order", async () => {
    mockRequireRole.mockResolvedValue({ id: DRIVER_ID, role: "driver" });
    const upsertMock = mockDriverLocationDb({
      isOnline: true,
      activeOrder: { id: ORDER_ID, status: "OUT_FOR_DELIVERY" },
    });
    const httpSendMock = vi.fn().mockResolvedValue({ success: true });
    mockChannel.mockReturnValue({ httpSend: httpSendMock });

    const res = await postDriverLocation(
      new Request("http://localhost/api/driver/location", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lat: 16.499, lng: 80.654, heading: 120 }),
      })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.location).toEqual({
      lat: 16.499,
      lng: 80.654,
      heading: 120,
      updated_at: "2026-12-26T06:00:00.000Z",
    });
    expect(json.broadcast_order_id).toBe(ORDER_ID);
    expect(upsertMock).toHaveBeenCalledTimes(1);
    expect(mockChannel).toHaveBeenCalledWith(`order-gps:${ORDER_ID}`, {
      config: { private: true },
    });
    expect(httpSendMock).toHaveBeenCalledWith(
      "driver_location",
      expect.objectContaining({
        order_id: ORDER_ID,
        status: "OUT_FOR_DELIVERY",
        lat: 16.499,
        lng: 80.654,
        heading: 120,
      })
    );
    expect(mockRemoveChannel).toHaveBeenCalledTimes(1);
  });

  it("enforces rate limit (30 req/min per driver) with 429", async () => {
    mockRequireRole.mockResolvedValue({ id: DRIVER_ID, role: "driver" });
    mockDriverLocationDb({ isOnline: true, activeOrder: null });

    for (let i = 0; i < 30; i += 1) {
      const res = await postDriverLocation(
        new Request("http://localhost/api/driver/location", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ lat: 16.499, lng: 80.654 }),
        })
      );
      expect(res.status).toBe(200);
    }

    const blocked = await postDriverLocation(
      new Request("http://localhost/api/driver/location", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lat: 16.499, lng: 80.654 }),
      })
    );
    expect(blocked.status).toBe(429);
  });
});

describe("GET /api/orders/[id] & GET /api/orders/[id]/location", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function setupOrderMocks(
    order: Record<string, unknown>,
    driverProfile: Record<string, unknown> | null = null
  ) {
    mockFrom.mockImplementation((table: string) => {
      if (table === "orders") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () => Promise.resolve({ data: order, error: null }),
            }),
          }),
        };
      }
      if (table === "order_delivery_otps") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () =>
                Promise.resolve({ data: { otp_code: "4821" }, error: null }),
            }),
          }),
        };
      }
      if (table === "order_items") {
        return {
          select: () => ({
            eq: () => Promise.resolve({ data: [], error: null }),
          }),
        };
      }
      if (table === "restaurants") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () =>
                Promise.resolve({
                  data: {
                    id: REST_ID,
                    name: "Sri Lakshmi Tiffin Center",
                    area: "Benz Circle",
                    address: "MG Road",
                    lat: 16.4978,
                    lng: 80.6565,
                  },
                  error: null,
                }),
            }),
          }),
        };
      }
      if (table === "driver_profiles") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () =>
                Promise.resolve({ data: driverProfile, error: null }),
            }),
          }),
        };
      }
      if (table === "users") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () =>
                Promise.resolve({
                  data: { full_name: "Rider Raju", phone: "+919000000003" },
                  error: null,
                }),
            }),
          }),
        };
      }
      return {};
    });
  }

  it("returns fresh driver_location when assigned & OUT_FOR_DELIVERY", async () => {
    mockRequireRole.mockResolvedValue({ id: CUSTOMER_ID, role: "customer" });
    const freshIso = new Date().toISOString();
    setupOrderMocks(makeBaseOrder({ status: "OUT_FOR_DELIVERY" }), {
      current_lat: 16.4995,
      current_lng: 80.652,
      current_heading: 45,
      location_updated_at: freshIso,
      last_ping_at: freshIso,
    });

    const res = await getOrderDetail(
      new Request(`http://localhost/api/orders/${ORDER_ID}`),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.driver_location).toEqual({
      lat: 16.4995,
      lng: 80.652,
      heading: 45,
      updated_at: freshIso,
      is_stale: false,
    });
  });

  it("lightweight GET /api/orders/[id]/location returns fresh GPS without querying items/restaurants/OTPs", async () => {
    mockRequireRole.mockResolvedValue({ id: CUSTOMER_ID, role: "customer" });
    const freshIso = new Date().toISOString();
    setupOrderMocks(makeBaseOrder({ status: "OUT_FOR_DELIVERY" }), {
      current_lat: 16.4995,
      current_lng: 80.652,
      current_heading: 90,
      location_updated_at: freshIso,
      last_ping_at: freshIso,
    });

    const res = await getOrderLocation(
      new Request(`http://localhost/api/orders/${ORDER_ID}/location`),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      order_id: ORDER_ID,
      status: "OUT_FOR_DELIVERY",
      driver_id: DRIVER_ID,
      driver_arrived_at: null,
      pickup_bill_photo_url: null,
      handover_photo_url: null,
      dispute_open_bag_photo_url: null,
      handover_mode: null,
      otp_unlocked_at: null,
      driver_location: {
        lat: 16.4995,
        lng: 80.652,
        heading: 90,
        updated_at: freshIso,
        is_stale: false,
      },
    });
    const queriedTables = mockFrom.mock.calls.map((c) => c[0]);
    expect(queriedTables).toEqual(["orders", "driver_profiles"]);
  });

  it("lightweight endpoint blocks non-owner with 403 and strips GPS on terminal orders", async () => {
    mockRequireRole.mockResolvedValue({
      id: "99999999-9999-4999-8999-999999999999",
      role: "customer",
    });
    setupOrderMocks(makeBaseOrder({ status: "OUT_FOR_DELIVERY" }));
    const blocked = await getOrderLocation(
      new Request(`http://localhost/api/orders/${ORDER_ID}/location`),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(blocked.status).toBe(403);

    mockRequireRole.mockResolvedValue({ id: CUSTOMER_ID, role: "customer" });
    setupOrderMocks(makeBaseOrder({ status: "DELIVERED" }), {
      current_lat: 16.4995,
      current_lng: 80.652,
      current_heading: 90,
      location_updated_at: new Date().toISOString(),
      last_ping_at: new Date().toISOString(),
    });
    const delivered = await getOrderLocation(
      new Request(`http://localhost/api/orders/${ORDER_ID}/location`),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(delivered.status).toBe(200);
    expect((await delivered.json()).driver_location).toBeNull();
  });

  it("marks driver_location is_stale: true when older than 60s", async () => {
    mockRequireRole.mockResolvedValue({ id: CUSTOMER_ID, role: "customer" });
    const staleIso = new Date(Date.now() - 120_000).toISOString();
    setupOrderMocks(makeBaseOrder({ status: "DRIVER_ASSIGNED" }), {
      current_lat: 16.4995,
      current_lng: 80.652,
      current_heading: null,
      location_updated_at: staleIso,
      last_ping_at: staleIso,
    });

    const res = await getOrderDetail(
      new Request(`http://localhost/api/orders/${ORDER_ID}`),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.driver_location.is_stale).toBe(true);
  });

  it("strips driver_location (null) on DELIVERED, CANCELLED_POST_ACCEPT, and unassigned CONFIRMED orders", async () => {
    mockRequireRole.mockResolvedValue({ id: CUSTOMER_ID, role: "customer" });

    for (const overrides of [
      { status: "DELIVERED" },
      { status: "CANCELLED_POST_ACCEPT" },
      { status: "CONFIRMED", driver_id: null },
    ]) {
      setupOrderMocks(makeBaseOrder(overrides), {
        current_lat: 16.4995,
        current_lng: 80.652,
        current_heading: 90,
        location_updated_at: new Date().toISOString(),
        last_ping_at: new Date().toISOString(),
      });

      const res = await getOrderDetail(
        new Request(`http://localhost/api/orders/${ORDER_ID}`),
        { params: Promise.resolve({ id: ORDER_ID }) }
      );
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.driver_location).toBeNull();
    }
  });
});

describe("GET /api/routing/directions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimitStore();
    resetDirectionsCache();
    mockRequireRole.mockResolvedValue({
      id: CUSTOMER_ID,
      role: "customer",
      is_active: true,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects unauthenticated requests with 401", async () => {
    mockRequireRole.mockRejectedValueOnce(
      Object.assign(new Error("Authentication required."), { status: 401 })
    );
    const res = await getDirections(
      new Request(
        "http://localhost/api/routing/directions?fromLat=16.4978&fromLng=80.6565&toLat=16.5018&toLng=80.6485"
      )
    );
    expect(res.status).toBe(401);
  });

  it("rejects wrong role (merchant) with 403", async () => {
    mockRequireRole.mockRejectedValueOnce(
      Object.assign(new Error("Forbidden"), { status: 403 })
    );
    const res = await getDirections(
      new Request(
        "http://localhost/api/routing/directions?fromLat=16.4978&fromLng=80.6565&toLat=16.5018&toLng=80.6485"
      )
    );
    expect(res.status).toBe(403);
  });

  it("enforces rate limit (60 req/min per user) with 429", async () => {
    for (let i = 0; i < 60; i += 1) {
      const res = await getDirections(
        new Request("http://localhost/api/routing/directions?fromLat=bad")
      );
      expect(res.status).toBe(400);
    }
    const blocked = await getDirections(
      new Request(
        "http://localhost/api/routing/directions?fromLat=16.4978&fromLng=80.6565&toLat=16.5018&toLng=80.6485"
      )
    );
    expect(blocked.status).toBe(429);
  });

  it("returns OSRM polyline flipped to [lat, lng] on success and caches ~50m rounded grid for 20s", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          code: "Ok",
          routes: [
            {
              distance: 1500,
              duration: 240,
              geometry: {
                coordinates: [
                  [80.6565, 16.4978],
                  [80.652, 16.4995],
                  [80.6485, 16.5018],
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const res1 = await getDirections(
      new Request(
        "http://localhost/api/routing/directions?fromLat=16.4978&fromLng=80.6565&toLat=16.5018&toLng=80.6485"
      )
    );
    expect(res1.status).toBe(200);
    const json1 = await res1.json();
    expect(json1.source).toBe("osrm");
    expect(json1.distance_meters).toBe(1500);
    expect(json1.eta_minutes).toBe(4);
    expect(json1.coordinates[0]).toEqual([16.4978, 80.6565]);

    // Slightly shifted coordinate inside the same ~50m rounded grid bucket -> cache hit!
    const res2 = await getDirections(
      new Request(
        "http://localhost/api/routing/directions?fromLat=16.49782&fromLng=80.65652&toLat=16.50181&toLng=80.64849"
      )
    );
    expect(res2.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Clearing cache forces fresh OSRM fetch
    resetDirectionsCache();
    await getDirections(
      new Request(
        "http://localhost/api/routing/directions?fromLat=16.4978&fromLng=80.6565&toLat=16.5018&toLng=80.6485"
      )
    );
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("falls back to Haversine 22 km/h ETA when OSRM fails", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("timeout"));

    const res = await getDirections(
      new Request(
        "http://localhost/api/routing/directions?fromLat=16.4978&fromLng=80.6565&toLat=16.5018&toLng=80.6485"
      )
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.source).toBe("fallback");
    expect(json.distance_meters).toBeGreaterThan(500);
    expect(json.eta_minutes).toBeGreaterThanOrEqual(1);
    expect(json.coordinates).toEqual([
      [16.4978, 80.6565],
      [16.5018, 80.6485],
    ]);
  });
});
