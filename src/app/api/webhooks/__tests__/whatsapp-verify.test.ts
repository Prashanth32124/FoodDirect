import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signDevSessionToken } from "@/lib/dev-session";
import { resetRateLimitStore } from "@/lib/rate-limit";
import { WHATSAPP_PHONE_CONFLICT_MESSAGE } from "@/lib/whatsapp-verify";

const APP_SECRET = "test_whatsapp_app_secret_123456";
const VERIFY_TOKEN = "test_whatsapp_verify_token_abc";
const BUSINESS_NUMBER = "917671014294";
const WABA_ID = "1212096011377665";
const PHONE_NUMBER_ID = "1524077504125400";

const REST_ID = "a1111111-1111-4111-8111-111111111101";
const ITEM_ID = "b1111111-1111-4111-8111-111111110101";

const GOOGLE_USER = {
  id: "10000000-0000-4000-8000-000000000001",
  phone: "google.user@gmail.com",
  full_name: "Google Customer",
  role: "customer" as const,
  is_active: true,
  phone_verified: false,
  phone_verified_at: null as string | null,
};

const EXISTING_VERIFIED_USER = {
  id: "10000000-0000-4000-8000-000000000002",
  phone: "+919876543210",
  full_name: "Existing Owner",
  role: "customer" as const,
  is_active: true,
  phone_verified: true,
  phone_verified_at: "2026-12-01T00:00:00.000Z" as string | null,
};

interface Row extends Record<string, unknown> {
  id: string;
}

const db = {
  users: new Map<string, Row>(),
  challenges: new Map<string, Row>(),
  restaurants: new Map<string, Row>(),
  menu_items: new Map<string, Row>(),
  orders: new Map<string, Row>(),
  order_delivery_otps: new Map<string, Row>(),
  order_items: [] as Row[],
  wallets: new Map<string, Row>(),
  seq: 0,
};

function nextId(prefix: string): string {
  db.seq += 1;
  return `${prefix}-${String(db.seq).padStart(6, "0")}`;
}

function resetDb() {
  db.users.clear();
  db.challenges.clear();
  db.restaurants.clear();
  db.menu_items.clear();
  db.orders.clear();
  db.order_delivery_otps.clear();
  db.order_items = [];
  db.wallets.clear();
  db.seq = 0;

  db.users.set(GOOGLE_USER.id, { ...GOOGLE_USER });
  db.users.set(EXISTING_VERIFIED_USER.id, { ...EXISTING_VERIFIED_USER });

  db.restaurants.set(REST_ID, {
    id: REST_ID,
    name: "Sri Lakshmi Tiffin Center",
    area: "Benz Circle",
    lat: 16.4971,
    lng: 80.656,
    is_open: true,
    avg_prep_mins: 15,
  });

  db.menu_items.set(ITEM_ID, {
    id: ITEM_ID,
    restaurant_id: REST_ID,
    name: "Masala Dosa",
    category: "Tiffins",
    is_veg: true,
    dine_in_price_paise: 10000,
    is_available: true,
  });

  db.wallets.set(GOOGLE_USER.id, {
    id: `w-${GOOGLE_USER.id}`,
    user_id: GOOGLE_USER.id,
    cached_balance_paise: 50000,
    held_balance_paise: 0,
  });
}

