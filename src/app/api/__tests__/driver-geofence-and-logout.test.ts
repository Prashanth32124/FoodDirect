import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";
import { generateSignedQrPayload } from "@/lib/qr";
import { resetRateLimitStore } from "@/lib/rate-limit";

const CUSTOMER = DEV_SEED_USERS.customer;
const DRIVER = DEV_SEED_USERS.driver;
const REST_ID = "a1111111-1111-4111-8111-111111111101";
const ORDER_ID = "f2222222-2222-4222-8222-222222220001";
const REST_LAT = 16.4978;
const REST_LNG = 80.6565;

const TINY_JPEG_DATA_URL =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

const disburseMock = vi.fn().mockResolvedValue({
  ok: true,
  pg_transfer_ref: "MOCK_UTR_GEO01",
  status: "SUCCESS",
});

vi.mock("@/lib/payments/payouts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/payments/payouts")>();
  return {
    ...actual,
    disburseInstantPayout: (
      ...args: Parameters<typeof actual.disburseInstantPayout>
    ) => disburseMock(...args),
  };
});

interface Row extends Record<string, unknown> {
  id: string;
}

const db = {
  users: new Map<string, Row>(),
  restaurants: new Map<string, Row>(),
  orders: new Map<string, Row>(),
  payout_transfers: new Map<string, Row>(),
  seq: 0,
};

let activeQr = "";

function nextUuid(): string {
  db.seq += 1;
  return `55555555-5555-4555-8555-${String(db.seq).padStart(12, "0")}`;
}

function resetDb(orderOverrides: Record<string, unknown> = {}) {
  disburseMock.mockClear();
  db.users.clear();
  db.restaurants.clear();
  db.orders.clear();
  db.payout_transfers.clear();
  db.seq = 0;

  db.users.set(CUSTOMER.id, { ...CUSTOMER });
  db.users.set(DRIVER.id, { ...DRIVER });
  activeQr = generateSignedQrPayload(REST_ID);
  db.restaurants.set(REST_ID, {
    id: REST_ID,
    name: "Sri Lakshmi Tiffin Center",
    lat: REST_LAT,
    lng: REST_LNG,
    qr_secret_token: activeQr,
    pg_beneficiary_id: "ben_vja_sltc0001",
  });
  db.orders.set(ORDER_ID, {
    id: ORDER_ID,
    order_code: "FD-GEO800",
    customer_id: CUSTOMER.id,
    restaurant_id: REST_ID,
    driver_id: DRIVER.id,
    status: "DRIVER_ASSIGNED",
    food_base_paise: 15000,
    food_subtotal_paise: 15750,
    qr_scanned_at: null,
    pickup_bill_photo_url: null,
    pickup_photo_meta: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...orderOverrides,
  });
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let updatePatch: Record<string, unknown> | null = null;
      let insertPayload: Record<string, unknown> | null = null;

      const getMap = (): Map<string, Row> => {
        if (table === "users") return db.users;
        if (table === "restaurants") return db.restaurants;
        if (table === "orders") return db.orders;
        if (table === "payout_transfers") return db.payout_transfers;
        throw new Error(`Unexpected table: ${table}`);
      };

      const execute = (): Row[] => {
        const map = getMap();
        if (insertPayload) {
          const row: Row = {
            id: (insertPayload.id as string | undefined) ?? nextUuid(),
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...insertPayload,
          };
          map.set(row.id, row);
          return [{ ...row }];
        }
        const matched = [...map.values()].filter((r) => filters.every((f) => f(r)));
        if (updatePatch) {
          return matched.map((r) => {
            Object.assign(r, updatePatch, { updated_at: new Date().toISOString() });
            return { ...r };
          });
        }
        return matched.map((r) => ({ ...r }));
      };

      const builder = {
        select: () => builder,
        eq(col: string, val: unknown) {
          filters.push((r) => r[col] === val);
          return builder;
        },
        in(col: string, vals: unknown[]) {
          filters.push((r) => vals.includes(r[col]));
          return builder;
        },
        limit: () => builder,
        update(p: Record<string, unknown>) {
          updatePatch = p;
          return builder;
        },
        insert(p: Record<string, unknown>) {
          insertPayload = p;
          return builder;
        },
        async maybeSingle() {
          return { data: execute()[0] ?? null, error: null };
        },
        async single() {
          return { data: execute()[0] ?? null, error: null };
        },
        then(
          onFulfilled?: (v: { data: Row[]; error: null }) => unknown,
          onRejected?: (e: unknown) => unknown
        ) {
          return Promise.resolve({ data: execute(), error: null }).then(
            onFulfilled,
            onRejected
          );
        },
      };
      return builder;
    },
  }),
}));

