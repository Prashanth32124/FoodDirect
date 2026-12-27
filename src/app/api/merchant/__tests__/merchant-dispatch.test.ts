import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";

const MERCHANT_1 = DEV_SEED_USERS.merchant.id;
const MERCHANT_2 = "99999999-9999-4999-8999-999999999999";
const CUSTOMER_ID = DEV_SEED_USERS.customer.id;
const DRIVER_ID = DEV_SEED_USERS.driver.id;

const REST_1 = "a1111111-1111-4111-8111-111111111101";
const REST_2 = "a1111111-1111-4111-8111-111111111102";

const ORDER_ACTIVE = "c1111111-1111-4111-8111-111111110001";
const ORDER_EXPIRED = "c1111111-1111-4111-8111-111111110002";
const ORDER_OOS = "c1111111-1111-4111-8111-111111110003";
const ORDER_OTHER_MERCHANT = "c1111111-1111-4111-8111-111111110004";
const ORDER_CONFIRMED = "c1111111-1111-4111-8111-111111110005";

interface MockOrder extends Record<string, unknown> {
  id: string;
  order_code: string;
  customer_id: string;
  restaurant_id: string;
  driver_id: string | null;
  status: string;
  delivery_address: string;
  distance_meters: number;
  food_subtotal_paise: number;
  delivery_fee_paise: number;
  total_paise: number;
  delivery_otp: string | null;
  merchant_deadline_at: string | null;
  cancel_stage: string | null;
  created_at: string;
}

const state = {
  restaurants: [
    {
      id: REST_1,
      owner_user_id: MERCHANT_1,
      name: "Sri Lakshmi Tiffin Center",
      area: "Benz Circle",
      address: "MG Road, Vijayawada",
      lat: 16.4978,
      lng: 80.6565,
      is_open: true,
      qr_secret_token: "fd://pay?mid=secret-token&v=1&sig=000000000000000000000000",
    },
    {
      id: REST_2,
      owner_user_id: MERCHANT_2,
      name: "Other Kitchen",
      area: "Labbipet",
      address: "Labbipet, Vijayawada",
      lat: 16.5018,
      lng: 80.6485,
      is_open: true,
      qr_secret_token: "fd://pay?mid=secret-token-2&v=1&sig=111111111111111111111111",
    },
  ],
  orders: new Map<string, MockOrder>(),
  order_items: [] as Record<string, unknown>[],
  payout_transfers: [] as Record<string, unknown>[],
  driver_profiles: new Map<string, Record<string, unknown>>(),
  wallets: new Map<string, { id: string; user_id: string; cached_balance_paise: number; held_balance_paise: number }>(),
  ledger: new Map<string, Record<string, unknown>>(),
  seq: 0,
};

function seedOrder(overrides: Partial<MockOrder> & { id: string; restaurant_id: string }) {
  const order: MockOrder = {
    order_code: `FD-${overrides.id.slice(-4).toUpperCase()}`,
    customer_id: CUSTOMER_ID,
    driver_id: null,
    status: "PAID_ESCROW",
    delivery_address: "MG Road, Benz Circle",
    distance_meters: 900,
    food_subtotal_paise: 15000,
    delivery_fee_paise: 2500,
    total_paise: 18100,
    delivery_otp: "4321",
    merchant_deadline_at: new Date(Date.now() + 180_000).toISOString(),
    cancel_stage: null,
    created_at: new Date().toISOString(),
    ...overrides,
  };
  state.orders.set(order.id, order);
}

