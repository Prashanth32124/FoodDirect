import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";
import { getTodayIstDateString } from "@/lib/finance/reconciliation";
import {
  formatOrderPayoutIdempotencyKey,
} from "@/lib/payments/payouts";
import { generateSignedQrPayload } from "@/lib/qr";
import { resetRateLimitStore } from "@/lib/rate-limit";

const CUSTOMER = DEV_SEED_USERS.customer;
const MERCHANT = DEV_SEED_USERS.merchant;
const DRIVER = DEV_SEED_USERS.driver;
const ADMIN = DEV_SEED_USERS.admin;

const REST_ID = "a1111111-1111-4111-8111-111111111101";
const MENU_DOSA = "b1111111-1111-4111-8111-111111111101";

const REST_LAT = 16.4978;
const REST_LNG = 80.6565;
const DROP_LAT = 16.5018;
const DROP_LNG = 80.6485;

const disburseMock = vi.fn();
const notifySpy = vi.fn().mockResolvedValue(undefined);

vi.mock("@/lib/payments/payouts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/payments/payouts")>();
  return {
    ...actual,
    disburseInstantPayout: (...args: Parameters<typeof actual.disburseInstantPayout>) =>
      disburseMock(...args),
  };
});

vi.mock("@/lib/notifications", () => ({
  dispatchMerchantNewOrderAlert: (...args: unknown[]) => notifySpy(...args),
}));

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

let activeQr = "";

function nextUuid(): string {
  db.seq += 1;
  return `88888888-8888-4888-8888-${String(db.seq).padStart(12, "0")}`;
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

function resetDb() {
  disburseMock.mockReset();
  disburseMock.mockResolvedValue({
    ok: true,
    pg_transfer_ref: "MOCK_UTR_WGATE01",
    status: "SUCCESS",
  });
  notifySpy.mockReset();
  notifySpy.mockResolvedValue(undefined);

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

  for (const u of [CUSTOMER, MERCHANT, DRIVER, ADMIN]) {
    db.users.set(u.id, { ...u });
  }

  activeQr = generateSignedQrPayload(REST_ID);
  db.restaurants.set(REST_ID, {
    id: REST_ID,
    owner_user_id: MERCHANT.id,
    name: "Sri Lakshmi Tiffin Center",
    area: "Benz Circle",
    address: "MG Road, Benz Circle",
    lat: REST_LAT,
    lng: REST_LNG,
    qr_secret_token: activeQr,
    pg_beneficiary_id: "ben_vja_sltc0001",
    is_open: true,
    avg_prep_mins: 15,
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

  db.driver_profiles.set(DRIVER.id, {
    id: DRIVER.id,
    user_id: DRIVER.id,
    vehicle_number: "AP16AB1234",
    is_online: true,
    current_lat: REST_LAT,
    current_lng: REST_LNG,
    last_ping_at: new Date().toISOString(),
    pg_beneficiary_id: "ben_drv_01",
  });
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    async rpc(fn: string, args: Record<string, unknown>) {
      const key = String(args.p_idempotency_key);
      const existing = [...db.wallet_ledger.values()].find(
        (r) => r.idempotency_key === key
      );
      if (existing) return { data: existing, error: null };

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
        return { data: null, error: { message: `Unknown RPC ${fn}` } };
      }

      const entryType =
        fn === "credit_wallet_atomic"
          ? String(args.p_entry_type)
          : fn === "hold_wallet_atomic"
            ? "HOLD"
            : fn === "release_wallet_hold_atomic"
              ? "RELEASE"
              : "DEBIT";

      const row: Row = {
        id: nextUuid(),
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
      let upsertIgnore = false;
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
          const id = String(upsertPayload.id ?? upsertPayload.user_id ?? nextUuid());
          const existing = map.get(id);
          if (existing) {
            if (!upsertIgnore) Object.assign(existing, upsertPayload);
            return { rows: [{ ...existing }], error: null };
          }
          const created: Row = {
            id,
            cached_balance_paise: 0,
            held_balance_paise: 0,
            updated_at: new Date().toISOString(),
            ...upsertPayload,
          };
          map.set(id, created);
          return { rows: [{ ...created }], error: null };
        }

        if (insertPayload) {
          const arr = Array.isArray(insertPayload) ? insertPayload : [insertPayload];
          const inserted: Row[] = [];
          for (const item of arr) {
            const now = new Date().toISOString();
            const row: Row = {
              id: (item.id as string | undefined) ?? (table === "order_delivery_otps" ? String(item.order_id) : nextUuid()),
              created_at: now,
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
          matched = matched.sort((a, b) =>
            orderAsc
              ? String(a[col] ?? "").localeCompare(String(b[col] ?? ""))
              : String(b[col] ?? "").localeCompare(String(a[col] ?? ""))
          );
        }

        if (updatePatch) {
          const updated: Row[] = [];
          for (const row of matched) {
            Object.assign(row, updatePatch, { updated_at: new Date().toISOString() });
            updated.push({ ...row });
          }
          return { rows: updated, error: null };
        }

        if (limitNum !== null) matched = matched.slice(0, limitNum);
        return { rows: matched.map((r) => ({ ...r })), error: null };
      };

      const builder = {
        select() { return builder; },
        eq(c: string, v: unknown) { filters.push((r) => r[c] === v); return builder; },
        is(c: string, v: unknown) { filters.push((r) => (r[c] ?? null) === v); return builder; },
        in(c: string, vs: unknown[]) { filters.push((r) => vs.includes(r[c])); return builder; },
        gte(c: string, v: unknown) { filters.push((r) => String(r[c] ?? "") >= String(v)); return builder; },
        lt(c: string, v: unknown) { filters.push((r) => String(r[c] ?? "") < String(v)); return builder; },
        order(c: string, o?: { ascending?: boolean }) { orderCol = c; orderAsc = o?.ascending !== false; return builder; },
        limit(n: number) { limitNum = n; return builder; },
        update(p: Record<string, unknown>) { updatePatch = p; return builder; },
        insert(p: Record<string, unknown> | Array<Record<string, unknown>>) { insertPayload = p; return builder; },
        upsert(p: Record<string, unknown>, o?: { ignoreDuplicates?: boolean }) {
          upsertPayload = p;
          upsertIgnore = Boolean(o?.ignoreDuplicates);
          return builder;
        },
        async maybeSingle() {
          const res = execute();
          return { data: res.rows[0] ?? null, error: res.error };
        },
        async single() {
          const res = execute();
          if (!res.rows[0]) return { data: null, error: { message: "Not found" } };
          return { data: res.rows[0], error: res.error };
        },
        then(onF?: (v: unknown) => unknown, onR?: (e: unknown) => unknown) {
          return Promise.resolve(execute()).then((r) => ({ data: r.rows, error: r.error })).then(onF, onR);
        },
      };
      return builder;
    },
  }),
}));

