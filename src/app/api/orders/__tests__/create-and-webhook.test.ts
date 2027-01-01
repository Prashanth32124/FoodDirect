import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";
import { resetGeocodeCache } from "@/lib/geocode-cache";
import { paiseToRupees } from "@/lib/money";
import { signWebhookPayload } from "@/lib/payments/provider";
import { resetRateLimitStore } from "@/lib/rate-limit";

const REST_ID = "a1111111-1111-4111-8111-111111111101";
const ITEM_ID = "b1111111-1111-4111-8111-111111110101";
const CUSTOMER_ID = DEV_SEED_USERS.customer.id;

interface StoreOrder extends Record<string, unknown> {
  id: string;
  customer_id: string;
  status: string;
  wallet_used_paise: number;
  upi_paid_paise: number;
  total_paise: number;
  cancel_stage: string | null;
}

const state = {
  restaurants: [
    {
      id: REST_ID,
      name: "Sri Lakshmi Tiffin Center",
      area: "Benz Circle",
      lat: 16.4971,
      lng: 80.656,
      is_open: true,
      avg_prep_mins: 15,
    },
  ],
  menu_items: [
    {
      id: ITEM_ID,
      restaurant_id: REST_ID,
      name: "Masala Dosa",
      category: "Tiffins",
      is_veg: true,
      dine_in_price_paise: 10000, // ₹100.00
      is_available: true,
    },
  ],
  orders: new Map<string, StoreOrder>(),
  order_delivery_otps: new Map<string, Record<string, unknown>>(),
  order_items: [] as Record<string, unknown>[],
  wallets: new Map<string, { id: string; user_id: string; cached_balance_paise: number; held_balance_paise: number }>(),
  ledger: new Map<string, Record<string, unknown>>(),
  seq: 0,
};

function resetState(customerCachedPaise = 0) {
  state.orders.clear();
  state.order_delivery_otps.clear();
  state.order_items = [];
  state.wallets.clear();
  state.ledger.clear();
  state.seq = 0;
  state.wallets.set(CUSTOMER_ID, {
    id: `w-${CUSTOMER_ID}`,
    user_id: CUSTOMER_ID,
    cached_balance_paise: customerCachedPaise,
    held_balance_paise: 0,
  });
}