vi.mock("@/lib/notifications", () => ({
  dispatchMerchantNewOrderAlert: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    async rpc(fn: string, args: Record<string, unknown>) {
      const uid = String(args.p_user_id);
      const amount = Number(args.p_amount_paise);
      const w = db.wallets.get(uid);
      if (!w) return { data: null, error: { message: "WALLET_NOT_FOUND" } };
      if (fn === "hold_wallet_atomic") {
        w.cached_balance_paise = Number(w.cached_balance_paise) - amount;
        w.held_balance_paise = Number(w.held_balance_paise) + amount;
      } else if (fn === "capture_wallet_hold_atomic") {
        w.held_balance_paise = Number(w.held_balance_paise) - amount;
      } else if (fn === "release_wallet_hold_atomic") {
        w.held_balance_paise = Number(w.held_balance_paise) - amount;
        w.cached_balance_paise = Number(w.cached_balance_paise) + amount;
      }
      return { data: { ok: true }, error: null };
    },
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let mode: "select" | "insert" | "update" | "upsert" = "select";
      let payload: Row | Row[] | null = null;
      let orderCol: string | null = null;
      let orderAsc = true;
      let maxRows: number | null = null;

      const getRows = (): Row[] => {
        if (table === "users") return [...db.users.values()];
        if (table === "phone_verification_challenges")
          return [...db.challenges.values()];
        if (table === "restaurants") return [...db.restaurants.values()];
        if (table === "menu_items") return [...db.menu_items.values()];
        if (table === "orders") return [...db.orders.values()];
        if (table === "order_delivery_otps")
          return [...db.order_delivery_otps.values()];
        if (table === "order_items") return db.order_items;
        if (table === "wallet_accounts") return [...db.wallets.values()];
        return [];
      };

      const execute = (): { data: Row[]; error: null | { code?: string; message: string } } => {
        if (mode === "insert") {
          const items = Array.isArray(payload) ? payload : payload ? [payload] : [];
          const out: Row[] = [];
          for (const item of items) {
            if (table === "phone_verification_challenges") {
              const dup = [...db.challenges.values()].some(
                (c) => c.code === item.code
              );
              if (dup) {
                return {
                  data: [],
                  error: { code: "23505", message: "duplicate key value" },
                };
              }
              const row: Row = {
                status: "pending",
                error_message: null,
                verified_phone: null,
                consumed_at: null,
                created_at: new Date().toISOString(),
                ...item,
                id: item.id ?? nextId("chal"),
              };
              db.challenges.set(row.id, row);
              out.push({ ...row });
            } else if (table === "orders") {
              const row: Row = { ...item };
              db.orders.set(row.id, row);
              out.push({ ...row });
            } else if (table === "order_delivery_otps") {
              const row: Row = {
                ...item,
                id: String(item.order_id),
              };
              db.order_delivery_otps.set(String(item.order_id), row);
              out.push({ ...row });
            } else if (table === "order_items") {
              db.order_items.push({ ...item, id: item.id ?? nextId("oi") });
              out.push({ ...item });
            }
          }
          return { data: out, error: null };
        }

        if (mode === "upsert") {
          if (table === "wallet_accounts") {
            const item = (payload ?? {}) as Row;
            const uid = String(item.user_id);
            if (!db.wallets.has(uid)) {
              db.wallets.set(uid, {
                id: `w-${uid}`,
                user_id: uid,
                cached_balance_paise: 0,
                held_balance_paise: 0,
              });
            }
            return { data: [db.wallets.get(uid)!], error: null };
          }
          return { data: [], error: null };
        }

        let matched = getRows().filter((r) => filters.every((f) => f(r)));
        if (orderCol) {
          const col = orderCol;
          matched = [...matched].sort((a, b) => {
            const av = String(a[col] ?? "");
            const bv = String(b[col] ?? "");
            return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
          });
        }
        if (maxRows !== null) {
          matched = matched.slice(0, maxRows);
        }

        if (mode === "update") {
          const patch = (payload ?? {}) as Record<string, unknown>;
          const updated = matched.map((r) => {
            Object.assign(r, patch);
            return { ...r };
          });
          return { data: updated, error: null };
        }

        return { data: matched.map((r) => ({ ...r })), error: null };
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
        update(data: Record<string, unknown>) {
          mode = "update";
          payload = data as Row;
          return builder;
        },
        upsert(data: Row) {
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
        gt(col: string, val: unknown) {
          filters.push((r) => String(r[col] ?? "") > String(val));
          return builder;
        },
        gte(col: string, val: unknown) {
          filters.push((r) => String(r[col] ?? "") >= String(val));
          return builder;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          orderCol = col;
          orderAsc = opts?.ascending ?? true;
          return builder;
        },
        limit(n: number) {
          maxRows = n;
          return builder;
        },
        async single() {
          const res = execute();
          return { data: res.data[0] ?? null, error: res.error };
        },
        async maybeSingle() {
          const res = execute();
          return { data: res.data[0] ?? null, error: res.error };
        },
        then(
          onFulfilled?: (v: { data: Row[]; error: null | { code?: string; message: string } }) => unknown
        ) {
          return Promise.resolve(execute()).then(onFulfilled);
        },
      };

      return builder;
    },
  }),
}));

