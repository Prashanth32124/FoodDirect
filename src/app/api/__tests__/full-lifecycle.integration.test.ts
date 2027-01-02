import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";
import { getTodayIstDateString } from "@/lib/finance/reconciliation";
import { paiseToRupees } from "@/lib/money";
import {
  formatCancelPayoutIdempotencyKey,
  formatOrderPayoutIdempotencyKey,
} from "@/lib/payments/payouts";
import { signWebhookPayload } from "@/lib/payments/provider";
import { generateSignedQrPayload } from "@/lib/qr";
import { resetRateLimitStore } from "@/lib/rate-limit";

const CUSTOMER = DEV_SEED_USERS.customer;
const MERCHANT = DEV_SEED_USERS.merchant;
const DRIVER = DEV_SEED_USERS.driver;
const ADMIN = DEV_SEED_USERS.admin;

const REST_ID = "a1111111-1111-4111-8111-111111111101";
const MENU_DOSA = "b1111111-1111-4111-8111-111111111101";
const MENU_IDLI = "b1111111-1111-4111-8111-111111111102";

const REST_LAT = 16.4978;
const REST_LNG = 80.6565;
const DROP_LAT = 16.5018;
const DROP_LNG = 80.6485;

const disburseMock = vi.fn();

vi.mock("@/lib/payments/payouts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/payments/payouts")>();
  return {
    ...actual,
    disburseInstantPayout: (...args: Parameters<typeof actual.disburseInstantPayout>) =>
      disburseMock(...args),
  };
});

interface Row extends Record<string, unknown> {
  id: string;
}

const db = {
  users: new Map<string, Row>(),
  restaurants: new Map<string, Row>(),
  menu_items: new Map<string, Row>(),
  driver_profiles: new Map<string, Row>(),
  orders: new Map<string, Row>(),
  order_delivery_otps: new Map<string, Row>(),
  order_items: new Map<string, Row>(),
  order_settlement_splits: new Map<string, Row>(),
  payout_transfers: new Map<string, Row>(),
  wallet_accounts: new Map<
    string,
    {
      id: string;
      user_id: string;
      cached_balance_paise: number;
      held_balance_paise: number;
      updated_at: string;
    }
  >(),
  wallet_ledger: new Map<string, Row>(),
  seq: 0,
};

let activeQrPayload = "";

function uuidSeq(): string {
  db.seq += 1;
  return `99999999-9999-4999-8999-${String(db.seq).padStart(12, "0")}`;
}

function resetDb() {
  disburseMock.mockReset();
  disburseMock.mockResolvedValue({
    ok: true,
    pg_transfer_ref: "MOCK_UTR_LIFECYCLE",
    status: "SUCCESS",
  });

  db.users.clear();
  db.restaurants.clear();
  db.menu_items.clear();
  db.driver_profiles.clear();
  db.orders.clear();
  db.order_delivery_otps.clear();
  db.order_items.clear();
  db.order_settlement_splits.clear();
  db.payout_transfers.clear();
  db.wallet_accounts.clear();
  db.wallet_ledger.clear();
  db.seq = 0;

  for (const user of [CUSTOMER, MERCHANT, DRIVER, ADMIN]) {
    db.users.set(user.id, { ...user });
  }

  activeQrPayload = generateSignedQrPayload(REST_ID);
  db.restaurants.set(REST_ID, {
    id: REST_ID,
    owner_user_id: MERCHANT.id,
    name: "Sri Lakshmi Tiffin Center",
    area: "Benz Circle",
    address: "MG Road, Benz Circle",
    lat: REST_LAT,
    lng: REST_LNG,
    qr_secret_token: activeQrPayload,
    pg_beneficiary_id: "ben_vja_sltc0001",
    is_open: true,
    avg_prep_mins: 20,
  });

  db.menu_items.set(MENU_DOSA, {
    id: MENU_DOSA,
    restaurant_id: REST_ID,
    name: "Masala Dosa",
    category: "Tiffins",
    is_veg: true,
    dine_in_price_paise: 9000,
    is_available: true,
  });

  db.menu_items.set(MENU_IDLI, {
    id: MENU_IDLI,
    restaurant_id: REST_ID,
    name: "Ghee Idli",
    category: "Tiffins",
    is_veg: true,
    dine_in_price_paise: 6000,
    is_available: true,
  });

  db.driver_profiles.set(DRIVER.id, {
    id: DRIVER.id,
    user_id: DRIVER.id,
    vehicle_number: "AP16AB1234",
    is_online: false,
    current_lat: null,
    current_lng: null,
    last_ping_at: null,
    pg_beneficiary_id: "ben_drv_01",
  });
}