function getWallet(userId: string) {
  let w = state.wallets.get(userId);
  if (!w) {
    w = {
      id: `w-${userId}`,
      user_id: userId,
      cached_balance_paise: 0,
      held_balance_paise: 0,
    };
    state.wallets.set(userId, w);
  }
  return w;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    async rpc(fn: string, args: Record<string, unknown>) {
      const userId = String(args.p_user_id);
      const amount = Number(args.p_amount_paise);
      const key = String(args.p_idempotency_key);
      const w = getWallet(userId);

      const existing = state.ledger.get(key);
      if (existing) {
        return { data: existing, error: null };
      }

      if (fn === "hold_wallet_atomic") {
        if (w.cached_balance_paise < amount) {
          return {
            data: null,
            error: { message: "INSUFFICIENT_WALLET_BALANCE" },
          };
        }
        w.cached_balance_paise -= amount;
        w.held_balance_paise += amount;
      } else if (fn === "release_wallet_hold_atomic") {
        if (w.held_balance_paise < amount) {
          return {
            data: null,
            error: { message: "INSUFFICIENT_HELD_BALANCE" },
          };
        }
        w.held_balance_paise -= amount;
        w.cached_balance_paise += amount;
      } else if (fn === "capture_wallet_hold_atomic") {
        if (w.held_balance_paise < amount) {
          return {
            data: null,
            error: { message: "INSUFFICIENT_HELD_BALANCE" },
          };
        }
        w.held_balance_paise -= amount;
      } else if (fn === "credit_wallet_atomic") {
        w.cached_balance_paise += amount;
      }

      const entry = {
        id: `led-${++state.seq}`,
        wallet_id: w.id,
        order_id: (args.p_order_id as string | null) ?? null,
        entry_type: fn === "hold_wallet_atomic" ? "HOLD" : fn === "release_wallet_hold_atomic" ? "RELEASE" : fn === "capture_wallet_hold_atomic" ? "DEBIT" : String(args.p_entry_type),
        amount_paise: amount,
        balance_after_paise: w.cached_balance_paise,
        note: (args.p_note as string | null) ?? null,
        idempotency_key: key,
        created_at: new Date().toISOString(),
      };
      state.ledger.set(key, entry);
      return { data: entry, error: null };
    },
    from(table: string) {
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      let mode: "select" | "insert" | "update" | "upsert" = "select";
      let payload: Record<string, unknown> | Record<string, unknown>[] | null = null;
      let ignoreDup = false;

      const getRows = (): Record<string, unknown>[] => {
        if (table === "restaurants") return state.restaurants as Record<string, unknown>[];
        if (table === "menu_items") return state.menu_items as Record<string, unknown>[];
        if (table === "orders") return [...state.orders.values()];
        if (table === "order_delivery_otps") return [...state.order_delivery_otps.values()];
        if (table === "order_items") return state.order_items;
        if (table === "wallet_accounts") return [...state.wallets.values()];
        if (table === "wallet_ledger") return [...state.ledger.values()];
        return [];
      };

      const execute = () => {
        if (mode === "insert") {
          const items = Array.isArray(payload) ? payload : payload ? [payload] : [];
          if (table === "orders") {
            for (const item of items) {
              state.orders.set(String(item.id), item as StoreOrder);
            }
          } else if (table === "order_delivery_otps") {
            for (const item of items) {
              state.order_delivery_otps.set(String(item.order_id), item);
            }
          } else if (table === "order_items") {
            state.order_items.push(...items);
          }
          return items;
        }
        if (mode === "upsert") {
          const item = (payload ?? {}) as Record<string, unknown>;
          if (table === "wallet_accounts") {
            const uid = String(item.user_id);
            if (!ignoreDup || !state.wallets.has(uid)) {
              getWallet(uid);
            }
            return [getWallet(uid)];
          }
          return [];
        }
        const matched = getRows().filter((r) => filters.every((f) => f(r)));
        if (mode === "update") {
          const patch = (payload ?? {}) as Record<string, unknown>;
          return matched.map((r) => {
            Object.assign(r, patch);
            return r;
          });
        }
        return matched;
      };

      const builder = {
        select() {
          return builder;
        },
        insert(data: Record<string, unknown> | Record<string, unknown>[]) {
          mode = "insert";
          payload = data;
          return builder;
        },
        update(data: Record<string, unknown>) {
          mode = "update";
          payload = data;
          return builder;
        },
        upsert(
          data: Record<string, unknown>,
          opts?: { ignoreDuplicates?: boolean }
        ) {
          mode = "upsert";
          payload = data;
          ignoreDup = Boolean(opts?.ignoreDuplicates);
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

import { POST as createOrder } from "@/app/api/orders/create/route";
import { POST as cashfreeWebhook } from "@/app/api/webhooks/cashfree/route";

async function createCustomerOrder(
  useWallet: boolean,
  qty = 2,
  clientIdempotencyKey?: string
) {
  const token = await signDevSessionToken(DEV_SEED_USERS.customer);
  const res = await createOrder(
    new Request("http://localhost:3000/api/orders/create", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        restaurant_id: REST_ID,
        items: [{ menu_item_id: ITEM_ID, qty }],
        delivery_address: "MG Road, Benz Circle, Vijayawada",
        house_flat_no: "Flat 302",
        building_street: "Sri Sai Residency, MG Road",
        landmark: "Opposite Joyalukkas",
        area_locality: "Benz Circle",
        city: "Vijayawada",
        pincode: "520010",
        delivery_lat: 16.4975,
        delivery_lng: 80.656,
        delivery_accuracy_m: 12,
        location_source: "GPS",
        use_wallet: useWallet,
        ...(clientIdempotencyKey
          ? { client_idempotency_key: clientIdempotencyKey }
          : {}),
      }),
    })
  );
  return {
    status: res.status,
    data: (await res.json()) as {
      order: StoreOrder;
      idempotent?: boolean;
      payment: {
        required: boolean;
        mode?: string;
        upi_payable_paise?: number;
      };
    },
  };
}

async function sendSignedWebhook(
  orderId: string,
  eventType: "PAYMENT_SUCCESS_WEBHOOK" | "PAYMENT_FAILED_WEBHOOK",
  amountPaise: number,
  signatureOverride?: string,
  currency?: string
) {
  const amountStr = paiseToRupees(amountPaise);
  const rawBody = JSON.stringify({
    type: eventType,
    data: {
      order: {
        order_id: orderId,
        order_amount: amountStr,
        ...(currency ? { order_currency: currency } : {}),
      },
      payment: {
        payment_amount: amountStr,
        ...(currency ? { payment_currency: currency } : {}),
      },
    },
  });
  const timestamp = String(Date.now());
  const signature = signatureOverride ?? signWebhookPayload(rawBody, timestamp);

  return cashfreeWebhook(
    new Request("http://localhost:3000/api/webhooks/cashfree", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-webhook-timestamp": timestamp,
        "x-webhook-signature": signature,
      },
      body: rawBody,
    })
  );
}