import { GET as getAdminFinance } from "@/app/api/admin/finance/route";
import { POST as acceptJob } from "@/app/api/driver/jobs/[id]/accept/route";
import { POST as arriveJob } from "@/app/api/driver/jobs/[id]/arrive/route";
import { POST as completeJob } from "@/app/api/driver/jobs/[id]/complete/route";
import { GET as getDriverJobs } from "@/app/api/driver/jobs/route";
import { POST as merchantRespond } from "@/app/api/merchant/orders/[id]/respond/route";
import { GET as getMerchantOrders } from "@/app/api/merchant/orders/route";
import { GET as getOrderDetail } from "@/app/api/orders/[id]/route";
import { POST as createOrder } from "@/app/api/orders/create/route";
import { POST as verifyQrPayout } from "@/app/api/orders/verify-qr-payout/route";
import { POST as mockTopUp } from "@/app/api/wallet/mock-topup/route";

async function bearer(u: typeof CUSTOMER) {
  return {
    Authorization: `Bearer ${await signDevSessionToken(u)}`,
    "Content-Type": "application/json",
  };
}

describe("Strict Wallet-First Gate -> Merchant Notification -> Driver Pickup & Refund E2E", () => {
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
    vi.stubEnv("DEV_AUTH_SECRET", "wallet-gate-test-secret-1234567890");
    vi.stubEnv("QR_HMAC_SECRET", "wallet-gate-qr-secret-at-least-32-chars");
    vi.stubEnv("PAYMENT_MODE", "mock");
    vi.stubEnv("PLATFORM_FEE_PAISE", "0");
    vi.stubEnv("BYPASS_GPS_FOR_LOCAL_DEV", "true");
    vi.stubEnv("PILOT_CENTER_LAT", "16.4971");
    vi.stubEnv("PILOT_CENTER_LNG", "80.6560");
    vi.stubEnv("PILOT_RADIUS_KM", "2.5");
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

  it("verifies flows (a) blocked ₹0 wallet, (b) top-up + escrow lock -> merchant alert, (c) accept -> driver -> QR -> OTP, (d) reject -> refund", async () => {
    const todayIst = getTodayIstDateString();

    // (a) ₹0 wallet balance MUST be blocked with ZERO merchant notification
    const blockedRes = await createOrder(
      new Request("http://localhost:3000/api/orders/create", {
        method: "POST",
        headers: await bearer(CUSTOMER),
        body: JSON.stringify({
          restaurant_id: REST_ID,
          items: [{ menu_item_id: MENU_DOSA, qty: 2 }], // ₹180 food + ₹25 del + ₹0 plat = ₹205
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
          wallet_only: true,
        }),
      })
    );
    expect(blockedRes.status).toBe(400);
    const blockedBody = await blockedRes.json();
    expect(blockedBody.code).toBe("INSUFFICIENT_WALLET_BALANCE");
    expect(blockedBody.error).toMatch(/Insufficient wallet balance/i);
    expect(db.orders.size).toBe(0);
    expect(notifySpy).not.toHaveBeenCalled();

    const emptyMerchant = await (
      await getMerchantOrders(
        new Request("http://localhost:3000/api/merchant/orders", {
          headers: await bearer(MERCHANT),
        })
      )
    ).json();
    expect(emptyMerchant.incoming).toHaveLength(0);

    // (b) Top up ₹500 (50000 paise) in mock mode -> place order -> escrow locks FIRST -> merchant sees it; driver does NOT
    const topUpRes = await mockTopUp(
      new Request("http://localhost:3000/api/wallet/mock-topup", {
        method: "POST",
        headers: await bearer(CUSTOMER),
        body: JSON.stringify({ amount_paise: 50000 }),
      })
    );
    expect(topUpRes.status).toBe(200);
    expect(getOrCreateWallet(CUSTOMER.id).cached_balance_paise).toBe(50000);

    const createRes1 = await createOrder(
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
          use_wallet: true,
          wallet_only: true,
        }),
      })
    );
    expect(createRes1.status).toBe(201);
    const created1 = await createRes1.json();
    const order1Id = created1.order.id as string;
    expect(created1.order.platform_fee_paise).toBe(0);
    expect(created1.order.status).toBe("PAID_ESCROW");
    expect(getOrCreateWallet(CUSTOMER.id).cached_balance_paise).toBe(
      50000 - created1.order.total_paise
    );
    expect(getOrCreateWallet(CUSTOMER.id).held_balance_paise).toBe(0);
    expect(notifySpy).toHaveBeenCalledTimes(1);
    expect(notifySpy).toHaveBeenCalledWith(order1Id);

    // Merchant immediately sees incoming PAID_ESCROW order; driver MUST see 0 jobs yet!
    const merchQueue1 = await (
      await getMerchantOrders(
        new Request("http://localhost:3000/api/merchant/orders", {
          headers: await bearer(MERCHANT),
        })
      )
    ).json();
    expect(merchQueue1.incoming.map((o: { id: string }) => o.id)).toContain(order1Id);

    const driverBeforeAccept = await (
      await getDriverJobs(
        new Request("http://localhost:3000/api/driver/jobs", {
          headers: await bearer(DRIVER),
        })
      )
    ).json();
    expect(driverBeforeAccept.available_jobs).toHaveLength(0);

    // (c) Merchant ACCEPTS stock -> driver sees job -> accept -> arrive -> QR payout -> OTP delivered
    expect(
      (
        await merchantRespond(
          new Request(`http://localhost:3000/api/merchant/orders/${order1Id}/respond`, {
            method: "POST",
            headers: await bearer(MERCHANT),
            body: JSON.stringify({ action: "ACCEPT" }),
          }),
          { params: Promise.resolve({ id: order1Id }) }
        )
      ).status
    ).toBe(200);

    const driverAfterAccept = await (
      await getDriverJobs(
        new Request("http://localhost:3000/api/driver/jobs", {
          headers: await bearer(DRIVER),
        })
      )
    ).json();
    expect(driverAfterAccept.available_jobs.map((o: { id: string }) => o.id)).toContain(order1Id);

    expect(
      (
        await acceptJob(
          new Request(`http://localhost:3000/api/driver/jobs/${order1Id}/accept`, {
            method: "POST",
            headers: await bearer(DRIVER),
            body: JSON.stringify({ lat: REST_LAT, lng: REST_LNG }),
          }),
          { params: Promise.resolve({ id: order1Id }) }
        )
      ).status
    ).toBe(200);

    expect(
      (
        await arriveJob(
          new Request(`http://localhost:3000/api/driver/jobs/${order1Id}/arrive`, {
            method: "POST",
            headers: await bearer(DRIVER),
            body: JSON.stringify({ lat: REST_LAT, lng: REST_LNG }),
          }),
          { params: Promise.resolve({ id: order1Id }) }
        )
      ).status
    ).toBe(200);

    // GPS bypass works cleanly under PAYMENT_MODE=mock + BYPASS_GPS_FOR_LOCAL_DEV=true
    Object.assign(db.orders.get(order1Id)!, {
      pickup_bill_photo_url: "https://cdn.example/pickup-wallet-e2e.jpg",
    });
    const qrRes = await verifyQrPayout(
      new Request("http://localhost:3000/api/orders/verify-qr-payout", {
        method: "POST",
        headers: await bearer(DRIVER),
        body: JSON.stringify({
          order_id: order1Id,
          qr_string: activeQr,
          driver_lat: 28.6139, // far away Delhi coords to prove bypass active in mock test mode
          driver_lng: 77.209,
        }),
      })
    );
    expect(qrRes.status).toBe(200);
    expect(disburseMock).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: formatOrderPayoutIdempotencyKey(order1Id),
        amountPaise: 18000,
      })
    );

    Object.assign(db.orders.get(order1Id)!, {
      handover_photo_url: "https://cdn.example/handover-wallet-e2e.jpg",
      handover_mode: "ALL_ITEMS_CONFIRMED",
      all_items_confirmed: true,
      otp_unlocked_at: new Date().toISOString(),
    });
    const order1Detail = await (
      await getOrderDetail(
        new Request(`http://localhost:3000/api/orders/${order1Id}`, {
          headers: await bearer(CUSTOMER),
        }),
        { params: Promise.resolve({ id: order1Id }) }
      )
    ).json();

    expect(
      (
        await completeJob(
          new Request(`http://localhost:3000/api/driver/jobs/${order1Id}/complete`, {
            method: "POST",
            headers: await bearer(DRIVER),
            body: JSON.stringify({ delivery_otp: order1Detail.order.delivery_otp }),
          }),
          { params: Promise.resolve({ id: order1Id }) }
        )
      ).status
    ).toBe(200);
    expect(db.orders.get(order1Id)!.status).toBe("DELIVERED");
    expect(getOrCreateWallet(DRIVER.id).cached_balance_paise).toBe(
      created1.order.delivery_base_paise
    );

    // (d) Place 2nd order -> Merchant REJECTS (Out of Stock) -> 100% instant wallet refund, 0 driver dispatch
    const balanceBeforeOrder2 = getOrCreateWallet(CUSTOMER.id).cached_balance_paise;
    const createRes2 = await createOrder(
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
          use_wallet: true,
          wallet_only: true,
        }),
      })
    );
    expect(createRes2.status).toBe(201);
    const created2 = await createRes2.json();
    const order2Id = created2.order.id as string;

    const rejectRes = await merchantRespond(
      new Request(`http://localhost:3000/api/merchant/orders/${order2Id}/respond`, {
        method: "POST",
        headers: await bearer(MERCHANT),
        body: JSON.stringify({ action: "REJECT", reject_reason: "Dosa batter finished" }),
      }),
      { params: Promise.resolve({ id: order2Id }) }
    );
    expect(rejectRes.status).toBe(200);
    expect(db.orders.get(order2Id)!.status).toBe("CANCELLED_FREE");
    expect(getOrCreateWallet(CUSTOMER.id).cached_balance_paise).toBe(
      balanceBeforeOrder2
    );

    const driverAfterReject = await (
      await getDriverJobs(
        new Request("http://localhost:3000/api/driver/jobs", {
          headers: await bearer(DRIVER),
        })
      )
    ).json();
    expect(driverAfterReject.available_jobs).toHaveLength(0);

    // Final reconciliation balances to exactly 0 paise!
    const fin = await (
      await getAdminFinance(
        new Request(`http://localhost:3000/api/admin/finance?date=${todayIst}`, {
          headers: await bearer(ADMIN),
        })
      )
    ).json();
    expect(fin.reconciliation.is_reconciled).toBe(true);
    expect(fin.reconciliation.reconciliation_diff_paise).toBe(0);
    expect(fin.reconciliation.net_platform_margin_paise).toBe(0);
  });
});