function getOrCreateWallet(userId: string) {
  let w = db.wallet_accounts.get(userId);
  if (!w) {
    w = {
      id: `w-${userId}`,
      user_id: userId,
      cached_balance_paise: 0,
      held_balance_paise: 0,
      updated_at: new Date().toISOString(),
    };
    db.wallet_accounts.set(userId, w);
  }
  return w;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    async rpc(fn: string, args: Record<string, unknown>) {
      if (fn === "record_delivery_otp_failure") {
        const orderId = String(args.p_order_id);
        const maxAttempts = Number(args.p_max_attempts ?? 5);
        const lockMinutes = Number(args.p_lock_minutes ?? 15);
        const otpRow = db.order_delivery_otps.get(orderId);
        if (!otpRow) return { data: [], error: { message: "OTP_NOT_FOUND" } };
        const nextAttempts = Number(otpRow.failed_attempts ?? 0) + 1;
        otpRow.failed_attempts = nextAttempts;
        if (nextAttempts >= maxAttempts) {
          otpRow.locked_until = new Date(Date.now() + lockMinutes * 60_000).toISOString();
        }
        return {
          data: [
            {
              failed_attempts: nextAttempts,
              locked_until: otpRow.locked_until ?? null,
            },
          ],
          error: null,
        };
      }

      const key = String(args.p_idempotency_key);
      const existing = [...db.wallet_ledger.values()].find(
        (r) => r.idempotency_key === key
      );
      if (existing) {
        return { data: existing, error: null };
      }

      const userId = String(args.p_user_id);
      const amount = Number(args.p_amount_paise);
      const w = getOrCreateWallet(userId);

      if (fn === "credit_wallet_atomic") {
        w.cached_balance_paise += amount;
      } else if (fn === "hold_wallet_atomic") {
        if (w.cached_balance_paise < amount) {
          return { data: null, error: { message: "INSUFFICIENT_WALLET_BALANCE" } };
        }
        w.cached_balance_paise -= amount;
        w.held_balance_paise += amount;
      } else if (fn === "release_wallet_hold_atomic") {
        if (w.held_balance_paise < amount) {
          return { data: null, error: { message: "INSUFFICIENT_HELD_BALANCE" } };
        }
        w.held_balance_paise -= amount;
        w.cached_balance_paise += amount;
      } else if (fn === "capture_wallet_hold_atomic") {
        if (w.held_balance_paise < amount) {
          return { data: null, error: { message: "INSUFFICIENT_HELD_BALANCE" } };
        }
        w.held_balance_paise -= amount;
      } else {
        return { data: null, error: { message: `Unknown RPC: ${fn}` } };
      }

      w.updated_at = new Date().toISOString();
      const entryType =
        fn === "credit_wallet_atomic"
          ? String(args.p_entry_type)
          : fn === "hold_wallet_atomic"
            ? "HOLD"
            : fn === "release_wallet_hold_atomic"
              ? "RELEASE"
              : "DEBIT";

      const row: Row = {
        id: uuidSeq(),
        wallet_id: w.id,
        order_id: (args.p_order_id as string | null) ?? null,
        entry_type: entryType,
        amount_paise: amount,
        balance_after_paise: w.cached_balance_paise,
        note: (args.p_note as string | null) ?? null,
        idempotency_key: key,
        created_at: new Date().toISOString(),
      };
      db.wallet_ledger.set(row.id, row);
      return { data: row, error: null };
    },

    from(table: string) {
      const filters: Array<(row: Row) => boolean> = [];
      let updatePatch: Record<string, unknown> | null = null;
      let insertPayload: Record<string, unknown> | Array<Record<string, unknown>> | null =
        null;
      let upsertPayload: Record<string, unknown> | null = null;
      let upsertIgnoreDuplicates = false;
      let orderCol: string | null = null;
      let orderAsc = true;
      let limitNum: number | null = null;

      const getMap = (): Map<string, Row> => {
        if (table === "users") return db.users;
        if (table === "restaurants") return db.restaurants;
        if (table === "menu_items") return db.menu_items;
        if (table === "driver_profiles") return db.driver_profiles;
        if (table === "orders") return db.orders;
        if (table === "order_delivery_otps") return db.order_delivery_otps;
        if (table === "order_items") return db.order_items;
        if (table === "order_settlement_splits") return db.order_settlement_splits;
        if (table === "payout_transfers") return db.payout_transfers;
        if (table === "wallet_accounts")
          return db.wallet_accounts as unknown as Map<string, Row>;
        if (table === "wallet_ledger") return db.wallet_ledger;
        if (table === "user_push_tokens") return new Map<string, Row>();
        throw new Error(`Unexpected table: ${table}`);
      };

      const execute = (): { rows: Row[]; error: { message: string; code?: string } | null } => {
        const map = getMap();

        if (upsertPayload) {
          const id = String(
            upsertPayload.id ?? upsertPayload.user_id ?? uuidSeq()
          );
          const existing = map.get(id);
          if (existing) {
            if (!upsertIgnoreDuplicates) {
              Object.assign(existing, upsertPayload, {
                updated_at: new Date().toISOString(),
              });
            }
            return { rows: [{ ...existing }], error: null };
          }
          const created: Row = {
            ...upsertPayload,
            id,
            updated_at: new Date().toISOString(),
          };
          map.set(id, created);
          return { rows: [{ ...created }], error: null };
        }

        if (insertPayload) {
          const items = Array.isArray(insertPayload)
            ? insertPayload
            : [insertPayload];
          const inserted: Row[] = [];
          for (const item of items) {
            if (table === "payout_transfers" && item.idempotency_key) {
              const dup = [...db.payout_transfers.values()].find(
                (t) => t.idempotency_key === item.idempotency_key
              );
              if (dup) {
                return {
                  rows: [],
                  error: { message: "duplicate key value", code: "23505" },
                };
              }
            }
            const now = new Date().toISOString();
            const row: Row = {
              id: (item.id as string | undefined) ?? (table === "order_delivery_otps" ? String(item.order_id) : uuidSeq()),
              created_at: (item.created_at as string | undefined) ?? now,
              updated_at: now,
              ...item,
            };
            map.set(row.id, row);
            inserted.push({ ...row });
          }
          return { rows: inserted, error: null };
        }

        let matched = [...map.values()].filter((r) => filters.every((f) => f(r)));

        if (orderCol) {
          const col = orderCol;
          matched = matched.sort((a, b) => {
            const av = String(a[col] ?? "");
            const bv = String(b[col] ?? "");
            return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
          });
        }

        if (updatePatch) {
          const updated: Row[] = [];
          for (const row of matched) {
            Object.assign(row, updatePatch, { updated_at: new Date().toISOString() });
            updated.push({ ...row });
          }
          return { rows: updated, error: null };
        }

        if (limitNum !== null) {
          matched = matched.slice(0, limitNum);
        }

        return { rows: matched.map((r) => ({ ...r })), error: null };
      };

      const builder = {
        select() {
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
        is(col: string, val: unknown) {
          filters.push((r) => (r[col] ?? null) === val);
          return builder;
        },
        in(col: string, vals: unknown[]) {
          filters.push((r) => vals.includes(r[col]));
          return builder;
        },
        gte(col: string, val: unknown) {
          filters.push((r) => String(r[col] ?? "") >= String(val));
          return builder;
        },
        lt(col: string, val: unknown) {
          filters.push((r) => String(r[col] ?? "") < String(val));
          return builder;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          orderCol = col;
          orderAsc = opts?.ascending !== false;
          return builder;
        },
        limit(n: number) {
          limitNum = n;
          return builder;
        },
        update(patch: Record<string, unknown>) {
          updatePatch = patch;
          return builder;
        },
        insert(payload: Record<string, unknown> | Array<Record<string, unknown>>) {
          insertPayload = payload;
          return builder;
        },
        upsert(
          payload: Record<string, unknown>,
          opts?: { onConflict?: string; ignoreDuplicates?: boolean }
        ) {
          upsertPayload = payload;
          upsertIgnoreDuplicates = Boolean(opts?.ignoreDuplicates);
          return builder;
        },
        async maybeSingle() {
          const res = execute();
          return { data: res.rows[0] ?? null, error: res.error };
        },
        async single() {
          const res = execute();
          if (res.error) return { data: null, error: res.error };
          if (!res.rows[0]) return { data: null, error: { message: "Row not found" } };
          return { data: res.rows[0], error: null };
        },
        then(
          onFulfilled?: (v: { data: Row[]; error: { message: string; code?: string } | null }) => unknown,
          onRejected?: (e: unknown) => unknown
        ) {
          const res = execute();
          return Promise.resolve({ data: res.rows, error: res.error }).then(
            onFulfilled,
            onRejected
          );
        },
      };

      return builder;
    },
  }),
}));