function resetState() {
  state.orders.clear();
  state.order_items = [];
  state.payout_transfers = [];
  state.driver_profiles.clear();
  state.wallets.clear();
  state.ledger.clear();
  state.seq = 0;

  state.wallets.set(CUSTOMER_ID, {
    id: `w-${CUSTOMER_ID}`,
    user_id: CUSTOMER_ID,
    cached_balance_paise: 0,
    held_balance_paise: 0,
  });

  state.driver_profiles.set(DRIVER_ID, {
    user_id: DRIVER_ID,
    vehicle_number: "AP16FD1001",
    is_online: true,
    current_lat: 16.4971,
    current_lng: 80.656,
  });

  seedOrder({ id: ORDER_ACTIVE, restaurant_id: REST_1 });
  seedOrder({
    id: ORDER_EXPIRED,
    restaurant_id: REST_1,
    merchant_deadline_at: new Date(Date.now() - 60_000).toISOString(),
  });
  seedOrder({ id: ORDER_OOS, restaurant_id: REST_1 });
  seedOrder({ id: ORDER_OTHER_MERCHANT, restaurant_id: REST_2 });
  seedOrder({
    id: ORDER_CONFIRMED,
    restaurant_id: REST_1,
    status: "CONFIRMED",
    driver_id: null,
  });
  state.payout_transfers.push(
    {
      id: "pt-1",
      order_id: ORDER_ACTIVE,
      recipient_type: "RESTAURANT",
      recipient_id: REST_1,
      amount_paise: 15000,
      pg_transfer_ref: "UTR_M1",
      status: "SUCCESS",
      created_at: new Date().toISOString(),
    },
    {
      id: "pt-2",
      order_id: ORDER_OTHER_MERCHANT,
      recipient_type: "RESTAURANT",
      recipient_id: REST_2,
      amount_paise: 22000,
      pg_transfer_ref: "UTR_M2",
      status: "SUCCESS",
      created_at: new Date().toISOString(),
    }
  );
}

function projectRow(row: Record<string, unknown>, colsCsv: string) {
  if (!colsCsv || colsCsv.trim() === "*") return { ...row };
  const out: Record<string, unknown> = {};
  for (const col of colsCsv.split(",").map((c) => c.trim())) {
    out[col] = row[col];
  }
  return out;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    async rpc(fn: string, args: Record<string, unknown>) {
      const key = String(args.p_idempotency_key);
      const existing = state.ledger.get(key);
      if (existing) {
        return { data: existing, error: null };
      }

      if (fn === "release_wallet_hold_atomic") {
        const userId = String(args.p_user_id);
        const amount = Number(args.p_amount_paise);
        const w = state.wallets.get(userId) ?? {
          id: `w-${userId}`,
          user_id: userId,
          cached_balance_paise: 0,
          held_balance_paise: 0,
        };
        if (w.held_balance_paise < amount) {
          return { data: null, error: { message: "INSUFFICIENT_HELD_BALANCE" } };
        }
        w.held_balance_paise -= amount;
        w.cached_balance_paise += amount;
        state.wallets.set(userId, w);
        const row = {
          id: `led-${++state.seq}`,
          wallet_id: w.id,
          order_id: (args.p_order_id as string | null) ?? null,
          entry_type: "RELEASE",
          amount_paise: amount,
          balance_after_paise: w.cached_balance_paise,
          note: (args.p_note as string | null) ?? null,
          idempotency_key: key,
          created_at: new Date().toISOString(),
        };
        state.ledger.set(key, row);
        return { data: row, error: null };
      }

      if (fn === "credit_wallet_atomic") {
        const userId = String(args.p_user_id);
        const amount = Number(args.p_amount_paise);
        const w = state.wallets.get(userId) ?? {
          id: `w-${userId}`,
          user_id: userId,
          cached_balance_paise: 0,
          held_balance_paise: 0,
        };
        w.cached_balance_paise += amount;
        state.wallets.set(userId, w);

        const row = {
          id: `led-${++state.seq}`,
          wallet_id: w.id,
          order_id: (args.p_order_id as string | null) ?? null,
          entry_type: String(args.p_entry_type),
          amount_paise: amount,
          balance_after_paise: w.cached_balance_paise,
          note: (args.p_note as string | null) ?? null,
          idempotency_key: key,
          created_at: new Date().toISOString(),
        };
        state.ledger.set(key, row);
        return { data: row, error: null };
      }

      return { data: null, error: { message: `Unknown RPC ${fn}` } };
    },
    from(table: string) {
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      let selectedCols = "*";
      let mode: "select" | "update" | "upsert" = "select";
      let payload: Record<string, unknown> | null = null;

      const getRows = (): Record<string, unknown>[] => {
        if (table === "restaurants") return state.restaurants as Record<string, unknown>[];
        if (table === "orders") return [...state.orders.values()];
        if (table === "order_items") return state.order_items;
        if (table === "payout_transfers") return state.payout_transfers;
        if (table === "driver_profiles") return [...state.driver_profiles.values()];
        return [];
      };

      const execute = () => {
        if (mode === "upsert" && table === "driver_profiles" && payload) {
          const uid = String(payload.user_id);
          const merged = {
            ...(state.driver_profiles.get(uid) ?? {}),
            ...payload,
          };
          state.driver_profiles.set(uid, merged);
          return [projectRow(merged, selectedCols)];
        }
        const matched = getRows().filter((r) => filters.every((f) => f(r)));
        if (mode === "update" && payload) {
          return matched.map((r) => {
            Object.assign(r, payload);
            return projectRow(r, selectedCols);
          });
        }
        return matched.map((r) => projectRow(r, selectedCols));
      };

      const builder = {
        select(cols?: string) {
          if (cols) selectedCols = cols;
          return builder;
        },
        update(data: Record<string, unknown>) {
          mode = "update";
          payload = data;
          return builder;
        },
        upsert(data: Record<string, unknown>) {
          mode = "upsert";
          payload = data;
          return builder;
        },
        eq(col: string, val: unknown) {
          filters.push((r) => r[col] === val);
          return builder;
        },
        in(col: string, vals: unknown[]) {
          filters.push((r) => vals.includes(r[col]));
          return builder;
        },
        lt(col: string, val: unknown) {
          filters.push((r) => {
            const rv = r[col];
            return typeof rv === "string" && typeof val === "string" && Date.parse(rv) < Date.parse(val);
          });
          return builder;
        },
        order() {
          return builder;
        },
        limit() {
          return builder;
        },
        single: async () => ({
          data: execute()[0] ?? null,
          error: null,
        }),
        maybeSingle: async () => ({
          data: execute()[0] ?? null,
          error: null,
        }),
        then: (
          resolve: (value: { data: Record<string, unknown>[]; error: null }) => void
        ) => {
          resolve({ data: execute(), error: null });
        },
      };

      return builder;
    },
  }),
}));

