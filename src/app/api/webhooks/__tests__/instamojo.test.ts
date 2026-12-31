import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";
import { disburseInstantPayout } from "@/lib/payments/payouts";
import {
  createEscrowCheckoutSession,
  fetchInstamojoPaymentRequestStatus,
  getPaymentProvider,
  signInstamojoWebhook,
  verifyInstamojoWebhookMac,
} from "@/lib/payments/provider";
import { resetGeocodeCache } from "@/lib/geocode-cache";
import { resetRateLimitStore } from "@/lib/rate-limit";

const CUSTOMER = DEV_SEED_USERS.customer;
const REST_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ITEM_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

interface Row extends Record<string, unknown> {
  id: string;
}

const state = {
  restaurants: new Map<string, Row>(),
  menuItems: new Map<string, Row>(),
  orders: new Map<string, Row>(),
  orderItems: [] as Row[],
  orderOtps: new Map<string, Row>(),
  topups: new Map<string, Row>(),
  wallets: new Map<
    string,
    { id: string; user_id: string; cached_balance_paise: number; held_balance_paise: number }
  >(),
  ledger: new Map<string, Row>(),
  seq: 0,
};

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

function resetState() {
  state.restaurants.clear();
  state.menuItems.clear();
  state.orders.clear();
  state.orderItems.length = 0;
  state.orderOtps.clear();
  state.topups.clear();
  state.wallets.clear();
  state.ledger.clear();
  state.seq = 0;

  state.restaurants.set(REST_ID, {
    id: REST_ID,
    name: "Sri Lakshmi Tiffin Center",
    area: "Benz Circle",
    address: "MG Road",
    lat: 16.4971,
    lng: 80.656,
    is_open: true,
    avg_prep_mins: 15,
  });

  state.menuItems.set(ITEM_ID, {
    id: ITEM_ID,
    restaurant_id: REST_ID,
    name: "Masala Dosa",
    category: "Tiffins",
    is_veg: true,
    dine_in_price_paise: 10000,
    is_available: true,
  });

  getWallet(CUSTOMER.id);
}

vi.mock("@/lib/notifications", () => ({
  dispatchMerchantNewOrderAlert: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    async rpc(fn: string, args: Record<string, unknown>) {
      const key = String(args.p_idempotency_key);
      const existing = state.ledger.get(key);
      if (existing) {
        return { data: existing, error: null };
      }

      const userId = String(args.p_user_id);
      const amount = Number(args.p_amount_paise);
      const w = getWallet(userId);

      if (fn === "credit_wallet_atomic") {
        w.cached_balance_paise += amount;
      } else if (fn === "hold_wallet_atomic") {
        if (w.cached_balance_paise < amount) {
          return { data: null, error: { message: "INSUFFICIENT_BALANCE" } };
        }
        w.cached_balance_paise -= amount;
        w.held_balance_paise += amount;
      } else if (fn === "capture_wallet_hold_atomic") {
        if (w.held_balance_paise < amount) {
          return { data: null, error: { message: "INSUFFICIENT_HELD_BALANCE" } };
        }
        w.held_balance_paise -= amount;
      } else if (fn === "release_wallet_hold_atomic") {
        if (w.held_balance_paise < amount) {
          return { data: null, error: { message: "INSUFFICIENT_HELD_BALANCE" } };
        }
        w.held_balance_paise -= amount;
        w.cached_balance_paise += amount;
      } else {
        return { data: null, error: { message: `Unhandled RPC: ${fn}` } };
      }

      const entry: Row = {
        id: `led-${++state.seq}`,
        wallet_id: w.id,
        order_id: (args.p_order_id as string | null) ?? null,
        entry_type: String(args.p_entry_type ?? fn),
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
      const filters: Array<(r: Row) => boolean> = [];
      let mode: "select" | "insert" | "update" | "upsert" = "select";
      let payload: Row | Row[] | null = null;

      const execute = (): Row[] => {
        if (table === "wallet_accounts") {
          if (mode === "upsert" && payload && !Array.isArray(payload)) {
            const w = getWallet(String(payload.user_id));
            return [{ ...w }];
          }
          const rows = [...state.wallets.values()].map((w) => ({ ...w })) as Row[];
          return rows.filter((r) => filters.every((f) => f(r)));
        }

        if (table === "order_items") {
          if (mode === "insert" && Array.isArray(payload)) {
            const inserted = payload.map((item) => ({
              ...item,
              id: `oi-${++state.seq}`,
            }));
            state.orderItems.push(...inserted);
            return inserted;
          }
          return state.orderItems.filter((r) => filters.every((f) => f(r)));
        }

        if (table === "order_delivery_otps") {
          if (mode === "insert" && payload && !Array.isArray(payload)) {
            const row: Row = { ...payload, id: String(payload.order_id) };
            state.orderOtps.set(row.id, row);
            return [row];
          }
          return [...state.orderOtps.values()].filter((r) =>
            filters.every((f) => f(r))
          );
        }

        if (table === "users") {
          const rows: Row[] = [{ ...CUSTOMER, phone_verified: true }];
          return rows.filter((r) => filters.every((f) => f(r)));
        }

        const map =
          table === "wallet_topup_orders"
            ? state.topups
            : table === "orders"
              ? state.orders
              : table === "restaurants"
                ? state.restaurants
                : table === "menu_items"
                  ? state.menuItems
                  : null;
        if (!map) throw new Error(`Unexpected table: ${table}`);

        if (mode === "insert" && payload && !Array.isArray(payload)) {
          const row: Row = { ...payload };
          map.set(row.id, row);
          return [{ ...row }];
        }
        const matched = [...map.values()].filter((r) =>
          filters.every((f) => f(r))
        );
        if (mode === "update" && payload && !Array.isArray(payload)) {
          return matched.map((r) => {
            Object.assign(r, payload);
            return { ...r };
          });
        }
        return matched.map((r) => ({ ...r }));
      };

      const builder = {
        select() {
          return builder;
        },
        insert(data: Row | Row[]) {
          mode = "insert";
          payload = data;
          return builder;
        },
        upsert(data: Row) {
          mode = "upsert";
          payload = data;
          return builder;
        },
        update(data: Record<string, unknown>) {
          mode = "update";
          payload = data as Row;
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
        maybeSingle: async () => ({
          data: execute()[0] ?? null,
          error: null,
        }),
        single: async () => ({
          data: execute()[0] ?? null,
          error: null,
        }),
        then(onF?: (v: { data: Row[]; error: null }) => unknown) {
          return Promise.resolve({ data: execute(), error: null }).then(onF);
        },
      };
      return builder;
    },
  }),
}));