import { GET as getAdminFinance } from "@/app/api/admin/finance/route";
import { POST as manualOverride } from "@/app/api/admin/payouts/[transferId]/manual-override/route";
import { POST as acceptJob } from "@/app/api/driver/jobs/[id]/accept/route";
import { POST as arriveJob } from "@/app/api/driver/jobs/[id]/arrive/route";
import { POST as completeJob } from "@/app/api/driver/jobs/[id]/complete/route";
import { POST as setDriverStatus } from "@/app/api/driver/status/route";
import { POST as merchantRespond } from "@/app/api/merchant/orders/[id]/respond/route";
import { POST as cancelOrder } from "@/app/api/orders/[id]/cancel/route";
import { GET as getOrderDetail } from "@/app/api/orders/[id]/route";
import { POST as createOrder } from "@/app/api/orders/create/route";
import { POST as quoteOrder } from "@/app/api/orders/quote/route";
import { POST as verifyQrPayout } from "@/app/api/orders/verify-qr-payout/route";
import { POST as cashfreeWebhook } from "@/app/api/webhooks/cashfree/route";

async function bearer(user: typeof CUSTOMER) {
  const token = await signDevSessionToken(user);
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}

async function sendSignedSuccessWebhook(orderId: string, upiPaise: number) {
  const amt = paiseToRupees(upiPaise);
  const rawBody = JSON.stringify({
    type: "PAYMENT_SUCCESS_WEBHOOK",
    data: {
      order: { order_id: orderId, order_amount: amt },
      payment: { payment_amount: amt },
    },
  });
  const ts = String(Date.now());
  const sig = signWebhookPayload(rawBody, ts);
  return cashfreeWebhook(
    new Request("http://localhost:3000/api/webhooks/cashfree", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-webhook-timestamp": ts,
        "x-webhook-signature": sig,
      },
      body: rawBody,
    })
  );
}

