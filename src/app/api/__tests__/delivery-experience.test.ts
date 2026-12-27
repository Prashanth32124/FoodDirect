import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetRateLimitStore } from "@/lib/rate-limit";

const {
  mockGetAuthenticatedUser,
  mockRequireRole,
  mockFrom,
  mockChannel,
  mockRemoveChannel,
  mockHttpSend,
} = vi.hoisted(() => ({
  mockGetAuthenticatedUser: vi.fn(),
  mockRequireRole: vi.fn(),
  mockFrom: vi.fn(),
  mockChannel: vi.fn(),
  mockRemoveChannel: vi.fn().mockResolvedValue("ok"),
  mockHttpSend: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock("@/lib/auth", () => ({
  getAuthenticatedUser: mockGetAuthenticatedUser,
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

import { GET as getDriverJobs } from "@/app/api/driver/jobs/route";
import { POST as postDriverLocation } from "@/app/api/driver/location/route";
import { POST as postDriverArrived } from "@/app/api/driver/orders/[id]/arrived/route";
import { POST as postPushToken } from "@/app/api/me/push-token/route";
import { GET as getOrderDetail } from "@/app/api/orders/[id]/route";
import {
  EXPO_PUSH_ENDPOINT,
  notifyCustomerOutForDelivery,
} from "@/lib/push-notifications";

const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const CONFIRMED_ORDER_ID = "11111111-1111-4111-8111-222222222222";
const CUSTOMER_ID = "22222222-2222-4222-8222-222222222222";
const DRIVER_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_DRIVER_ID = "44444444-4444-4444-8444-444444444444";
const ADMIN_ID = "55555555-5555-4555-8555-555555555555";
const REST_ID = "a1111111-1111-4111-8111-111111111101";

interface DbState {
  orders: Map<string, Record<string, unknown>>;
  users: Map<string, Record<string, unknown>>;
  restaurants: Map<string, Record<string, unknown>>;
  order_items: Array<Record<string, unknown>>;
  order_delivery_otps: Map<string, Record<string, unknown>>;
  driver_profiles: Map<string, Record<string, unknown>>;
  payout_transfers: Array<Record<string, unknown>>;
  user_push_tokens: Array<Record<string, unknown>>;
}

function makeOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: ORDER_ID,
    order_code: "FD-EXP101",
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
    wallet_used_paise: 0,
    upi_paid_paise: 13125,
    total_paise: 13125,
    qr_scanned_at: new Date().toISOString(),
    merchant_deadline_at: null,
    merchant_ready_at: null,
    driver_arrived_at: null,
    cancel_stage: null,
    delivered_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

function createFreshState(): DbState {
  const users = new Map<string, Record<string, unknown>>();
  users.set(CUSTOMER_ID, {
    id: CUSTOMER_ID,
    full_name: "Customer Priya",
    phone: "+919000000001",
    role: "customer",
    is_active: true,
  });
  users.set(DRIVER_ID, {
    id: DRIVER_ID,
    full_name: "Rider Raju",
    phone: "+919000000003",
    role: "driver",
    is_active: true,
  });

  const restaurants = new Map<string, Record<string, unknown>>();
  restaurants.set(REST_ID, {
    id: REST_ID,
    name: "Sri Lakshmi Tiffin Center",
    area: "Benz Circle",
    address: "MG Road, Vijayawada",
    lat: 16.4978,
    lng: 80.6565,
  });

  const driverProfiles = new Map<string, Record<string, unknown>>();
  driverProfiles.set(DRIVER_ID, {
    user_id: DRIVER_ID,
    vehicle_number: "AP16AB1234",
    is_online: true,
    current_lat: 16.499,
    current_lng: 80.654,
    current_heading: 90,
    location_updated_at: new Date().toISOString(),
    last_ping_at: new Date().toISOString(),
  });

  const otps = new Map<string, Record<string, unknown>>();
  otps.set(ORDER_ID, { order_id: ORDER_ID, otp_code: "4821" });

  const orders = new Map<string, Record<string, unknown>>();
  orders.set(ORDER_ID, makeOrder());

  return {
    orders,
    users,
    restaurants,
    order_items: [],
    order_delivery_otps: otps,
    driver_profiles: driverProfiles,
    payout_transfers: [],
    user_push_tokens: [
      {
        user_id: CUSTOMER_ID,
        expo_push_token: "ExponentPushToken[customer-token-1]",
        platform: "android",
        updated_at: new Date().toISOString(),
      },
    ],
  };
}

function wireMockDb(state: DbState) {
  mockFrom.mockImplementation((table: string) => {
    const filters: Array<(row: Record<string, unknown>) => boolean> = [];
    let mode: "select" | "update" | "upsert" | "delete" = "select";
    let patch: Record<string, unknown> | null = null;
    let limitNum: number | null = null;

    const getAll = (): Array<Record<string, unknown>> => {
      if (table === "orders") return [...state.orders.values()];
      if (table === "users") return [...state.users.values()];
      if (table === "restaurants") return [...state.restaurants.values()];
      if (table === "order_items") return [...state.order_items];
      if (table === "order_delivery_otps")
        return [...state.order_delivery_otps.values()];
      if (table === "driver_profiles")
        return [...state.driver_profiles.values()];
      if (table === "payout_transfers") return [...state.payout_transfers];
      if (table === "user_push_tokens") return [...state.user_push_tokens];
      return [];
    };

    const run = (): {
      data: Array<Record<string, unknown>>;
      error: null;
    } => {
      if (mode === "delete" && table === "user_push_tokens") {
        state.user_push_tokens = state.user_push_tokens.filter(
          (row) => !filters.every((f) => f(row))
        );
        return { data: [], error: null };
      }

      if (mode === "upsert" && patch) {
        if (table === "user_push_tokens") {
          const existing = state.user_push_tokens.find(
            (r) =>
              r.user_id === patch!.user_id &&
              r.expo_push_token === patch!.expo_push_token
          );
          if (existing) {
            Object.assign(existing, patch);
            return { data: [{ ...existing }], error: null };
          }
          const created = { ...patch };
          state.user_push_tokens.push(created);
          return { data: [{ ...created }], error: null };
        }
        if (table === "driver_profiles") {
          const key = String(patch.user_id);
          const existing = state.driver_profiles.get(key) ?? {};
          const merged = { ...existing, ...patch };
          state.driver_profiles.set(key, merged);
          return { data: [{ ...merged }], error: null };
        }
      }

      let matched = getAll().filter((row) => filters.every((f) => f(row)));

      if (mode === "update" && patch) {
        matched = matched.map((row) => {
          Object.assign(row, patch);
          return { ...row };
        });
      }

      if (limitNum !== null) {
        matched = matched.slice(0, limitNum);
      }

      return { data: matched, error: null };
    };

    const builder = {
      select() {
        return builder;
      },
      update(data: Record<string, unknown>) {
        mode = "update";
        patch = data;
        return builder;
      },
      upsert(data: Record<string, unknown>) {
        mode = "upsert";
        patch = data;
        return builder;
      },
      delete() {
        mode = "delete";
        return builder;
      },
      eq(col: string, val: unknown) {
        filters.push((r) => r[col] === val);
        return builder;
      },
      neq(col: string, val: unknown) {
        filters.push((r) => r[col] !== val);
        return builder;
      },
      in(col: string, vals: unknown[]) {
        filters.push((r) => vals.includes(r[col]));
        return builder;
      },
      is(col: string, val: unknown) {
        filters.push((r) => (r[col] ?? null) === val);
        return builder;
      },
      order() {
        return builder;
      },
      limit(n: number) {
        limitNum = n;
        return builder;
      },
      maybeSingle: async () => {
        const res = run();
        return { data: res.data[0] ?? null, error: null };
      },
      single: async () => {
        const res = run();
        return { data: res.data[0] ?? null, error: null };
      },
      then: (
        resolve: (value: {
          data: Array<Record<string, unknown>>;
          error: null;
        }) => void
      ) => {
        resolve(run());
      },
    };

    return builder;
  });
}

describe("delivery experience upgrades", () => {
  let state: DbState;
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimitStore();
    state = createFreshState();
    wireMockDb(state);
    mockChannel.mockReturnValue({ httpSend: mockHttpSend });
    fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify({ data: [{ status: "ok" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  describe("privacy-gated phone masking", () => {
    it("GET /api/driver/jobs exposes customer phone ONLY during OUT_FOR_DELIVERY", async () => {
      mockRequireRole.mockResolvedValue({ id: DRIVER_ID, role: "driver" });

      // Add an unassigned CONFIRMED job alongside active order
      state.orders.set(
        CONFIRMED_ORDER_ID,
        makeOrder({
          id: CONFIRMED_ORDER_ID,
          order_code: "FD-OPEN01",
          driver_id: null,
          status: "CONFIRMED",
        })
      );

      for (const prePickupStatus of [
        "DRIVER_ASSIGNED",
        "DRIVER_AT_RESTAURANT",
        "QR_SCANNED_PAID",
      ]) {
        state.orders.set(ORDER_ID, makeOrder({ status: prePickupStatus }));
        const res = await getDriverJobs(
          new Request("http://localhost/api/driver/jobs")
        );
        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.active_order.customer_name).toBeNull();
        expect(json.active_order.customer_phone).toBeNull();
        expect(json.available_jobs[0].customer_name).toBeNull();
        expect(json.available_jobs[0].customer_phone).toBeNull();
      }

      // Now OUT_FOR_DELIVERY -> exposed for assigned driver only
      state.orders.set(ORDER_ID, makeOrder({ status: "OUT_FOR_DELIVERY" }));
      const outRes = await getDriverJobs(
        new Request("http://localhost/api/driver/jobs")
      );
      expect(outRes.status).toBe(200);
      const outJson = await outRes.json();
      expect(outJson.active_order.customer_name).toBe("Customer Priya");
      expect(outJson.active_order.customer_phone).toBe("+919000000001");
      // Available job stays strictly masked
      expect(outJson.available_jobs[0].customer_name).toBeNull();
      expect(outJson.available_jobs[0].customer_phone).toBeNull();
    });

    it("GET /api/orders/[id] exposes driver phone ONLY to owning customer during active driver states", async () => {
      mockRequireRole.mockResolvedValue({ id: CUSTOMER_ID, role: "customer" });

      for (const activeStatus of [
        "DRIVER_ASSIGNED",
        "DRIVER_AT_RESTAURANT",
        "QR_SCANNED_PAID",
        "OUT_FOR_DELIVERY",
      ]) {
        state.orders.set(ORDER_ID, makeOrder({ status: activeStatus }));
        const res = await getOrderDetail(
          new Request(`http://localhost/api/orders/${ORDER_ID}`),
          { params: Promise.resolve({ id: ORDER_ID }) }
        );
        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.order.driver_name).toBe("Rider Raju");
        expect(json.order.driver_phone).toBe("+919000000003");
      }

      for (const hiddenStatus of [
        "PAID_ESCROW",
        "CONFIRMED",
        "DELIVERED",
        "CANCELLED_FREE",
        "CANCELLED_POST_ACCEPT",
      ]) {
        state.orders.set(
          ORDER_ID,
          makeOrder({
            status: hiddenStatus,
            driver_id:
              hiddenStatus === "PAID_ESCROW" || hiddenStatus === "CONFIRMED"
                ? null
                : DRIVER_ID,
          })
        );
        const res = await getOrderDetail(
          new Request(`http://localhost/api/orders/${ORDER_ID}`),
          { params: Promise.resolve({ id: ORDER_ID }) }
        );
        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.order.driver_name).toBeNull();
        expect(json.order.driver_phone).toBeNull();
      }

      // Admin (non-owner) must also receive null driver phone
      mockRequireRole.mockResolvedValue({ id: ADMIN_ID, role: "admin" });
      state.orders.set(ORDER_ID, makeOrder({ status: "OUT_FOR_DELIVERY" }));
      const adminRes = await getOrderDetail(
        new Request(`http://localhost/api/orders/${ORDER_ID}`),
        { params: Promise.resolve({ id: ORDER_ID }) }
      );
      expect(adminRes.status).toBe(200);
      const adminJson = await adminRes.json();
      expect(adminJson.order.driver_name).toBeNull();
      expect(adminJson.order.driver_phone).toBeNull();
    });
  });

  describe("idempotent driver arrival trigger (manual + 100m auto geofence)", () => {
    it("guards POST /api/driver/orders/[id]/arrived for ownership and status", async () => {
      mockRequireRole.mockResolvedValue({ id: OTHER_DRIVER_ID, role: "driver" });
      const wrongDriverRes = await postDriverArrived(
        new Request(`http://localhost/api/driver/orders/${ORDER_ID}/arrived`, {
          method: "POST",
        }),
        { params: Promise.resolve({ id: ORDER_ID }) }
      );
      expect(wrongDriverRes.status).toBe(403);

      mockRequireRole.mockResolvedValue({ id: DRIVER_ID, role: "driver" });
      state.orders.set(ORDER_ID, makeOrder({ status: "DRIVER_ASSIGNED" }));
      const wrongStateRes = await postDriverArrived(
        new Request(`http://localhost/api/driver/orders/${ORDER_ID}/arrived`, {
          method: "POST",
        }),
        { params: Promise.resolve({ id: ORDER_ID }) }
      );
      expect(wrongStateRes.status).toBe(409);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("manual arrival stamps driver_arrived_at, broadcasts, and pushes OTP strictly ONCE", async () => {
      mockRequireRole.mockResolvedValue({ id: DRIVER_ID, role: "driver" });

      const first = await postDriverArrived(
        new Request(`http://localhost/api/driver/orders/${ORDER_ID}/arrived`, {
          method: "POST",
        }),
        { params: Promise.resolve({ id: ORDER_ID }) }
      );
      expect(first.status).toBe(200);
      const firstJson = await first.json();
      expect(firstJson.arrived).toBe(true);
      expect(firstJson.already_arrived).toBe(false);
      expect(typeof firstJson.driver_arrived_at).toBe("string");

      // Wait one tick for non-blocking push promise fallback
      await new Promise((r) => setTimeout(r, 10));

      expect(mockHttpSend).toHaveBeenCalledWith(
        "driver_arrived",
        expect.objectContaining({
          order_id: ORDER_ID,
          order_code: "FD-EXP101",
          source: "manual",
        })
      );
      // OTP must never be leaked on realtime broadcast payload
      expect(mockHttpSend.mock.calls[0]?.[1]?.delivery_otp).toBeUndefined();

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy.mock.calls[0]?.[0]).toBe(EXPO_PUSH_ENDPOINT);
      const pushBody = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body));
      expect(pushBody[0].to).toBe("ExponentPushToken[customer-token-1]");
      // SECURITY: delivery OTP must NEVER be leaked in arrival push notification
      expect(pushBody[0].body).not.toContain("4821");
      expect(pushBody[0].data.event).toBe("DOORSTEP_VERIFICATION_READY");
      expect(pushBody[0].data.deliveryOtp).toBeUndefined();

      // Second manual call -> idempotent, zero extra broadcast or push
      const second = await postDriverArrived(
        new Request(`http://localhost/api/driver/orders/${ORDER_ID}/arrived`, {
          method: "POST",
        }),
        { params: Promise.resolve({ id: ORDER_ID }) }
      );
      expect(second.status).toBe(200);
      const secondJson = await second.json();
      expect(secondJson.already_arrived).toBe(true);
      await new Promise((r) => setTimeout(r, 10));
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(
        mockHttpSend.mock.calls.filter((c) => c[0] === "driver_arrived")
      ).toHaveLength(1);
    });

    it("POST /api/driver/location skips arrival when >100m, auto-triggers once when <=100m, and blocks duplicate manual trigger", async () => {
      mockRequireRole.mockResolvedValue({ id: DRIVER_ID, role: "driver" });

      // ~220m away from 16.5018, 80.6485 -> must NOT trigger arrival
      const farRes = await postDriverLocation(
        new Request("http://localhost/api/driver/location", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ lat: 16.5038, lng: 80.6485 }),
        })
      );
      expect(farRes.status).toBe(200);
      const farJson = await farRes.json();
      expect(farJson.auto_arrived).toBe(false);
      expect(farJson.driver_arrived_at).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();

      // ~33m away -> must auto-trigger arrival + broadcast + push once
      const nearRes1 = await postDriverLocation(
        new Request("http://localhost/api/driver/location", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ lat: 16.5021, lng: 80.6485 }),
        })
      );
      expect(nearRes1.status).toBe(200);
      const nearJson1 = await nearRes1.json();
      expect(nearJson1.auto_arrived).toBe(true);
      expect(typeof nearJson1.driver_arrived_at).toBe("string");

      await new Promise((r) => setTimeout(r, 10));
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(
        mockHttpSend.mock.calls.filter((c) => c[0] === "driver_arrived")
      ).toHaveLength(1);

      // Second GPS ping inside 100m -> zero duplicate push/broadcast
      const nearRes2 = await postDriverLocation(
        new Request("http://localhost/api/driver/location", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ lat: 16.5019, lng: 80.6485 }),
        })
      );
      expect(nearRes2.status).toBe(200);
      const nearJson2 = await nearRes2.json();
      expect(nearJson2.auto_arrived).toBe(false);

      // Subsequent manual arrival tap -> idempotent, zero duplicate push/broadcast
      const manualAfterAuto = await postDriverArrived(
        new Request(`http://localhost/api/driver/orders/${ORDER_ID}/arrived`, {
          method: "POST",
        }),
        { params: Promise.resolve({ id: ORDER_ID }) }
      );
      expect(manualAfterAuto.status).toBe(200);
      expect((await manualAfterAuto.json()).already_arrived).toBe(true);

      await new Promise((r) => setTimeout(r, 10));
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(
        mockHttpSend.mock.calls.filter((c) => c[0] === "driver_arrived")
      ).toHaveLength(1);
    });
  });

  describe("push token registration & OUT_FOR_DELIVERY push", () => {
    it("POST /api/me/push-token enforces auth, validates format, and upserts idempotently", async () => {
      mockGetAuthenticatedUser.mockResolvedValueOnce(null);
      const unauth = await postPushToken(
        new Request("http://localhost/api/me/push-token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expo_push_token: "ExponentPushToken[abc1234567]",
            platform: "android",
          }),
        })
      );
      expect(unauth.status).toBe(401);

      mockGetAuthenticatedUser.mockResolvedValue({
        id: CUSTOMER_ID,
        role: "customer",
        is_active: true,
      });

      const invalid = await postPushToken(
        new Request("http://localhost/api/me/push-token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expo_push_token: "not-a-valid-token",
            platform: "android",
          }),
        })
      );
      expect(invalid.status).toBe(400);

      // Register same token from another user first to test stale ownership cleanup
      state.user_push_tokens.push({
        user_id: OTHER_DRIVER_ID,
        expo_push_token: "ExponentPushToken[shared-device-99]",
        platform: "android",
        updated_at: new Date().toISOString(),
      });

      const ok1 = await postPushToken(
        new Request("http://localhost/api/me/push-token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expo_push_token: "ExponentPushToken[shared-device-99]",
            platform: "android",
          }),
        })
      );
      expect(ok1.status).toBe(200);
      expect((await ok1.json()).registered).toBe(true);

      const matchingAfter1 = state.user_push_tokens.filter(
        (t) => t.expo_push_token === "ExponentPushToken[shared-device-99]"
      );
      expect(matchingAfter1).toHaveLength(1);
      expect(matchingAfter1[0].user_id).toBe(CUSTOMER_ID);

      // Re-registering same user + token stays idempotent (still 1 row)
      const ok2 = await postPushToken(
        new Request("http://localhost/api/me/push-token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expo_push_token: "ExponentPushToken[shared-device-99]",
            platform: "android",
          }),
        })
      );
      expect(ok2.status).toBe(200);
      expect(
        state.user_push_tokens.filter(
          (t) => t.expo_push_token === "ExponentPushToken[shared-device-99]"
        )
      ).toHaveLength(1);
    });

    it("notifyCustomerOutForDelivery sends expected payload and never throws on network errors", async () => {
      const ok = await notifyCustomerOutForDelivery({
        orderId: ORDER_ID,
        orderCode: "FD-EXP101",
        customerId: CUSTOMER_ID,
      });
      expect(ok).toBe(true);
      const body = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body));
      expect(body[0].body).toBe(
        "Order picked up — view packed order photo while rider is on the way"
      );
      expect(body[0].data.event).toBe("OUT_FOR_DELIVERY");

      fetchSpy.mockRejectedValueOnce(new Error("network timeout"));
      const failedGracefully = await notifyCustomerOutForDelivery({
        orderId: ORDER_ID,
        orderCode: "FD-EXP101",
        customerId: CUSTOMER_ID,
      });
      expect(failedGracefully).toBe(false);
    });
  });
});