import { POST as createOrder } from "@/app/api/orders/create/route";
import { POST as createTopup } from "@/app/api/wallet/topup/create/route";
import { POST as verifyTopup } from "@/app/api/wallet/topup/verify/route";
import { POST as instamojoWebhook } from "@/app/api/webhooks/instamojo/route";

function buildSignedForm(fields: Record<string, string>): string {
  const mac = signInstamojoWebhook(fields);
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) {
    params.set(k, v);
  }
  params.set("mac", mac);
  return params.toString();
}

describe("Instamojo v1.1 Payment Provider & Webhook Suite", () => {
  const fetchSpy = vi.spyOn(globalThis, "fetch");

  beforeEach(() => {
    resetRateLimitStore();
    resetGeocodeCache();
    resetState();
    fetchSpy.mockReset();
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("DEV_AUTH_SECRET", "instamojo-test-dev-secret-12345678");
    vi.stubEnv("ENABLE_WALLET_TOPUP", "true");
    vi.stubEnv("PAYMENT_MODE", "live");
    vi.stubEnv("PAYMENT_GATEWAY", "instamojo");
    vi.stubEnv("PAYMENT_PROVIDER", "instamojo");
    vi.stubEnv("INSTAMOJO_API_KEY", "test_imojo_api_key");
    vi.stubEnv("INSTAMOJO_AUTH_TOKEN", "test_imojo_auth_token");
    vi.stubEnv("INSTAMOJO_SALT", "test_imojo_salt_secret");
    vi.stubEnv("PLATFORM_FEE_PAISE", "0");
    vi.stubEnv("PILOT_CENTER_LAT", "16.4971");
    vi.stubEnv("PILOT_CENTER_LNG", "80.6560");
    vi.stubEnv("PILOT_RADIUS_KM", "2.5");
    delete process.env.CASHFREE_APP_ID;
    delete process.env.CASHFREE_SECRET_KEY;
    delete process.env.CASHFREE_PAYOUT_CLIENT_ID;
    delete process.env.CASHFREE_PAYOUT_CLIENT_SECRET;
    delete process.env.PAYOUT_MODE;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function customerHeaders() {
    const token = await signDevSessionToken(CUSTOMER);
    return {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    };
  }

  it("verifies HMAC-SHA1 MAC and rejects tampered or malformed-length MACs safely", () => {
    const fields = {
      payment_id: "MOJO1234567890",
      payment_request_id: "pr_abc123",
      status: "Credit",
      amount: "189.00",
      currency: "INR",
      Buyer_Name: "Test Buyer",
    };

    const form = buildSignedForm(fields);
    expect(verifyInstamojoWebhookMac(form)).toBe(true);

    const tampered = form.replace("amount=189.00", "amount=1.00");
    expect(verifyInstamojoWebhookMac(tampered)).toBe(false);

    const shortMac = new URLSearchParams(fields);
    shortMac.set("mac", "deadbeef");
    expect(verifyInstamojoWebhookMac(shortMac.toString())).toBe(false);

    const nonHex = new URLSearchParams(fields);
    nonHex.set("mac", "not-a-hex-mac!");
    expect(verifyInstamojoWebhookMac(nonHex.toString())).toBe(false);
  });

  it("selects instamojo when PAYMENT_GATEWAY=instamojo and defaults to payu when unset", async () => {
    expect(getPaymentProvider()).toBe("instamojo");
    vi.stubEnv("PAYMENT_GATEWAY", "");
    vi.stubEnv("PAYMENT_PROVIDER", "");
    expect(getPaymentProvider()).toBe("payu");
    vi.stubEnv("PAYMENT_GATEWAY", "instamojo");
    vi.stubEnv("PAYMENT_PROVIDER", "instamojo");

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          payment_request: {
            id: "pr_imojo_999",
            longurl: "https://www.instamojo.com/@fooddirect/pr_imojo_999",
            status: "Pending",
          },
        }),
        { status: 201 }
      )
    );

    const session = await createEscrowCheckoutSession({
      orderId: "11111111-1111-4111-8111-111111111111",
      orderCode: "FD-ABCDEF",
      amountPaise: 18950,
      customerId: CUSTOMER.id,
      customerPhone: "+919000000002",
      customerName: "Test Customer",
      returnUrl: "https://food-direct-rosy.vercel.app/app?payment_order_id=1",
      notifyUrl: "https://food-direct-rosy.vercel.app/api/webhooks/instamojo",
    });

    expect(session.provider).toBe("instamojo");
    expect(session.payment_session_id).toBe("pr_imojo_999");
    expect(session.payment_url).toBe(
      "https://www.instamojo.com/@fooddirect/pr_imojo_999"
    );

    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("https://www.instamojo.com/api/1.1/payment-requests/");
    expect((init?.headers as Record<string, string>)["X-Api-Key"]).toBe(
      "test_imojo_api_key"
    );
    expect((init?.headers as Record<string, string>)["X-Auth-Token"]).toBe(
      "test_imojo_auth_token"
    );
    const sent = new URLSearchParams(String(init?.body));
    expect(sent.get("amount")).toBe("189.50");
    expect(sent.get("purpose")!.length).toBeLessThanOrEqual(30);
    expect(sent.get("phone")).toBe("9000000002");
    expect(sent.get("allow_repeated_payments")).toBe("False");
  });

  it("normalizes Instamojo payment request status response", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          payment_request: {
            id: "pr_status_1",
            amount: "250.00",
            status: "Completed",
            payments: [
              {
                payment_id: "MOJO777",
                status: "Credit",
                currency: "INR",
                amount: "250.00",
              },
            ],
          },
        }),
        { status: 200 }
      )
    );

    const res = await fetchInstamojoPaymentRequestStatus("pr_status_1");
    expect(res.order_status).toBe("PAID");
    expect(res.order_amount_paise).toBe(25000);
    expect(res.order_currency).toBe("INR");
    expect(res.cf_order_id).toBe("MOJO777");
  });

  it("credits wallet top-up EXACTLY ONCE across webhook and verify endpoint", async () => {
    fetchSpy
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            payment_request: {
              id: "pr_topup_001",
              longurl: "https://www.instamojo.com/@fooddirect/pr_topup_001",
              status: "Pending",
            },
          }),
          { status: 201 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            payment_request: {
              id: "pr_topup_001",
              amount: "500.00",
              status: "Completed",
              payments: [
                {
                  payment_id: "MOJO_TOPUP_1",
                  status: "Credit",
                  currency: "INR",
                  amount: "500.00",
                },
              ],
            },
          }),
          { status: 200 }
        )
      );

    const createRes = await createTopup(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/topup/create", {
        method: "POST",
        headers: await customerHeaders(),
        body: JSON.stringify({ amount_paise: 50000 }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    expect(created.provider).toBe("instamojo");
    expect(created.payment_url).toContain("instamojo.com");

    // Forged MAC -> 401
    const badRes = await instamojoWebhook(
      new Request("https://food-direct-rosy.vercel.app/api/webhooks/instamojo", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "payment_request_id=pr_topup_001&status=Credit&amount=500.00&mac=0000",
      })
    );
    expect(badRes.status).toBe(401);
    expect(getWallet(CUSTOMER.id).cached_balance_paise).toBe(0);

    // Amount mismatch -> 400
    const mismatchForm = buildSignedForm({
      payment_request_id: "pr_topup_001",
      payment_id: "MOJO_BAD",
      status: "Credit",
      amount: "100.00",
      currency: "INR",
    });
    const mismatchRes = await instamojoWebhook(
      new Request("https://food-direct-rosy.vercel.app/api/webhooks/instamojo", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: mismatchForm,
      })
    );
    expect(mismatchRes.status).toBe(400);
    expect(getWallet(CUSTOMER.id).cached_balance_paise).toBe(0);

    // Valid Credit webhook -> 200 & credits ₹500
    const validForm = buildSignedForm({
      payment_request_id: "pr_topup_001",
      payment_id: "MOJO_TOPUP_1",
      status: "Credit",
      amount: "500.00",
      currency: "INR",
    });
    const whRes = await instamojoWebhook(
      new Request("https://food-direct-rosy.vercel.app/api/webhooks/instamojo", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: validForm,
      })
    );
    expect(whRes.status).toBe(200);
    expect(getWallet(CUSTOMER.id).cached_balance_paise).toBe(50000);

    // Duplicate webhook -> idempotent
    const dupRes = await instamojoWebhook(
      new Request("https://food-direct-rosy.vercel.app/api/webhooks/instamojo", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: validForm,
      })
    );
    expect(dupRes.status).toBe(200);
    expect(getWallet(CUSTOMER.id).cached_balance_paise).toBe(50000);

    // Verify endpoint also shares cf_topup_<id> -> still 50000
    const verifyRes = await verifyTopup(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/topup/verify", {
        method: "POST",
        headers: await customerHeaders(),
        body: JSON.stringify({ topup_order_id: created.topup_order_id }),
      })
    );
    expect(verifyRes.status).toBe(200);
    expect((await verifyRes.json()).credited).toBe(true);
    expect(getWallet(CUSTOMER.id).cached_balance_paise).toBe(50000);
    expect(state.ledger.size).toBe(1);
  });

  it("handles hybrid order Credit (captures hold -> PAID_ESCROW) and Failed (releases hold -> CANCELLED_FREE)", async () => {
    const w = getWallet(CUSTOMER.id);
    w.cached_balance_paise = 5000;

    // 1. Order that succeeds via Instamojo Credit webhook
    fetchSpy.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("nominatim.openstreetmap.org/reverse")) {
        return new Response(
          JSON.stringify({
            display_name: "MG Road, Benz Circle, Vijayawada, 520010",
            address: { city: "Vijayawada", postcode: "520010" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("nominatim.openstreetmap.org/search")) {
        return new Response(
          JSON.stringify([
            {
              lat: "16.4971",
              lon: "80.656",
              display_name: "MG Road, Benz Circle, Vijayawada, 520010",
              address: { city: "Vijayawada", postcode: "520010" },
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          success: true,
          payment_request: {
            id: "pr_order_ok",
            longurl: "https://www.instamojo.com/@fooddirect/pr_order_ok",
            status: "Pending",
          },
        }),
        { status: 201 }
      );
    });

    const okOrderRes = await createOrder(
      new Request("https://food-direct-rosy.vercel.app/api/orders/create", {
        method: "POST",
        headers: await customerHeaders(),
        body: JSON.stringify({
          restaurant_id: REST_ID,
          items: [{ menu_item_id: ITEM_ID, qty: 1 }],
          delivery_address: "MG Road, Benz Circle, Vijayawada",
          house_flat_no: "Flat 302",
          building_street: "Sri Sai Residency, MG Road",
          landmark: "Opposite Joyalukkas",
          area_locality: "Benz Circle",
          city: "Vijayawada",
          pincode: "520010",
          delivery_lat: 16.4971,
          delivery_lng: 80.656,
          location_source: "GPS",
          use_wallet: true,
        }),
      })
    );
    expect(okOrderRes.status).toBe(201);
    const okJson = await okOrderRes.json();
    expect(okJson.payment.provider).toBe("instamojo");
    expect(w.held_balance_paise).toBe(5000);
    expect(w.cached_balance_paise).toBe(0);

    const upiPaise = okJson.order.upi_paid_paise as number;
    const upiRupees = `${Math.floor(upiPaise / 100)}.${String(upiPaise % 100).padStart(2, "0")}`;

    const okWebhook = await instamojoWebhook(
      new Request("https://food-direct-rosy.vercel.app/api/webhooks/instamojo", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: buildSignedForm({
          payment_request_id: "pr_order_ok",
          payment_id: "MOJO_ORD_1",
          status: "Credit",
          amount: upiRupees,
          currency: "INR",
        }),
      })
    );
    expect(okWebhook.status).toBe(200);
    expect(state.orders.get(okJson.order.id)?.status).toBe("PAID_ESCROW");
    expect(w.held_balance_paise).toBe(0);
    expect(w.cached_balance_paise).toBe(0);

    // 2. Order that fails via Instamojo Failed webhook -> releases wallet hold
    w.cached_balance_paise = 3000;
    fetchSpy.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("nominatim.openstreetmap.org/reverse")) {
        return new Response(
          JSON.stringify({
            display_name: "MG Road, Benz Circle, Vijayawada, 520010",
            address: { city: "Vijayawada", postcode: "520010" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("nominatim.openstreetmap.org/search")) {
        return new Response(
          JSON.stringify([
            {
              lat: "16.4971",
              lon: "80.656",
              display_name: "MG Road, Benz Circle, Vijayawada, 520010",
              address: { city: "Vijayawada", postcode: "520010" },
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          success: true,
          payment_request: {
            id: "pr_order_fail",
            longurl: "https://www.instamojo.com/@fooddirect/pr_order_fail",
            status: "Pending",
          },
        }),
        { status: 201 }
      );
    });

    const failOrderRes = await createOrder(
      new Request("https://food-direct-rosy.vercel.app/api/orders/create", {
        method: "POST",
        headers: await customerHeaders(),
        body: JSON.stringify({
          restaurant_id: REST_ID,
          items: [{ menu_item_id: ITEM_ID, qty: 1 }],
          delivery_address: "MG Road, Benz Circle, Vijayawada",
          house_flat_no: "Flat 302",
          building_street: "Sri Sai Residency, MG Road",
          landmark: "Opposite Joyalukkas",
          area_locality: "Benz Circle",
          city: "Vijayawada",
          pincode: "520010",
          delivery_lat: 16.4971,
          delivery_lng: 80.656,
          location_source: "GPS",
          use_wallet: true,
        }),
      })
    );
    expect(failOrderRes.status).toBe(201);
    const failJson = await failOrderRes.json();
    expect(w.held_balance_paise).toBe(3000);
    expect(w.cached_balance_paise).toBe(0);

    const failWebhook = await instamojoWebhook(
      new Request("https://food-direct-rosy.vercel.app/api/webhooks/instamojo", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: buildSignedForm({
          payment_request_id: "pr_order_fail",
          payment_id: "MOJO_ORD_FAIL",
          status: "Failed",
          amount: "100.00",
          currency: "INR",
        }),
      })
    );
    expect(failWebhook.status).toBe(200);
    expect(state.orders.get(failJson.order.id)?.status).toBe("CANCELLED_FREE");
    expect(w.held_balance_paise).toBe(0);
    expect(w.cached_balance_paise).toBe(3000);
  });

  it("uses manual payout queue message referencing /admin/finance", async () => {
    const res = await disburseInstantPayout({
      beneficiaryId: "ben_test_1",
      amountPaise: 15000,
      idempotencyKey: "payout_11111111111141118111111111111111",
      orderCode: "FD-TEST",
      restaurantName: "Test Kitchen",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe("RETRY");
      expect(res.error).toContain("Manual payout mode active");
      expect(res.error).toContain("/admin/finance");
    }
  });
});