async function assertDayReconciled(todayIst: string) {
  const finRes = await getAdminFinance(
    new Request(`http://localhost:3000/api/admin/finance?date=${todayIst}`, {
      method: "GET",
      headers: await bearer(ADMIN),
    })
  );
  expect(finRes.status).toBe(200);
  const finBody = await finRes.json();
  expect(finBody.reconciliation.reconciliation_diff_paise).toBe(0);
  expect(finBody.reconciliation.is_reconciled).toBe(true);
  return finBody;
}

describe("Full-lifecycle multi-route integration suite", () => {
  beforeEach(() => {
    resetRateLimitStore();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("nominatim.openstreetmap.org/reverse")) {
        return new Response(
          JSON.stringify({
            display_name: "Tikkle Road, Labbipet, Vijayawada, Andhra Pradesh, 520010",
            address: {
              road: "Tikkle Road",
              neighbourhood: "Labbipet",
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
              lat: String(DROP_LAT),
              lon: String(DROP_LNG),
              display_name: "Tikkle Road, Labbipet, Vijayawada, 520010",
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
    vi.stubEnv("DEV_AUTH_SECRET", "integration-test-dev-secret-1234567890");
    vi.stubEnv("QR_HMAC_SECRET", "integration-qr-hmac-secret-at-least-32-chars");
    vi.stubEnv("CASHFREE_WEBHOOK_SECRET", "integration-cf-webhook-secret-1234");
    vi.stubEnv("PAYMENT_MODE", "mock");
    vi.stubEnv("PILOT_CENTER_LAT", "16.4971");
    vi.stubEnv("PILOT_CENTER_LNG", "80.6560");
    vi.stubEnv("PILOT_RADIUS_KM", "2.5");
    vi.stubEnv("MAX_QR_DISTANCE_METERS", "80");
    vi.stubEnv("BYPASS_GPS_FOR_LOCAL_DEV", "false");
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    resetDb();
  });

  afterEach(() => {
    resetRateLimitStore();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("Journey 1 (Happy Path): Quote -> Hybrid Wallet+UPI -> Webhook -> Accept -> Driver -> QR Payout -> OTP -> Reconciled", async () => {
    const todayIst = getTodayIstDateString();

    // Seed ₹100.00 (10000 paise) non-order wallet credit for customer
    const custWallet = getOrCreateWallet(CUSTOMER.id);
    custWallet.cached_balance_paise = 10000;
    db.wallet_ledger.set("seed-cust-credit", {
      id: "seed-cust-credit",
      wallet_id: custWallet.id,
      order_id: null,
      entry_type: "CREDIT",
      amount_paise: 10000,
      balance_after_paise: 10000,
      idempotency_key: "seed_credit_cust",
      created_at: new Date().toISOString(),
    });

    // 1. Quote
    const quoteRes = await quoteOrder(
      new Request("http://localhost:3000/api/orders/quote", {
        method: "POST",
        headers: await bearer(CUSTOMER),
        body: JSON.stringify({
          restaurant_id: REST_ID,
          items: [
            { menu_item_id: MENU_DOSA, qty: 2 },
            { menu_item_id: MENU_IDLI, qty: 1 },
          ],
          delivery_lat: DROP_LAT,
          delivery_lng: DROP_LNG,
        }),
      })
    );
    expect(quoteRes.status).toBe(200);
    const { quote } = await quoteRes.json();
    expect(quote.food_base_paise).toBe(24000); // 2*9000 + 6000
    expect(quote.food_gst_paise).toBe(1200); // 5% GST
    expect(quote.food_subtotal_paise).toBe(25200); // inclusive display total

    // 2. Create hybrid order (use_wallet: true)
    const createRes = await createOrder(
      new Request("http://localhost:3000/api/orders/create", {
        method: "POST",
        headers: await bearer(CUSTOMER),
        body: JSON.stringify({
          restaurant_id: REST_ID,
          items: [
            { menu_item_id: MENU_DOSA, qty: 2 },
            { menu_item_id: MENU_IDLI, qty: 1 },
          ],
          delivery_address: "Labbipet, Vijayawada",
          house_flat_no: "Flat 101",
          building_street: "Kalyani Residency, Tikkle Road",
          landmark: "Near Venkateswara Temple",
          area_locality: "Labbipet",
          city: "Vijayawada",
          pincode: "520010",
          delivery_lat: DROP_LAT,
          delivery_lng: DROP_LNG,
          location_source: "GPS",
          use_wallet: true,
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    const orderId = created.order.id as string;
    expect(created.order.status).toBe("CREATED");
    expect(created.order.wallet_used_paise).toBe(10000);
    expect(created.order.upi_paid_paise).toBe(quote.total_paise - 10000);
    expect(custWallet.held_balance_paise).toBe(10000);

    // 3. HMAC-signed Cashfree success webhook
    const whRes = await sendSignedSuccessWebhook(
      orderId,
      created.order.upi_paid_paise
    );
    expect(whRes.status).toBe(200);
    expect(db.orders.get(orderId)!.status).toBe("PAID_ESCROW");
    expect(custWallet.held_balance_paise).toBe(0);

    // 4. Merchant accepts
    const acceptMerchantRes = await merchantRespond(
      new Request(`http://localhost:3000/api/merchant/orders/${orderId}/respond`, {
        method: "POST",
        headers: await bearer(MERCHANT),
        body: JSON.stringify({ action: "ACCEPT" }),
      }),
      { params: Promise.resolve({ id: orderId }) }
    );
    expect(acceptMerchantRes.status).toBe(200);
    expect(db.orders.get(orderId)!.status).toBe("CONFIRMED");

    // 5. Driver goes online, claims job, arrives
    const statusRes = await setDriverStatus(
      new Request("http://localhost:3000/api/driver/status", {
        method: "POST",
        headers: await bearer(DRIVER),
        body: JSON.stringify({
          is_online: true,
          current_lat: REST_LAT,
          current_lng: REST_LNG,
        }),
      })
    );
    expect(statusRes.status).toBe(200);

    const claimRes = await acceptJob(
      new Request(`http://localhost:3000/api/driver/jobs/${orderId}/accept`, {
        method: "POST",
        headers: await bearer(DRIVER),
        body: JSON.stringify({ lat: REST_LAT, lng: REST_LNG }),
      }),
      { params: Promise.resolve({ id: orderId }) }
    );
    expect(claimRes.status).toBe(200);

    const arriveRes = await arriveJob(
      new Request(`http://localhost:3000/api/driver/jobs/${orderId}/arrive`, {
        method: "POST",
        headers: await bearer(DRIVER),
        body: JSON.stringify({ lat: REST_LAT, lng: REST_LNG }),
      }),
      { params: Promise.resolve({ id: orderId }) }
    );
    expect(arriveRes.status).toBe(200);
    expect(db.orders.get(orderId)!.status).toBe("DRIVER_AT_RESTAURANT");

    // 6. 5-point Counter QR payout scan (within 80m) + pickup bill photo
    Object.assign(db.orders.get(orderId)!, {
      pickup_bill_photo_url: "https://cdn.example/pickup-journey1.jpg",
      pickup_photo_meta: { lat: REST_LAT, lng: REST_LNG, captured_at: new Date().toISOString() },
    });
    const qrRes = await verifyQrPayout(
      new Request("http://localhost:3000/api/orders/verify-qr-payout", {
        method: "POST",
        headers: await bearer(DRIVER),
        body: JSON.stringify({
          order_id: orderId,
          qr_string: activeQrPayload,
          driver_lat: REST_LAT,
          driver_lng: REST_LNG,
        }),
      })
    );
    expect(qrRes.status).toBe(200);
    expect(db.orders.get(orderId)!.status).toBe("OUT_FOR_DELIVERY");
    expect(disburseMock).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: formatOrderPayoutIdempotencyKey(orderId),
        amountPaise: 24000,
      })
    );

    // 7. Handover photo + customer single-tick confirmation unlocks real 4-digit OTP
    Object.assign(db.orders.get(orderId)!, {
      handover_photo_url: "https://cdn.example/handover-journey1.jpg",
      handover_mode: "ALL_ITEMS_CONFIRMED",
      all_items_confirmed: true,
      otp_unlocked_at: new Date().toISOString(),
    });
    const detailRes = await getOrderDetail(
      new Request(`http://localhost:3000/api/orders/${orderId}`, {
        method: "GET",
        headers: await bearer(CUSTOMER),
      }),
      { params: Promise.resolve({ id: orderId }) }
    );
    expect(detailRes.status).toBe(200);
    const detail = await detailRes.json();
    expect(detail.order.delivery_otp).toMatch(/^\d{4}$/);

    const completeRes = await completeJob(
      new Request(`http://localhost:3000/api/driver/jobs/${orderId}/complete`, {
        method: "POST",
        headers: await bearer(DRIVER),
        body: JSON.stringify({ delivery_otp: detail.order.delivery_otp }),
      }),
      { params: Promise.resolve({ id: orderId }) }
    );
    expect(completeRes.status).toBe(200);
    expect(db.orders.get(orderId)!.status).toBe("DELIVERED");
    expect(getOrCreateWallet(DRIVER.id).cached_balance_paise).toBe(
      quote.delivery_base_paise
    );

    // 7b. Verify Tax Invoice returned on delivered order
    const invRes = await getOrderDetail(
      new Request(`http://localhost:3000/api/orders/${orderId}`, {
        method: "GET",
        headers: await bearer(CUSTOMER),
      }),
      { params: Promise.resolve({ id: orderId }) }
    );
    const invBody = await invRes.json();
    expect(invBody.tax_invoice).toMatchObject({
      total_taxable_paise: 24000 + quote.delivery_base_paise + quote.platform_fee_paise,
      total_gst_paise: 1200 + quote.delivery_gst_paise,
      grand_total_paise: quote.total_paise,
    });
    expect(
      invBody.tax_invoice.cgst_paise + invBody.tax_invoice.sgst_paise
    ).toBe(invBody.tax_invoice.total_gst_paise);

    // 8. Admin Finance reconciliation must balance to 0 paise!
    const finance = await assertDayReconciled(todayIst);
    expect(finance.reconciliation.order_counts.delivered).toBe(1);
    expect(finance.reconciliation.gross_wallet_credits_used_paise).toBe(10000);
    expect(finance.reconciliation.customer_refunds_paise).toBe(0);
    expect(finance.reconciliation.gst_payable_paise).toBe(
      1200 + quote.delivery_gst_paise
    );
  });

  it("Journey 2 (Stage 2 Cancel): Paid -> Accept -> Driver Claim -> Cancel -> Driver TRAVEL_COMP -> Reconciled", async () => {
    const todayIst = getTodayIstDateString();

    const createRes = await createOrder(
      new Request("http://localhost:3000/api/orders/create", {
        method: "POST",
        headers: await bearer(CUSTOMER),
        body: JSON.stringify({
          restaurant_id: REST_ID,
          items: [{ menu_item_id: MENU_DOSA, qty: 2 }],
          delivery_address: "Labbipet, Vijayawada",
          house_flat_no: "Flat 101",
          building_street: "Kalyani Residency, Tikkle Road",
          landmark: "Near Venkateswara Temple",
          area_locality: "Labbipet",
          city: "Vijayawada",
          pincode: "520010",
          delivery_lat: DROP_LAT,
          delivery_lng: DROP_LNG,
          location_source: "GPS",
          use_wallet: false,
        }),
      })
    );
    const created = await createRes.json();
    const orderId = created.order.id as string;
    const deliveryBasePaise = created.order.delivery_base_paise as number;

    expect(
      (await sendSignedSuccessWebhook(orderId, created.order.upi_paid_paise)).status
    ).toBe(200);

    expect(
      (
        await merchantRespond(
          new Request(`http://localhost:3000/api/merchant/orders/${orderId}/respond`, {
            method: "POST",
            headers: await bearer(MERCHANT),
            body: JSON.stringify({ action: "ACCEPT" }),
          }),
          { params: Promise.resolve({ id: orderId }) }
        )
      ).status
    ).toBe(200);

    await setDriverStatus(
      new Request("http://localhost:3000/api/driver/status", {
        method: "POST",
        headers: await bearer(DRIVER),
        body: JSON.stringify({
          is_online: true,
          current_lat: REST_LAT,
          current_lng: REST_LNG,
        }),
      })
    );

    expect(
      (
        await acceptJob(
          new Request(`http://localhost:3000/api/driver/jobs/${orderId}/accept`, {
            method: "POST",
            headers: await bearer(DRIVER),
            body: JSON.stringify({ lat: REST_LAT, lng: REST_LNG }),
          }),
          { params: Promise.resolve({ id: orderId }) }
        )
      ).status
    ).toBe(200);

    const cancelRes = await cancelOrder(
      new Request(`http://localhost:3000/api/orders/${orderId}/cancel`, {
        method: "POST",
        headers: await bearer(CUSTOMER),
      }),
      { params: Promise.resolve({ id: orderId }) }
    );
    expect(cancelRes.status).toBe(200);
    const cancelBody = await cancelRes.json();
    expect(cancelBody.status).toBe("CANCELLED_POST_ACCEPT");
    expect(cancelBody.driver_travel_comp_paise).toBe(deliveryBasePaise);
    expect(getOrCreateWallet(DRIVER.id).cached_balance_paise).toBe(deliveryBasePaise);
    expect(disburseMock).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: formatCancelPayoutIdempotencyKey(orderId),
        amountPaise: 18000,
      })
    );

    const finance = await assertDayReconciled(todayIst);
    expect(finance.reconciliation.order_counts.cancelled_post_accept).toBe(1);
    expect(finance.reconciliation.driver_travel_comp_paise).toBe(deliveryBasePaise);
  });

  it("Journey 3 (Bank Timeout + Manual UTR Recovery): 502 RETRY -> Manual Override -> OUT_FOR_DELIVERY -> Delivered -> Reconciled", async () => {
    const todayIst = getTodayIstDateString();

    const createRes = await createOrder(
      new Request("http://localhost:3000/api/orders/create", {
        method: "POST",
        headers: await bearer(CUSTOMER),
        body: JSON.stringify({
          restaurant_id: REST_ID,
          items: [{ menu_item_id: MENU_DOSA, qty: 2 }],
          delivery_address: "Labbipet, Vijayawada",
          house_flat_no: "Flat 101",
          building_street: "Kalyani Residency, Tikkle Road",
          landmark: "Near Venkateswara Temple",
          area_locality: "Labbipet",
          city: "Vijayawada",
          pincode: "520010",
          delivery_lat: DROP_LAT,
          delivery_lng: DROP_LNG,
          location_source: "GPS",
          use_wallet: false,
        }),
      })
    );
    const created = await createRes.json();
    const orderId = created.order.id as string;

    await sendSignedSuccessWebhook(orderId, created.order.upi_paid_paise);
    await merchantRespond(
      new Request(`http://localhost:3000/api/merchant/orders/${orderId}/respond`, {
        method: "POST",
        headers: await bearer(MERCHANT),
        body: JSON.stringify({ action: "ACCEPT" }),
      }),
      { params: Promise.resolve({ id: orderId }) }
    );
    await setDriverStatus(
      new Request("http://localhost:3000/api/driver/status", {
        method: "POST",
        headers: await bearer(DRIVER),
        body: JSON.stringify({
          is_online: true,
          current_lat: REST_LAT,
          current_lng: REST_LNG,
        }),
      })
    );
    await acceptJob(
      new Request(`http://localhost:3000/api/driver/jobs/${orderId}/accept`, {
        method: "POST",
        headers: await bearer(DRIVER),
        body: JSON.stringify({ lat: REST_LAT, lng: REST_LNG }),
      }),
      { params: Promise.resolve({ id: orderId }) }
    );
    await arriveJob(
      new Request(`http://localhost:3000/api/driver/jobs/${orderId}/arrive`, {
        method: "POST",
        headers: await bearer(DRIVER),
        body: JSON.stringify({ lat: REST_LAT, lng: REST_LNG }),
      }),
      { params: Promise.resolve({ id: orderId }) }
    );

    // Simulate bank gateway timeout during Counter QR scan
    disburseMock.mockResolvedValueOnce({
      ok: false,
      error: "Bank gateway 504 timeout",
      status: "RETRY",
    });

    const qrRes = await verifyQrPayout(
      new Request("http://localhost:3000/api/orders/verify-qr-payout", {
        method: "POST",
        headers: await bearer(DRIVER),
        body: JSON.stringify({
          order_id: orderId,
          qr_string: activeQrPayload,
          driver_lat: REST_LAT,
          driver_lng: REST_LNG,
        }),
      })
    );
    expect(qrRes.status).toBe(502);
    const qrBody = await qrRes.json();
    expect(qrBody.code).toBe("PAYOUT_TEMPORARY_ERROR");
    const transferId = qrBody.transfer_id as string;
    // Order is atomically locked in QR_SCANNED_PAID during payout retry to block concurrent cancel
    expect(db.orders.get(orderId)!.status).toBe("QR_SCANNED_PAID");

    // Mid-timeout finance check: urgent alert visible AND still reconciled to 0 paise!
    const midFinance = await assertDayReconciled(todayIst);
    expect(midFinance.urgent_payouts.map((t: { id: string }) => t.id)).toContain(
      transferId
    );

    // Admin manually pays and enters bank UTR (after driver captured pickup bill photo)
    Object.assign(db.orders.get(orderId)!, {
      pickup_bill_photo_url: "https://cdn.example/pickup-journey3.jpg",
    });
    const overrideRes = await manualOverride(
      new Request(
        `http://localhost:3000/api/admin/payouts/${transferId}/manual-override`,
        {
          method: "POST",
          headers: await bearer(ADMIN),
          body: JSON.stringify({
            external_utr: "UTR9876543210",
            note: "Manual IMPS settlement",
          }),
        }
      ),
      { params: Promise.resolve({ transferId }) }
    );
    expect(overrideRes.status).toBe(200);
    const overrideBody = await overrideRes.json();
    expect(overrideBody.order_advanced).toBe(true);
    expect(db.orders.get(orderId)!.status).toBe("OUT_FOR_DELIVERY");

    // Doorstep handover photo + customer confirmation unlocks OTP
    Object.assign(db.orders.get(orderId)!, {
      handover_photo_url: "https://cdn.example/handover-journey3.jpg",
      handover_mode: "ALL_ITEMS_CONFIRMED",
      all_items_confirmed: true,
      otp_unlocked_at: new Date().toISOString(),
    });
    const detail = await (
      await getOrderDetail(
        new Request(`http://localhost:3000/api/orders/${orderId}`, {
          method: "GET",
          headers: await bearer(CUSTOMER),
        }),
        { params: Promise.resolve({ id: orderId }) }
      )
    ).json();

    const completeRes = await completeJob(
      new Request(`http://localhost:3000/api/driver/jobs/${orderId}/complete`, {
        method: "POST",
        headers: await bearer(DRIVER),
        body: JSON.stringify({ delivery_otp: detail.order.delivery_otp }),
      }),
      { params: Promise.resolve({ id: orderId }) }
    );
    expect(completeRes.status).toBe(200);
    expect(db.orders.get(orderId)!.status).toBe("DELIVERED");

    // Final reconciliation: 0 diff and zero urgent alerts!
    const finalFinance = await assertDayReconciled(todayIst);
    expect(finalFinance.urgent_payouts).toHaveLength(0);
    expect(finalFinance.reconciliation.restaurant_payouts_settled_paise).toBe(18000);
  });
});