import { POST as startPhoneVerify } from "@/app/api/auth/phone-verify/start/route";
import { GET as getPhoneVerifyStatus } from "@/app/api/auth/phone-verify/status/route";
import { POST as createOrder } from "@/app/api/orders/create/route";
import {
  GET as whatsappWebhookGet,
  POST as whatsappWebhookPost,
} from "@/app/api/webhooks/whatsapp/route";

function signMetaPayload(rawBody: string, secret = APP_SECRET): string {
  const hex = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  return `sha256=${hex}`;
}

function buildMetaIncomingTextPayload(
  from: string,
  textBody: string,
  wabaId = WABA_ID,
  phoneNumberId = PHONE_NUMBER_ID
): string {
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: wabaId,
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: BUSINESS_NUMBER,
                phone_number_id: phoneNumberId,
              },
              messages: [
                {
                  from,
                  id: `wamid.${crypto.randomUUID()}`,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: "text",
                  text: { body: textBody },
                },
              ],
            },
          },
        ],
      },
    ],
  });
}

async function googleAuthHeaders() {
  const token = await signDevSessionToken(GOOGLE_USER);
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}

describe("Reverse WhatsApp Verification & Checkout Guard", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetRateLimitStore();
    resetDb();
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("DEV_AUTH_SECRET", "unit-test-dev-secret-1234567890");
    vi.stubEnv("PAYMENT_MODE", "mock");
    vi.stubEnv("WHATSAPP_APP_SECRET", APP_SECRET);
    vi.stubEnv("WHATSAPP_WEBHOOK_VERIFY_TOKEN", VERIFY_TOKEN);
    vi.stubEnv("NEXT_PUBLIC_WHATSAPP_VERIFY_NUMBER", BUSINESS_NUMBER);
    vi.stubEnv("REQUIRE_VERIFIED_PHONE_FOR_CHECKOUT", "true");
    vi.stubEnv("PILOT_CENTER_LAT", "16.4971");
    vi.stubEnv("PILOT_CENTER_LNG", "80.6560");
    vi.stubEnv("PILOT_RADIUS_KM", "2.5");
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
    delete process.env.GOOGLE_MAPS_API_KEY;
    fetchSpy = vi.spyOn(globalThis, "fetch");
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  });

  it("handles GET webhook verification handshake (200 match, 403 mismatch)", async () => {
    const okRes = await whatsappWebhookGet(
      new Request(
        `http://localhost/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=challenge_98765`
      )
    );
    expect(okRes.status).toBe(200);
    expect(await okRes.text()).toBe("challenge_98765");

    const badTokenRes = await whatsappWebhookGet(
      new Request(
        "http://localhost/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=challenge_98765"
      )
    );
    expect(badTokenRes.status).toBe(403);

    const badModeRes = await whatsappWebhookGet(
      new Request(
        `http://localhost/api/webhooks/whatsapp?hub.mode=unsubscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=challenge_98765`
      )
    );
    expect(badModeRes.status).toBe(403);
  });

  it("rejects POST webhook with missing or invalid X-Hub-Signature-256 (401)", async () => {
    const body = buildMetaIncomingTextPayload(
      "919123456789",
      "Verify Food Direct: FD-ABC234"
    );

    const missingRes = await whatsappWebhookPost(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      })
    );
    expect(missingRes.status).toBe(401);

    const invalidRes = await whatsappWebhookPost(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-hub-signature-256": signMetaPayload(body, "wrong_secret"),
        },
        body,
      })
    );
    expect(invalidRes.status).toBe(401);
  });

  it("verifies phone on valid WhatsApp message (case-insensitive), sends zero outbound messages, and unlocks checkout", async () => {
    const headers = await googleAuthHeaders();

    // 1. Checkout MUST be blocked before phone verification
    const blockedCheckout = await createOrder(
      new Request("http://localhost/api/orders/create", {
        method: "POST",
        headers,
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
          delivery_lat: 16.4975,
          delivery_lng: 80.656,
          location_source: "GPS",
          use_wallet: true,
        }),
      })
    );
    expect(blockedCheckout.status).toBe(403);
    const blockedJson = (await blockedCheckout.json()) as { code: string };
    expect(blockedJson.code).toBe("PHONE_VERIFICATION_REQUIRED");

    // 2. Start verification challenge
    const startRes = await startPhoneVerify(
      new Request("http://localhost/api/auth/phone-verify/start", {
        method: "POST",
        headers,
      })
    );
    expect(startRes.status).toBe(200);
    const started = (await startRes.json()) as {
      code: string;
      whatsapp_url: string;
      business_phone: string;
    };
    expect(started.code).toMatch(/^FD-[A-HJ-NP-Z2-9]{6}$/);
    expect(started.whatsapp_url).toContain(`https://wa.me/${BUSINESS_NUMBER}?text=`);
    expect(started.business_phone).toBe(`+${BUSINESS_NUMBER}`);

    // Reusing within 2 minutes returns same code
    const reuseRes = await startPhoneVerify(
      new Request("http://localhost/api/auth/phone-verify/start", {
        method: "POST",
        headers,
      })
    );
    const reused = (await reuseRes.json()) as { code: string; reused?: boolean };
    expect(reused.code).toBe(started.code);
    expect(reused.reused).toBe(true);

    // 3. Meta delivers incoming WhatsApp message (lowercase code)
    const rawBody = buildMetaIncomingTextPayload(
      "919111222333",
      `verify food direct: ${started.code.toLowerCase()}`
    );
    const hookRes = await whatsappWebhookPost(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-hub-signature-256": signMetaPayload(rawBody),
        },
        body: rawBody,
      })
    );
    expect(hookRes.status).toBe(200);

    // Zero outbound WhatsApp API calls (strictly ₹0.00 cost)
    expect(fetchSpy).not.toHaveBeenCalled();

    // User profile & challenge updated properly
    const updatedUser = db.users.get(GOOGLE_USER.id)!;
    expect(updatedUser.phone).toBe("+919111222333");
    expect(updatedUser.phone_verified).toBe(true);
    expect(updatedUser.phone_verified_at).toBeTruthy();

    // Status reflects verified
    const statusRes = await getPhoneVerifyStatus(
      new Request("http://localhost/api/auth/phone-verify/status", { headers })
    );
    const statusJson = (await statusRes.json()) as {
      phone_verified: boolean;
      phone: string;
    };
    expect(statusJson.phone_verified).toBe(true);
    expect(statusJson.phone).toBe("+919111222333");

    // Start returns already_verified
    const alreadyRes = await startPhoneVerify(
      new Request("http://localhost/api/auth/phone-verify/start", {
        method: "POST",
        headers,
      })
    );
    expect(await alreadyRes.json()).toEqual({
      already_verified: true,
      phone: "+919111222333",
    });

    // Reusing consumed code does NOT hijack or overwrite phone
    const replayBody = buildMetaIncomingTextPayload(
      "919444555666",
      `Verify Food Direct: ${started.code}`
    );
    const replayRes = await whatsappWebhookPost(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-hub-signature-256": signMetaPayload(replayBody),
        },
        body: replayBody,
      })
    );
    expect(replayRes.status).toBe(200);
    expect(db.users.get(GOOGLE_USER.id)?.phone).toBe("+919111222333");

    // 4. Checkout NOW succeeds with 201 (allow geocoder fetch without triggering Graph API)!
    fetchSpy.mockImplementationOnce(async () =>
      new Response(
        JSON.stringify({
          display_name: "MG Road, Benz Circle, Vijayawada, 520010",
          address: { city: "Vijayawada", postcode: "520010" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    fetchSpy.mockImplementationOnce(async () =>
      new Response(
        JSON.stringify([
          {
            lat: "16.4976",
            lon: "80.6561",
            display_name: "MG Road, Benz Circle, Vijayawada, 520010",
            address: { city: "Vijayawada", postcode: "520010" },
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    const okCheckout = await createOrder(
      new Request("http://localhost/api/orders/create", {
        method: "POST",
        headers,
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
          delivery_lat: 16.4975,
          delivery_lng: 80.656,
          location_source: "GPS",
          use_wallet: true,
        }),
      })
    );
    expect(okCheckout.status).toBe(201);
  });

  it("ignores expired codes cleanly and marks duplicate verified phone as conflict without hijacking", async () => {
    // Expired challenge
    db.challenges.set("chal-exp", {
      id: "chal-exp",
      user_id: GOOGLE_USER.id,
      code: "FD-EXP234",
      status: "pending",
      error_message: null,
      verified_phone: null,
      consumed_at: null,
      expires_at: new Date(Date.now() - 60_000).toISOString(),
      created_at: new Date(Date.now() - 11 * 60_000).toISOString(),
    });

    const expBody = buildMetaIncomingTextPayload(
      "919555666777",
      "Verify Food Direct: FD-EXP234"
    );
    const expRes = await whatsappWebhookPost(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-hub-signature-256": signMetaPayload(expBody),
        },
        body: expBody,
      })
    );
    expect(expRes.status).toBe(200);
    expect(db.users.get(GOOGLE_USER.id)?.phone_verified).toBe(false);
    expect(db.challenges.get("chal-exp")?.status).toBe("pending");

    // Active challenge sent from phone already verified on EXISTING_VERIFIED_USER
    const headers = await googleAuthHeaders();
    const startRes = await startPhoneVerify(
      new Request("http://localhost/api/auth/phone-verify/start", {
        method: "POST",
        headers,
      })
    );
    const { code } = (await startRes.json()) as { code: string };

    const conflictBody = buildMetaIncomingTextPayload(
      "919876543210",
      `Verify Food Direct: ${code}`
    );
    const conflictRes = await whatsappWebhookPost(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-hub-signature-256": signMetaPayload(conflictBody),
        },
        body: conflictBody,
      })
    );
    expect(conflictRes.status).toBe(200);

    // Neither user was overwritten / hijacked
    expect(db.users.get(GOOGLE_USER.id)?.phone_verified).toBe(false);
    expect(db.users.get(EXISTING_VERIFIED_USER.id)?.phone).toBe("+919876543210");
    expect(db.users.get(EXISTING_VERIFIED_USER.id)?.phone_verified).toBe(true);

    // Status surfaces the conflict message
    const statusRes = await getPhoneVerifyStatus(
      new Request("http://localhost/api/auth/phone-verify/status", { headers })
    );
    const statusJson = (await statusRes.json()) as {
      phone_verified: boolean;
      pending_challenge: { status: string; error_message: string | null };
    };
    expect(statusJson.phone_verified).toBe(false);
    expect(statusJson.pending_challenge.status).toBe("conflict");
    expect(statusJson.pending_challenge.error_message).toBe(
      WHATSAPP_PHONE_CONFLICT_MESSAGE
    );
  });

  it("rate limits challenge creation to max 5 codes per hour (429)", async () => {
    const now = Date.now();
    for (let i = 0; i < 5; i += 1) {
      db.challenges.set(`chal-rate-${i}`, {
        id: `chal-rate-${i}`,
        user_id: GOOGLE_USER.id,
        code: `FD-RTEST${i}`,
        status: "expired",
        error_message: null,
        verified_phone: null,
        consumed_at: null,
        expires_at: new Date(now - 5 * 60_000).toISOString(),
        created_at: new Date(now - (10 + i) * 60_000).toISOString(),
      });
    }

    const res = await startPhoneVerify(
      new Request("http://localhost/api/auth/phone-verify/start", {
        method: "POST",
        headers: await googleAuthHeaders(),
      })
    );
    expect(res.status).toBe(429);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("RATE_LIMITED");
  });
});