import { POST as respondToOrder } from "@/app/api/merchant/orders/[id]/respond/route";
import { POST as markOrderReady } from "@/app/api/merchant/orders/[id]/ready/route";
import { GET as getMerchantOrders } from "@/app/api/merchant/orders/route";
import { GET as getMerchantQr } from "@/app/api/merchant/qr/route";
import { PATCH as updateRestaurantStatus } from "@/app/api/merchant/restaurants/[id]/status/route";
import {
  GET as getExpireUnconfirmed,
  POST as expireUnconfirmed,
} from "@/app/api/orders/expire-unconfirmed/route";
import { GET as getDriverJobs } from "@/app/api/driver/jobs/route";
import { POST as setDriverStatus } from "@/app/api/driver/status/route";

describe("merchant confirmation, auto-timeout refunds & driver dispatch feed", () => {
  beforeEach(() => {
    resetState();
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("DEV_AUTH_SECRET", "unit-test-dev-secret-1234567890");
    vi.stubEnv("CRON_SECRET", "test-cron-secret-xyz");
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("transitions valid PAID_ESCROW order to CONFIRMED on ACCEPT", async () => {
    const token = await signDevSessionToken(DEV_SEED_USERS.merchant);
    const res = await respondToOrder(
      new Request(`http://localhost:3000/api/merchant/orders/${ORDER_ACTIVE}/respond`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action: "ACCEPT" }),
      }),
      { params: Promise.resolve({ id: ORDER_ACTIVE }) }
    );

    expect(res.status).toBe(200);
    expect(state.orders.get(ORDER_ACTIVE)?.status).toBe("CONFIRMED");
  });

  it("rejects ACCEPT after deadline with 409 and auto-refunds with unified refund_free_ key", async () => {
    const token = await signDevSessionToken(DEV_SEED_USERS.merchant);
    const res = await respondToOrder(
      new Request(`http://localhost:3000/api/merchant/orders/${ORDER_EXPIRED}/respond`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action: "ACCEPT" }),
      }),
      { params: Promise.resolve({ id: ORDER_EXPIRED }) }
    );

    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe(
      "MERCHANT_DEADLINE_EXPIRED"
    );
    expect(state.orders.get(ORDER_EXPIRED)?.status).toBe("CANCELLED_FREE");
    expect(state.wallets.get(CUSTOMER_ID)?.cached_balance_paise).toBe(18100);
    expect(state.ledger.has(`refund_free_${ORDER_EXPIRED}`)).toBe(true);
  });

  it("refunds 100% under refund_free_<orderId> on merchant REJECT (Out of Stock)", async () => {
    const token = await signDevSessionToken(DEV_SEED_USERS.merchant);
    const res = await respondToOrder(
      new Request(`http://localhost:3000/api/merchant/orders/${ORDER_OOS}/respond`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action: "REJECT", reject_reason: "Sold out" }),
      }),
      { params: Promise.resolve({ id: ORDER_OOS }) }
    );

    expect(res.status).toBe(200);
    expect(state.orders.get(ORDER_OOS)?.status).toBe("CANCELLED_FREE");
    expect(state.wallets.get(CUSTOMER_ID)?.cached_balance_paise).toBe(18100);
    expect(state.ledger.has(`refund_free_${ORDER_OOS}`)).toBe(true);
  });

  it("blocks merchant from responding to another merchant's order with 403", async () => {
    const token = await signDevSessionToken(DEV_SEED_USERS.merchant);
    const res = await respondToOrder(
      new Request(
        `http://localhost:3000/api/merchant/orders/${ORDER_OTHER_MERCHANT}/respond`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ action: "ACCEPT" }),
        }
      ),
      { params: Promise.resolve({ id: ORDER_OTHER_MERCHANT }) }
    );

    expect(res.status).toBe(403);
    expect(state.orders.get(ORDER_OTHER_MERCHANT)?.status).toBe("PAID_ESCROW");
  });

  it("guards expire-unconfirmed with CRON_SECRET (when configured) and refunds idempotently", async () => {
    // Missing/wrong cron secret and no admin auth -> 401
    const unauthRes = await expireUnconfirmed(
      new Request("http://localhost:3000/api/orders/expire-unconfirmed", {
        method: "POST",
        headers: { "x-cron-secret": "wrong" },
      })
    );
    expect(unauthRes.status).toBe(401);

    // When CRON_SECRET is unset, even a blank header must fail (requires admin)
    delete process.env.CRON_SECRET;
    const unsetSecretRes = await expireUnconfirmed(
      new Request("http://localhost:3000/api/orders/expire-unconfirmed", {
        method: "POST",
        headers: { "x-cron-secret": "" },
      })
    );
    expect(unsetSecretRes.status).toBe(401);

    // Valid CRON_SECRET expires ORDER_EXPIRED and refunds 100% once
    vi.stubEnv("CRON_SECRET", "test-cron-secret-xyz");
    const run1 = await expireUnconfirmed(
      new Request("http://localhost:3000/api/orders/expire-unconfirmed", {
        method: "POST",
        headers: { "x-cron-secret": "test-cron-secret-xyz" },
      })
    );
    expect(run1.status).toBe(200);
    const data1 = (await run1.json()) as {
      expired_count: number;
      order_ids: string[];
    };
    expect(data1.expired_count).toBe(1);
    expect(data1.order_ids).toEqual([ORDER_EXPIRED]);
    expect(state.wallets.get(CUSTOMER_ID)?.cached_balance_paise).toBe(18100);
    expect(state.ledger.has(`refund_free_${ORDER_EXPIRED}`)).toBe(true);

    // Re-running is completely idempotent
    const run2 = await expireUnconfirmed(
      new Request("http://localhost:3000/api/orders/expire-unconfirmed", {
        method: "POST",
        headers: { "x-cron-secret": "test-cron-secret-xyz" },
      })
    );
    expect(run2.status).toBe(200);
    expect(((await run2.json()) as { expired_count: number }).expired_count).toBe(0);
    expect(state.wallets.get(CUSTOMER_ID)?.cached_balance_paise).toBe(18100);
  });

  it("returns only CONFIRMED jobs when online, empty when offline, and never leaks secrets", async () => {
    const token = await signDevSessionToken(DEV_SEED_USERS.driver);

    const onlineRes = await getDriverJobs(
      new Request("http://localhost:3000/api/driver/jobs", {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(onlineRes.status).toBe(200);
    const onlineData = (await onlineRes.json()) as {
      available_jobs: Array<Record<string, unknown> & { restaurant?: Record<string, unknown> }>;
    };
    expect(onlineData.available_jobs.length).toBe(1);
    expect(onlineData.available_jobs[0].id).toBe(ORDER_CONFIRMED);
    expect(onlineData.available_jobs[0].delivery_otp).toBeUndefined();
    expect(onlineData.available_jobs[0].restaurant?.qr_secret_token).toBeUndefined();

    // Offline driver gets available_jobs: [] (Safeguard #3)
    state.driver_profiles.set(DRIVER_ID, {
      user_id: DRIVER_ID,
      vehicle_number: "AP16FD1001",
      is_online: false,
    });
    const offlineRes = await getDriverJobs(
      new Request("http://localhost:3000/api/driver/jobs", {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(offlineRes.status).toBe(200);
    const offlineData = (await offlineRes.json()) as {
      available_jobs: unknown[];
    };
    expect(offlineData.available_jobs).toEqual([]);
  });

  it("blocks driver from going OFFLINE with 409 ACTIVE_ORDER_IN_PROGRESS and allows once DELIVERED", async () => {
    const token = await signDevSessionToken(DEV_SEED_USERS.driver);
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    };

    for (const activeStatus of [
      "CONFIRMED",
      "DRIVER_ASSIGNED",
      "DRIVER_AT_RESTAURANT",
      "OUT_FOR_DELIVERY",
    ]) {
      state.orders.set("d-active", {
        id: "d-active",
        order_code: "FD-ACT99",
        customer_id: CUSTOMER_ID,
        restaurant_id: REST_1,
        driver_id: DRIVER_ID,
        status: activeStatus,
        delivery_address: "MG Road",
        distance_meters: 900,
        food_subtotal_paise: 15000,
        delivery_fee_paise: 2500,
        total_paise: 17500,
        delivery_otp: "1234",
        merchant_deadline_at: null,
        cancel_stage: null,
        created_at: new Date().toISOString(),
      });

      const blocked = await setDriverStatus(
        new Request("http://localhost:3000/api/driver/status", {
          method: "POST",
          headers,
          body: JSON.stringify({ is_online: false }),
        })
      );
      expect(blocked.status).toBe(409);
      const body = (await blocked.json()) as { code: string; error: string };
      expect(body.code).toBe("ACTIVE_ORDER_IN_PROGRESS");
      expect(body.error).toContain("Complete your active delivery");
      expect(state.driver_profiles.get(DRIVER_ID)?.is_online).toBe(true);
    }

    // Once order is DELIVERED, driver is allowed to go OFFLINE cleanly
    state.orders.get("d-active")!.status = "DELIVERED";
    const allowed = await setDriverStatus(
      new Request("http://localhost:3000/api/driver/status", {
        method: "POST",
        headers,
        body: JSON.stringify({ is_online: false }),
      })
    );
    expect(allowed.status).toBe(200);
    expect(state.driver_profiles.get(DRIVER_ID)?.is_online).toBe(false);
  });

  it("enforces strict single-restaurant isolation across orders, payouts, status, and QR endpoints", async () => {
    const tokenA = await signDevSessionToken(DEV_SEED_USERS.merchant);
    const headersA = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${tokenA}`,
    };

    // 1. GET /api/merchant/orders returns ONLY Merchant A's restaurant, orders, and payouts
    const listRes = await getMerchantOrders(
      new Request("http://localhost:3000/api/merchant/orders", {
        headers: headersA,
      })
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      restaurants: Array<{ id: string }>;
      incoming: Array<{ id: string; restaurant_id: string }>;
      active: Array<{ id: string; restaurant_id: string }>;
      history: Array<{ id: string; restaurant_id: string }>;
      payouts: Array<{ recipient_id: string }>;
    };
    expect(listBody.restaurants.map((r) => r.id)).toEqual([REST_1]);
    expect(
      [...listBody.incoming, ...listBody.active, ...listBody.history].every(
        (o) => o.restaurant_id === REST_1
      )
    ).toBe(true);
    expect(
      [...listBody.incoming, ...listBody.active, ...listBody.history].some(
        (o) => o.id === ORDER_OTHER_MERCHANT
      )
    ).toBe(false);
    expect(listBody.payouts.every((p) => p.recipient_id === REST_1)).toBe(true);

    // 2. PATCH /api/merchant/restaurants/[restB]/status -> 403
    const statusRes = await updateRestaurantStatus(
      new Request(`http://localhost:3000/api/merchant/restaurants/${REST_2}/status`, {
        method: "PATCH",
        headers: headersA,
        body: JSON.stringify({ is_open: false }),
      }),
      { params: Promise.resolve({ id: REST_2 }) }
    );
    expect(statusRes.status).toBe(403);
    expect(state.restaurants[1].is_open).toBe(true);

    // 3. GET /api/merchant/qr?restaurant_id=<restB> and ?restaurantId=<restB> -> 403
    const qrSnakeRes = await getMerchantQr(
      new Request(`http://localhost:3000/api/merchant/qr?restaurant_id=${REST_2}`, {
        headers: headersA,
      })
    );
    expect(qrSnakeRes.status).toBe(403);

    const qrCamelRes = await getMerchantQr(
      new Request(`http://localhost:3000/api/merchant/qr?restaurantId=${REST_2}`, {
        headers: headersA,
      })
    );
    expect(qrCamelRes.status).toBe(403);
  });

  it("supports GET cron Bearer auth and expires abandoned CREATED (>15m) orders releasing holds", async () => {
    const STALE_CREATED = "c1111111-1111-4111-8111-111111110099";
    seedOrder({
      id: STALE_CREATED,
      restaurant_id: REST_1,
      status: "CREATED",
      wallet_used_paise: 5000,
      upi_paid_paise: 13100,
      total_paise: 18100,
      merchant_deadline_at: null,
      created_at: new Date(Date.now() - 20 * 60_000).toISOString(),
    });
    state.wallets.get(CUSTOMER_ID)!.held_balance_paise = 5000;

    const unauthGet = await getExpireUnconfirmed(
      new Request("http://localhost:3000/api/orders/expire-unconfirmed", {
        method: "GET",
      })
    );
    expect(unauthGet.status).toBe(401);

    const run = await getExpireUnconfirmed(
      new Request("http://localhost:3000/api/orders/expire-unconfirmed", {
        method: "GET",
        headers: { Authorization: "Bearer test-cron-secret-xyz" },
      })
    );
    expect(run.status).toBe(200);
    const body = (await run.json()) as {
      expired_count: number;
      order_ids: string[];
      expired_unpaid_count: number;
      expired_unpaid_order_ids: string[];
    };
    expect(body.expired_count).toBe(1);
    expect(body.order_ids).toEqual([ORDER_EXPIRED]);
    expect(body.expired_unpaid_count).toBe(1);
    expect(body.expired_unpaid_order_ids).toEqual([STALE_CREATED]);
    expect(state.orders.get(STALE_CREATED)?.status).toBe("CANCELLED_FREE");
    expect(state.orders.get(STALE_CREATED)?.cancel_stage).toBe("PAYMENT_EXPIRED");
    expect(state.wallets.get(CUSTOMER_ID)?.held_balance_paise).toBe(0);
    expect(state.wallets.get(CUSTOMER_ID)?.cached_balance_paise).toBe(18100 + 5000);
    expect(state.ledger.has(`release_exp_${STALE_CREATED}`)).toBe(true);
  });

  it("POST /api/merchant/orders/[id]/ready enforces merchant isolation and sets merchant_ready_at", async () => {
    const token = await signDevSessionToken(DEV_SEED_USERS.merchant);

    // Owned CONFIRMED order succeeds
    const okRes = await markOrderReady(
      new Request(`http://localhost:3000/api/merchant/orders/${ORDER_CONFIRMED}/ready`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }),
      { params: Promise.resolve({ id: ORDER_CONFIRMED }) }
    );
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as {
      already_ready: boolean;
      order: { merchant_ready_at: string | null };
    };
    expect(okBody.already_ready).toBe(false);
    expect(okBody.order.merchant_ready_at).toBeTruthy();
    expect(state.orders.get(ORDER_CONFIRMED)?.merchant_ready_at).toBeTruthy();

    // Idempotent second call
    const repeatRes = await markOrderReady(
      new Request(`http://localhost:3000/api/merchant/orders/${ORDER_CONFIRMED}/ready`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }),
      { params: Promise.resolve({ id: ORDER_CONFIRMED }) }
    );
    expect(repeatRes.status).toBe(200);
    expect(((await repeatRes.json()) as { already_ready: boolean }).already_ready).toBe(true);

    // Other merchant's order -> 403
    state.orders.get(ORDER_OTHER_MERCHANT)!.status = "CONFIRMED";
    const forbiddenRes = await markOrderReady(
      new Request(
        `http://localhost:3000/api/merchant/orders/${ORDER_OTHER_MERCHANT}/ready`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }
      ),
      { params: Promise.resolve({ id: ORDER_OTHER_MERCHANT }) }
    );
    expect(forbiddenRes.status).toBe(403);
  });
});