describe("order creation, hybrid wallet split & Cashfree webhook flows", () => {
  beforeEach(() => {
    resetRateLimitStore();
    resetGeocodeCache();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("nominatim.openstreetmap.org/reverse")) {
        return new Response(
          JSON.stringify({
            display_name: "MG Road, Benz Circle, Vijayawada, Andhra Pradesh, 520010",
            address: {
              road: "MG Road",
              neighbourhood: "Benz Circle",
              city: "Vijayawada",
              state: "Andhra Pradesh",
              postcode: "520010",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("nominatim.openstreetmap.org/search")) {
        return new Response(
          JSON.stringify([
            {
              lat: "16.4976",
              lon: "80.6561",
              display_name: "MG Road, Benz Circle, Vijayawada, 520010",
              address: { city: "Vijayawada", postcode: "520010" },
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("not mocked", { status: 503 });
    });
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("DEV_AUTH_SECRET", "unit-test-dev-secret-1234567890");
    vi.stubEnv("PAYMENT_MODE", "mock");
    vi.stubEnv("CASHFREE_WEBHOOK_SECRET", "test-cashfree-webhook-secret-987654");
    vi.stubEnv("PILOT_CENTER_LAT", "16.4971");
    vi.stubEnv("PILOT_CENTER_LNG", "80.6560");
    vi.stubEnv("PILOT_RADIUS_KM", "2.5");
    delete process.env.GOOGLE_MAPS_API_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("handles 100% UPI checkout + valid success webhook -> PAID_ESCROW", async () => {
    resetState(0);
    // 2 * 10500 (10000 base + 500 GST) = 21000 food + 3150 (3000 base + 150 GST) del + 0 plat = 24150
    const created = await createCustomerOrder(false, 2);
    expect(created.status).toBe(201);
    expect(created.data.order.status).toBe("CREATED");
    expect(created.data.order.food_base_paise).toBe(20000);
    expect(created.data.order.food_gst_paise).toBe(1000);
    expect(created.data.order.delivery_base_paise).toBe(3000);
    expect(created.data.order.delivery_gst_paise).toBe(150);
    expect(created.data.order.total_paise).toBe(24150);
    expect(created.data.order.upi_paid_paise).toBe(24150);
    expect(created.data.payment.required).toBe(true);

    const hookRes = await sendSignedWebhook(
      created.data.order.id,
      "PAYMENT_SUCCESS_WEBHOOK",
      24150
    );
    expect(hookRes.status).toBe(200);
    expect(state.orders.get(created.data.order.id)?.status).toBe("PAID_ESCROW");
  });

  it("handles hybrid wallet + UPI split: hold on create -> capture on success webhook", async () => {
    resetState(10000); // ₹100.00 wallet
    const created = await createCustomerOrder(true, 2); // total ₹241.50 => wallet 10000, UPI 14150
    expect(created.status).toBe(201);
    expect(created.data.order.wallet_used_paise).toBe(10000);
    expect(created.data.order.upi_paid_paise).toBe(14150);
    expect(getWallet(CUSTOMER_ID).cached_balance_paise).toBe(0);
    expect(getWallet(CUSTOMER_ID).held_balance_paise).toBe(10000);

    const hookRes = await sendSignedWebhook(
      created.data.order.id,
      "PAYMENT_SUCCESS_WEBHOOK",
      14150
    );
    expect(hookRes.status).toBe(200);
    expect(state.orders.get(created.data.order.id)?.status).toBe("PAID_ESCROW");
    expect(getWallet(CUSTOMER_ID).cached_balance_paise).toBe(0);
    expect(getWallet(CUSTOMER_ID).held_balance_paise).toBe(0);
  });

  it("releases held wallet credits cleanly on PAYMENT_FAILED_WEBHOOK", async () => {
    resetState(10000);
    const created = await createCustomerOrder(true, 2);
    expect(getWallet(CUSTOMER_ID).cached_balance_paise).toBe(0);
    expect(getWallet(CUSTOMER_ID).held_balance_paise).toBe(10000);

    const failRes = await sendSignedWebhook(
      created.data.order.id,
      "PAYMENT_FAILED_WEBHOOK",
      14150
    );
    expect(failRes.status).toBe(200);
    expect(state.orders.get(created.data.order.id)?.status).toBe("CANCELLED_FREE");
    expect(getWallet(CUSTOMER_ID).cached_balance_paise).toBe(10000);
    expect(getWallet(CUSTOMER_ID).held_balance_paise).toBe(0);
  });

  it("settles 100% wallet checkout immediately with zero UPI session", async () => {
    resetState(50000); // ₹500.00 wallet covers ₹241.50
    const created = await createCustomerOrder(true, 2);
    expect(created.status).toBe(201);
    expect(created.data.payment.required).toBe(false);
    expect(created.data.order.status).toBe("PAID_ESCROW");
    expect(getWallet(CUSTOMER_ID).cached_balance_paise).toBe(25850);
    expect(getWallet(CUSTOMER_ID).held_balance_paise).toBe(0);
  });

  it("rejects forged webhook signatures with 401 and zero DB mutation", async () => {
    resetState(10000);
    const created = await createCustomerOrder(true, 2);

    const forgedRes = await sendSignedWebhook(
      created.data.order.id,
      "PAYMENT_SUCCESS_WEBHOOK",
      14150,
      "forged-invalid-signature"
    );
    expect(forgedRes.status).toBe(401);
    expect(state.orders.get(created.data.order.id)?.status).toBe("CREATED");
    expect(getWallet(CUSTOMER_ID).held_balance_paise).toBe(10000);
  });

  it("rejects mismatched webhook payment amount with 400 and zero capture (Guard #2)", async () => {
    resetState(10000);
    const created = await createCustomerOrder(true, 2); // expects 14150 paise UPI

    const mismatchRes = await sendSignedWebhook(
      created.data.order.id,
      "PAYMENT_SUCCESS_WEBHOOK",
      100 // ₹1.00 instead of ₹141.50!
    );
    expect(mismatchRes.status).toBe(400);
    expect(((await mismatchRes.json()) as { code: string }).code).toBe(
      "AMOUNT_MISMATCH"
    );
    expect(state.orders.get(created.data.order.id)?.status).toBe("CREATED");
    expect(getWallet(CUSTOMER_ID).held_balance_paise).toBe(10000);
  });

  it("handles duplicate success webhooks idempotently and crash-heals stuck holds (Guard #3)", async () => {
    resetState(10000);
    const created = await createCustomerOrder(true, 2);

    // Simulate a prior crash where order moved to PAID_ESCROW before capture ran
    const existing = state.orders.get(created.data.order.id)!;
    existing.status = "PAID_ESCROW";
    expect(getWallet(CUSTOMER_ID).held_balance_paise).toBe(10000);

    const retry1 = await sendSignedWebhook(
      created.data.order.id,
      "PAYMENT_SUCCESS_WEBHOOK",
      14150
    );
    expect(retry1.status).toBe(200);
    expect(((await retry1.json()) as { idempotent: boolean }).idempotent).toBe(
      true
    );
    expect(getWallet(CUSTOMER_ID).held_balance_paise).toBe(0);

    const ledgerSizeAfterFirstCapture = state.ledger.size;
    const retry2 = await sendSignedWebhook(
      created.data.order.id,
      "PAYMENT_SUCCESS_WEBHOOK",
      14150
    );
    expect(retry2.status).toBe(200);
    expect(state.ledger.size).toBe(ledgerSizeAfterFirstCapture);
  });

  it("returns the same order on duplicate client_idempotency_key without double-debiting", async () => {
    resetState(50000); // ₹500.00 wallet covers ₹241.50
    const key = "ord_test_idem_abc123";

    const first = await createCustomerOrder(true, 2, key);
    expect(first.status).toBe(201);
    expect(first.data.idempotent).toBeUndefined();
    expect(first.data.order.status).toBe("PAID_ESCROW");
    expect(state.orders.size).toBe(1);
    expect(getWallet(CUSTOMER_ID).cached_balance_paise).toBe(25850);

    const second = await createCustomerOrder(true, 2, key);
    expect(second.status).toBe(200);
    expect(second.data.idempotent).toBe(true);
    expect(second.data.order.id).toBe(first.data.order.id);
    expect(state.orders.size).toBe(1);
    expect(getWallet(CUSTOMER_ID).cached_balance_paise).toBe(25850);
    expect(getWallet(CUSTOMER_ID).held_balance_paise).toBe(0);
  });

  it("credits upi_paid_paise idempotently when PAYMENT_SUCCESS_WEBHOOK arrives on CANCELLED_FREE", async () => {
    resetState(10000); // ₹100.00 wallet
    const created = await createCustomerOrder(true, 2); // total 24150 => wallet 10000, UPI 14150
    const orderId = created.data.order.id;

    // Simulate customer cancelling pre-pay (wallet hold released) before late UPI webhook arrives
    const order = state.orders.get(orderId)!;
    order.status = "CANCELLED_FREE";
    order.cancel_stage = "CUSTOMER_STAGE_1_PRE_PAY";
    getWallet(CUSTOMER_ID).held_balance_paise = 0;
    getWallet(CUSTOMER_ID).cached_balance_paise = 10000;

    const late1 = await sendSignedWebhook(orderId, "PAYMENT_SUCCESS_WEBHOOK", 14150);
    expect(late1.status).toBe(200);
    const body1 = (await late1.json()) as { late_payment_refunded_paise: number };
    expect(body1.late_payment_refunded_paise).toBe(14150);
    expect(order.cancel_stage).toBe("LATE_PAYMENT_REFUNDED");
    expect(getWallet(CUSTOMER_ID).cached_balance_paise).toBe(10000 + 14150);
    expect(state.ledger.has(`late_pay_refund_${orderId}`)).toBe(true);

    // Duplicate late webhook must NOT double-credit
    const late2 = await sendSignedWebhook(orderId, "PAYMENT_SUCCESS_WEBHOOK", 14150);
    expect(late2.status).toBe(200);
    expect(getWallet(CUSTOMER_ID).cached_balance_paise).toBe(10000 + 14150);
  });

  it("rejects non-INR webhook currency with 400 CURRENCY_MISMATCH", async () => {
    resetState(0);
    const created = await createCustomerOrder(false, 2);
    const usdRes = await sendSignedWebhook(
      created.data.order.id,
      "PAYMENT_SUCCESS_WEBHOOK",
      24150,
      undefined,
      "USD"
    );
    expect(usdRes.status).toBe(400);
    expect(((await usdRes.json()) as { code: string }).code).toBe(
      "CURRENCY_MISMATCH"
    );
    expect(state.orders.get(created.data.order.id)?.status).toBe("CREATED");
  });

  it("persists and returns pg_payment_session_id on idempotent CREATED order retry", async () => {
    resetState(0);
    const key = "ord_sess_reuse_123";
    const first = await createCustomerOrder(false, 2, key);
    expect(first.status).toBe(201);
    const order = state.orders.get(first.data.order.id)!;
    order.pg_payment_session_id = "cf_session_persisted_999";

    const second = await createCustomerOrder(false, 2, key);
    expect(second.status).toBe(200);
    expect(second.data.idempotent).toBe(true);
    expect(
      (second.data.payment as { payment_session_id?: string | null })
        .payment_session_id
    ).toBe("cf_session_persisted_999");
  });
});