async function authHeader(user: typeof DRIVER | typeof CUSTOMER) {
  const token = await signDevSessionToken({
    id: user.id,
    phone: user.phone,
    full_name: user.full_name,
    role: user.role,
    is_active: true,
    driver_status: user.driver_status,
    merchant_status: user.merchant_status,
  });
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

describe("80m Restaurant Arrival Geofence & Active-Order Driver Logout Block", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("DEV_AUTH_SECRET", "unit-test-dev-secret-1234567890");
    vi.stubEnv("QR_HMAC_SECRET", "geo-logout-test-secret");
    vi.stubEnv("PAYMENT_MODE", "mock");
    vi.stubEnv("MAX_QR_DISTANCE_METERS", "80");
    vi.stubEnv("BYPASS_GPS_FOR_LOCAL_DEV", "false");
    resetRateLimitStore();
    resetDb();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rejects Reached Restaurant without GPS (400) or outside 80m + capped accuracy buffer (403, cap 115m)", async () => {
    const { POST: arrive } = await import("@/app/api/driver/jobs/[id]/arrive/route");

    // Missing GPS body -> 400
    const missingGps = await arrive(
      new Request(`http://localhost/api/driver/jobs/${ORDER_ID}/arrive`, {
        method: "POST",
        headers: await authHeader(DRIVER),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(missingGps.status).toBe(400);

    // ~100m away with 0 accuracy -> rejected (limit 80m)
    const tooFar = await arrive(
      new Request(`http://localhost/api/driver/jobs/${ORDER_ID}/arrive`, {
        method: "POST",
        headers: await authHeader(DRIVER),
        body: JSON.stringify({ lat: REST_LAT + 0.0009, lng: REST_LNG }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(tooFar.status).toBe(403);
    const farJson = await tooFar.json();
    expect(farJson.code).toBe("OUTSIDE_RESTAURANT_GEOFENCE");
    expect(farJson.error).toContain("Sri Lakshmi Tiffin Center");
    expect(farJson.error).toContain("Move within 80m");
    expect(db.orders.get(ORDER_ID)?.status).toBe("DRIVER_ASSIGNED");

    // ~125m away with 100m accuracy -> still rejected because cap is 80 + 35 = 115m
    const overCap = await arrive(
      new Request(`http://localhost/api/driver/jobs/${ORDER_ID}/arrive`, {
        method: "POST",
        headers: await authHeader(DRIVER),
        body: JSON.stringify({
          lat: REST_LAT + 0.00112,
          lng: REST_LNG,
          accuracy_meters: 100,
        }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(overCap.status).toBe(403);
    expect((await overCap.json()).max_distance_meters).toBe(115);

    // ~100m away with 30m accuracy -> allowed (effective limit 110m)
    const bufferedOk = await arrive(
      new Request(`http://localhost/api/driver/jobs/${ORDER_ID}/arrive`, {
        method: "POST",
        headers: await authHeader(DRIVER),
        body: JSON.stringify({
          lat: REST_LAT + 0.0009,
          lng: REST_LNG,
          accuracy_meters: 30,
        }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(bufferedOk.status).toBe(200);
    expect((await bufferedOk.json()).effective_limit_meters).toBe(110);
    expect(db.orders.get(ORDER_ID)?.status).toBe("DRIVER_AT_RESTAURANT");
  });

  it("rejects Photo 1 when not at restaurant (409) or outside geofence (403); allows arrive + Photo 1 + QR inside 80m; keeps QR backstop", async () => {
    const { POST: arrive } = await import("@/app/api/driver/jobs/[id]/arrive/route");
    const { POST: pickupPhoto } = await import(
      "@/app/api/driver/orders/[id]/pickup-photo/route"
    );
    const { POST: verifyQr } = await import(
      "@/app/api/orders/verify-qr-payout/route"
    );

    // Photo 1 while still DRIVER_ASSIGNED -> 409
    const earlyPhoto = await pickupPhoto(
      new Request(`http://localhost/api/driver/orders/${ORDER_ID}/pickup-photo`, {
        method: "POST",
        headers: await authHeader(DRIVER),
        body: JSON.stringify({
          photo_data_url: TINY_JPEG_DATA_URL,
          lat: REST_LAT,
          lng: REST_LNG,
          capture_source: "LIVE_CAMERA",
        }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(earlyPhoto.status).toBe(409);

    // Arrive within 80m -> DRIVER_AT_RESTAURANT
    const arriveOk = await arrive(
      new Request(`http://localhost/api/driver/jobs/${ORDER_ID}/arrive`, {
        method: "POST",
        headers: await authHeader(DRIVER),
        body: JSON.stringify({ lat: REST_LAT + 0.0002, lng: REST_LNG }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(arriveOk.status).toBe(200);

    // Photo 1 outside 80m (~200m away) -> 403
    const farPhoto = await pickupPhoto(
      new Request(`http://localhost/api/driver/orders/${ORDER_ID}/pickup-photo`, {
        method: "POST",
        headers: await authHeader(DRIVER),
        body: JSON.stringify({
          photo_data_url: TINY_JPEG_DATA_URL,
          lat: REST_LAT + 0.0018,
          lng: REST_LNG,
          capture_source: "LIVE_CAMERA",
        }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(farPhoto.status).toBe(403);
    expect((await farPhoto.json()).code).toBe("OUTSIDE_RESTAURANT_GEOFENCE");

    // Photo 1 inside 80m -> 200
    const okPhoto = await pickupPhoto(
      new Request(`http://localhost/api/driver/orders/${ORDER_ID}/pickup-photo`, {
        method: "POST",
        headers: await authHeader(DRIVER),
        body: JSON.stringify({
          photo_data_url: TINY_JPEG_DATA_URL,
          lat: REST_LAT + 0.0002,
          lng: REST_LNG,
          capture_source: "LIVE_CAMERA",
        }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(okPhoto.status).toBe(200);

    // Backstop: verify-qr-payout STILL rejects out-of-range GPS (>80m)
    const farQr = await verifyQr(
      new Request("http://localhost/api/orders/verify-qr-payout", {
        method: "POST",
        headers: await authHeader(DRIVER),
        body: JSON.stringify({
          order_id: ORDER_ID,
          qr_string: activeQr,
          driver_lat: REST_LAT + 0.0018,
          driver_lng: REST_LNG,
        }),
      })
    );
    expect(farQr.status).toBe(403);

    // Inside 80m -> verify-qr-payout succeeds & advances to OUT_FOR_DELIVERY
    const okQr = await verifyQr(
      new Request("http://localhost/api/orders/verify-qr-payout", {
        method: "POST",
        headers: await authHeader(DRIVER),
        body: JSON.stringify({
          order_id: ORDER_ID,
          qr_string: activeQr,
          driver_lat: REST_LAT + 0.0002,
          driver_lng: REST_LNG,
        }),
      })
    );
    expect(okQr.status).toBe(200);
    expect(db.orders.get(ORDER_ID)?.status).toBe("OUT_FOR_DELIVERY");
  });

  it("blocks explicit driver logout (409) during active order, allows once DELIVERED/reassigned, never blocks customer", async () => {
    const { POST: logout } = await import("@/app/api/auth/logout/route");

    // Customer logout unaffected
    const custOut = await logout(
      new Request("http://localhost/api/auth/logout", {
        method: "POST",
        headers: await authHeader(CUSTOMER),
      })
    );
    expect(custOut.status).toBe(200);

    // Driver with active DRIVER_ASSIGNED order -> 409 ACTIVE_ORDER_LOGOUT_BLOCKED
    const blocked1 = await logout(
      new Request("http://localhost/api/auth/logout", {
        method: "POST",
        headers: await authHeader(DRIVER),
      })
    );
    expect(blocked1.status).toBe(409);
    const b1Json = await blocked1.json();
    expect(b1Json.code).toBe("ACTIVE_ORDER_LOGOUT_BLOCKED");
    expect(b1Json.active_order_code).toBe("FD-GEO800");

    // Driver with active OUT_FOR_DELIVERY order -> 409
    db.orders.get(ORDER_ID)!.status = "OUT_FOR_DELIVERY";
    const blocked2 = await logout(
      new Request("http://localhost/api/auth/logout", {
        method: "POST",
        headers: await authHeader(DRIVER),
      })
    );
    expect(blocked2.status).toBe(409);

    // Once order is DELIVERED -> logout allowed (200)
    db.orders.get(ORDER_ID)!.status = "DELIVERED";
    const allowedDelivered = await logout(
      new Request("http://localhost/api/auth/logout", {
        method: "POST",
        headers: await authHeader(DRIVER),
      })
    );
    expect(allowedDelivered.status).toBe(200);

    // Active order reassigned to another driver -> logout allowed (200)
    db.orders.get(ORDER_ID)!.status = "DRIVER_ASSIGNED";
    db.orders.get(ORDER_ID)!.driver_id = null;
    const allowedReassigned = await logout(
      new Request("http://localhost/api/auth/logout", {
        method: "POST",
        headers: await authHeader(DRIVER),
      })
    );
    expect(allowedReassigned.status).toBe(200);
  });
});
