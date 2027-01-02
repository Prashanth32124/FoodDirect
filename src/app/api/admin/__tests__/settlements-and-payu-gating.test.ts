import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as createRestaurant } from "@/app/api/admin/restaurants/route";
import {
  GET as getRestaurant,
  PATCH as patchRestaurant,
} from "@/app/api/admin/restaurants/[id]/route";
import { GET as listSettlements } from "@/app/api/admin/settlements/route";
import { POST as settleSplit } from "@/app/api/admin/settlements/[id]/settle/route";
import { POST as pickupScan } from "@/app/api/orders/[id]/pickup-scan/route";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";
import {
  canExecutePayuSplit,
  triggerPayuSplitReleaseIfEnabled,
} from "@/lib/payments/payu-split";
import { resetRateLimitStore } from "@/lib/rate-limit";
import { generateRestaurantPickupQrToken } from "@/lib/restaurant-qr";

const ADMIN = DEV_SEED_USERS.admin;
const DRIVER = DEV_SEED_USERS.driver;
const OWNER_ID = DEV_SEED_USERS.merchant.id;

const REST_A_ID = "a2222222-2222-4222-8222-222222222201";
const REST_B_ID = "a2222222-2222-4222-8222-222222222202";
const REST_C_ID = "a2222222-2222-4222-8222-222222222203";

const ORDER_A = "e2222222-2222-4222-8222-222222220001";
const ORDER_B = "e2222222-2222-4222-8222-222222220002";
const ORDER_C = "e2222222-2222-4222-8222-222222220003";

const SPLIT_A = "f2222222-2222-4222-8222-222222220001";
const SPLIT_B = "f2222222-2222-4222-8222-222222220002";
const SPLIT_HELD = "f2222222-2222-4222-8222-222222220003";

interface Row extends Record<string, unknown> {
  id: string;
}

const db = {
  users: new Map<string, Row>(),
  restaurants: new Map<string, Row>(),
  menu_items: new Map<string, Row>(),
  orders: new Map<string, Row>(),
  order_settlement_splits: new Map<string, Row>(),
  restaurant_payout_accounts: new Map<string, Row>(),
  seq: 0,
};

function nextUuid(): string {
  db.seq += 1;
  return `99999999-9999-4999-8999-${String(db.seq).padStart(12, "0")}`;
}

function resetDb() {
  db.users.clear();
  db.restaurants.clear();
  db.menu_items.clear();
  db.orders.clear();
  db.order_settlement_splits.clear();
  db.restaurant_payout_accounts.clear();
  db.seq = 0;

  db.users.set(ADMIN.id, { ...ADMIN });
  db.users.set(DRIVER.id, { ...DRIVER, driver_status: "APPROVED" });
  db.users.set(OWNER_ID, { ...DEV_SEED_USERS.merchant });

  db.restaurants.set(REST_A_ID, {
    id: REST_A_ID,
    owner_user_id: OWNER_ID,
    name: "Sri Lakshmi Tiffin Center",
    area: "Benz Circle",
    address: "MG Road",
    lat: 16.4978,
    lng: 80.6565,
    qr_token_version: 1,
    settlement_mode: "ledger_manual",
    payu_child_merchant_key: null,
    payout_account_holder: "Lakshmi Foods",
    payout_upi_id: "srilakshmi@okaxis",
    payout_bank_last4: null,
    payout_ifsc: null,
    is_open: true,
    avg_prep_mins: 15,
  });

  db.restaurants.set(REST_B_ID, {
    id: REST_B_ID,
    owner_user_id: OWNER_ID,
    name: "Godavari Homely Andhra Mess",
    area: "Labbipet",
    address: "Labbipet Main Rd",
    lat: 16.5018,
    lng: 80.6485,
    qr_token_version: 1,
    settlement_mode: "ledger_manual",
    payu_child_merchant_key: null,
    payout_account_holder: "Godavari Mess",
    payout_upi_id: null,
    payout_bank_last4: "4321",
    payout_ifsc: "HDFC0001234",
    is_open: true,
    avg_prep_mins: 20,
  });

  db.restaurants.set(REST_C_ID, {
    id: REST_C_ID,
    owner_user_id: OWNER_ID,
    name: "Spice Biryani Point",
    area: "Patamata",
    address: "Patamata Rd",
    lat: 16.4955,
    lng: 80.6665,
    qr_token_version: 1,
    settlement_mode: "payu_split",
    payu_child_merchant_key: "CHILD_KEY_VALID_01",
    payout_account_holder: "Spice Kitchen",
    payout_upi_id: "spice@okicici",
    payout_bank_last4: null,
    payout_ifsc: null,
    is_open: true,
    avg_prep_mins: 25,
  });

  db.orders.set(ORDER_A, {
    id: ORDER_A,
    order_code: "FD-SETA01",
    restaurant_id: REST_A_ID,
    driver_id: DRIVER.id,
    status: "QR_SCANNED_PAID",
    food_base_paise: 10000,
    food_subtotal_paise: 10500,
    delivery_base_paise: 2500,
    delivery_fee_paise: 2625,
    platform_fee_paise: 0,
    tip_paise: 0,
    total_paise: 13125,
  });
  db.orders.set(ORDER_B, {
    id: ORDER_B,
    order_code: "FD-SETB02",
    restaurant_id: REST_B_ID,
    driver_id: DRIVER.id,
    status: "QR_SCANNED_PAID",
    food_base_paise: 15000,
    food_subtotal_paise: 15750,
    delivery_base_paise: 2500,
    delivery_fee_paise: 2625,
    platform_fee_paise: 0,
    tip_paise: 500,
    total_paise: 18875,
  });
  db.orders.set(ORDER_C, {
    id: ORDER_C,
    order_code: "FD-SETC03",
    restaurant_id: REST_C_ID,
    driver_id: DRIVER.id,
    status: "DRIVER_AT_RESTAURANT",
    food_base_paise: 20000,
    food_subtotal_paise: 21000,
    delivery_base_paise: 2500,
    delivery_fee_paise: 2625,
    platform_fee_paise: 0,
    tip_paise: 0,
    total_paise: 23625,
    upi_paid_paise: 23625, pg_payment_session_id: "testorder",
    pg_payment_id: "403993715500009999",
    pickup_bill_photo_url: null,
  });

  db.order_settlement_splits.set(SPLIT_A, {
    id: SPLIT_A,
    order_id: ORDER_A,
    restaurant_id: REST_A_ID,
    driver_id: DRIVER.id,
    gross_total_paise: 13125,
    restaurant_amount_paise: 10000,
    driver_delivery_paise: 2500,
    driver_tip_paise: 0,
    platform_fee_paise: 625,
    restaurant_status: "RELEASED_ON_QR_SCAN",
    driver_status: "HELD_PENDING_DELIVERY",
    payu_split_ref: null,
    settled_at: null,
    settlement_utr: null,
    updated_at: "2027-01-01T10:00:00.000Z",
  });
  db.order_settlement_splits.set(SPLIT_B, {
    id: SPLIT_B,
    order_id: ORDER_B,
    restaurant_id: REST_B_ID,
    driver_id: DRIVER.id,
    gross_total_paise: 18875,
    restaurant_amount_paise: 15000,
    driver_delivery_paise: 2500,
    driver_tip_paise: 500,
    platform_fee_paise: 875,
    restaurant_status: "RELEASED_ON_QR_SCAN",
    driver_status: "HELD_PENDING_DELIVERY",
    payu_split_ref: null,
    settled_at: null,
    settlement_utr: null,
    updated_at: "2027-01-01T10:05:00.000Z",
  });
  db.order_settlement_splits.set(SPLIT_HELD, {
    id: SPLIT_HELD,
    order_id: ORDER_C,
    restaurant_id: REST_C_ID,
    driver_id: DRIVER.id,
    gross_total_paise: 23625,
    restaurant_amount_paise: 20000,
    driver_delivery_paise: 2500,
    driver_tip_paise: 0,
    platform_fee_paise: 1125,
    restaurant_status: "HELD_PENDING_PICKUP",
    driver_status: "HELD_PENDING_DELIVERY",
    payu_split_ref: null,
    settled_at: null,
    settlement_utr: null,
    updated_at: "2027-01-01T10:10:00.000Z",
  });
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    async rpc(name: string) {
      if (name !== "claim_payu_pickup") throw new Error(name);
      db.order_settlement_splits.get(SPLIT_HELD)!.restaurant_status = "PAYU_RELEASE_REQUESTED";
      return { data: true, error: null };
    },
    from(table: keyof typeof db) {
      const targetMap = db[table] as Map<string, Row>;
      const filters: Array<(row: Row) => boolean> = [];
      let mode: "select" | "insert" | "update" | "upsert" = "select";
      let payload: Record<string, unknown> | null = null;
      let conflictKey = "id";

      const execute = (): Row[] => {
        if ((mode === "insert" || mode === "upsert") && payload) {
          if (mode === "upsert") {
            const existing = [...targetMap.values()].find(
              (r) => r[conflictKey] === payload![conflictKey]
            );
            if (existing) {
              Object.assign(existing, payload);
              return [{ ...existing }];
            }
          }
          const id = String(payload.id ?? nextUuid());
          const row: Row = { ...payload, id };
          targetMap.set(id, row);
          return [{ ...row }];
        }
        const matched = [...targetMap.values()].filter((row) =>
          filters.every((f) => f(row))
        );
        if (mode === "update" && payload) {
          return matched.map((r) => {
            Object.assign(r, payload);
            return { ...r };
          });
        }
        return matched.map((r) => ({ ...r }));
      };

      const query = {
        select() {
          return query;
        },
        insert(data: Record<string, unknown>) {
          mode = "insert";
          payload = data;
          return query;
        },
        upsert(data: Record<string, unknown>, opts?: { onConflict?: string }) {
          mode = "upsert";
          payload = data;
          if (opts?.onConflict) conflictKey = opts.onConflict;
          return query;
        },
        update(data: Record<string, unknown>) {
          mode = "update";
          payload = data;
          return query;
        },
        eq(col: string, val: unknown) {
          filters.push((row) => row[col] === val);
          return query;
        },
        in(col: string, vals: unknown[]) {
          filters.push((row) => vals.includes(row[col]));
          return query;
        },
        order() {
          return query;
        },
        limit() {
          return query;
        },
        async maybeSingle() {
          return { data: execute()[0] ?? null, error: null };
        },
        async single() {
          return { data: execute()[0] ?? null, error: null };
        },
        then(
          resolve: (val: { data: Row[]; error: null; count: number }) => unknown,
          reject?: (err: unknown) => unknown
        ) {
          const rows = execute();
          return Promise.resolve({
            data: rows,
            error: null,
            count: rows.length,
          }).then(resolve, reject);
        },
      };
      return query;
    },
  }),
}));

async function authHeaders(user: typeof ADMIN) {
  const token = await signDevSessionToken(user);
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}

describe("Global PayU Split gating & /admin/finance UTR settlement recording", () => {
  beforeEach(() => {
    resetDb();
    resetRateLimitStore();
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("DEV_AUTH_SECRET", "settlement-test-dev-secret-1234567890");
    vi.stubEnv("QR_HMAC_SECRET", "synthetic-qr-hmac-secret-for-tests-32b");
    vi.stubEnv("QR_SIGNING_SECRET", "synthetic-qr-signing-secret-v1");
    delete process.env.PAYU_SPLIT_ENABLED;
    delete process.env.PAYU_MERCHANT_KEY;
    delete process.env.PAYU_MERCHANT_SALT;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("creates every new restaurant with settlement_mode='ledger_manual' and payu_child_merchant_key=null", async () => {
    const res = await createRestaurant(
      new Request("https://food-direct-rosy.vercel.app/api/admin/restaurants", {
        method: "POST",
        headers: await authHeaders(ADMIN),
        body: JSON.stringify({
          name: "New Kitchen",
          area: "Benz Circle",
          address: "MG Road, Vijayawada",
          lat: 16.5,
          lng: 80.65,
          owner_user_id: OWNER_ID,
        }),
      })
    );
    expect(res.status).toBe(201);
    const json = (await res.json()) as {
      restaurant: {
        settlement_mode: string;
        payu_child_merchant_key: string | null;
      };
    };
    expect(json.restaurant.settlement_mode).toBe("ledger_manual");
    expect(json.restaurant.payu_child_merchant_key).toBeNull();
  });

  it("strictly gates payu_split updates on PAYU_SPLIT_ENABLED, server PayU creds, and valid child key", async () => {
    // 1. Server disabled -> GET reports payu_split_server_enabled=false
    const getRes = await getRestaurant(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/restaurants/${REST_A_ID}`,
        { headers: await authHeaders(ADMIN) }
      ),
      { params: Promise.resolve({ id: REST_A_ID }) }
    );
    expect(getRes.status).toBe(200);
    expect(
      ((await getRes.json()) as { payu_split_server_enabled: boolean })
        .payu_split_server_enabled
    ).toBe(false);

    // 2. PATCH payu_split while server flag off -> 400 PAYU_SPLIT_NOT_READY
    const blockedOff = await patchRestaurant(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/restaurants/${REST_A_ID}`,
        {
          method: "PATCH",
          headers: await authHeaders(ADMIN),
          body: JSON.stringify({
            settlement_mode: "payu_split",
            payu_child_merchant_key: "CHILD_KEY_SYNTH_01",
          }),
        }
      ),
      { params: Promise.resolve({ id: REST_A_ID }) }
    );
    expect(blockedOff.status).toBe(400);
    expect(((await blockedOff.json()) as { code: string }).code).toBe(
      "PAYU_SPLIT_NOT_READY"
    );

    vi.stubEnv("PAYU_CHILD_MIDS", '{"CHILD_KEY_SYNTH_01":"1234"}');
    // 3. Enable server config, but omit child key -> still 400
    vi.stubEnv("PAYU_SPLIT_ENABLED", "true");
    vi.stubEnv("PAYU_MERCHANT_KEY", "SYNTH_KEY");
    vi.stubEnv("PAYU_MERCHANT_SALT", "SYNTH_SALT");

    const blockedNoKey = await patchRestaurant(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/restaurants/${REST_A_ID}`,
        {
          method: "PATCH",
          headers: await authHeaders(ADMIN),
          body: JSON.stringify({ settlement_mode: "payu_split" }),
        }
      ),
      { params: Promise.resolve({ id: REST_A_ID }) }
    );
    expect(blockedNoKey.status).toBe(400);
    expect(((await blockedNoKey.json()) as { code: string }).code).toBe(
      "PAYU_SPLIT_NOT_READY"
    );

    // 4. All prerequisites present -> succeeds
    const allowed = await patchRestaurant(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/restaurants/${REST_A_ID}`,
        {
          method: "PATCH",
          headers: await authHeaders(ADMIN),
          body: JSON.stringify({
            settlement_mode: "payu_split",
            payu_child_merchant_key: "CHILD_KEY_SYNTH_01",
          }),
        }
      ),
      { params: Promise.resolve({ id: REST_A_ID }) }
    );
    expect(allowed.status).toBe(200);
    expect(db.restaurants.get(REST_A_ID)?.settlement_mode).toBe("payu_split");

    // 5. Clearing child key resets settlement_mode back to ledger_manual automatically
    const cleared = await patchRestaurant(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/restaurants/${REST_A_ID}`,
        {
          method: "PATCH",
          headers: await authHeaders(ADMIN),
          body: JSON.stringify({ payu_child_merchant_key: null }),
        }
      ),
      { params: Promise.resolve({ id: REST_A_ID }) }
    );
    expect(cleared.status).toBe(200);
    expect(db.restaurants.get(REST_A_ID)?.settlement_mode).toBe("ledger_manual");
  });

  it.each(["accepted", "split_failed", "invalid_mid", "wrong_amount", "timeout"])(
    "reserves automatic pickup and validates PayU response: %s", async (scenario) => {
    const success = scenario === "accepted";
    vi.stubEnv("PAYMENT_MODE", "sandbox");
    vi.stubEnv("PAYU_MODE", "test");
    vi.stubEnv("PAYMENT_GATEWAY", "payu");
    vi.stubEnv("PAYU_CHILD_MIDS", '{"CHILD_KEY_VALID_01":"7890"}');
    vi.stubEnv("PAYU_SPLIT_ENABLED", "true");
    vi.stubEnv("PAYU_MERCHANT_KEY", "SYNTH_KEY");
    vi.stubEnv("PAYU_MERCHANT_SALT", "SYNTH_SALT");

    expect(
      canExecutePayuSplit({
        settlementMode: "payu_split",
        childMerchantKey: null,
        mihpayid: "123",
        requireMihpayid: true,
      }).allowed
    ).toBe(false);

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ status: 1, transaction_details: {
        testorder: { txnid: "testorder", status: "success", unmappedstatus: "captured",
          mihpayid: "403993715500009999", amt: "236.25", amount: "236.25" },
      }}))
      .mockResolvedValueOnce(Response.json(scenario !== "split_failed" ? {
        status: 1, splitStatus: "success", splitSegments: [
          { merchantKey: "CHILD_KEY_VALID_01", txnId: "FD-SETC03_REST", amount: scenario === "wrong_amount" ? 199 : 200 },
        ],
      } : { status: 0 }));
    if (scenario === "timeout") fetchSpy.mockRejectedValueOnce(new Error("timeout"));
    else fetchSpy.mockResolvedValueOnce(Response.json(scenario === "invalid_mid"
      ? { status: 1, msg: "Invalid childMid and payuId" }
      : { status: 0, msg: "Release request is accepted" }));

    const noCall = await triggerPayuSplitReleaseIfEnabled({
      orderCode: "FD-NOCALL",
      settlementMode: "ledger_manual",
      childMerchantKey: null,
      mihpayid: "123",
      restaurantAmountPaise: 10000,
    });
    expect(noCall.triggered).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    const tokenC = generateRestaurantPickupQrToken(REST_C_ID, 1);
    const res = await pickupScan(
      new Request(
        `https://food-direct-rosy.vercel.app/api/orders/${ORDER_C}/pickup-scan`,
        {
          method: "POST",
          headers: await authHeaders(DRIVER),
          body: JSON.stringify({
            qr_token: tokenC,
            lat: 16.4955,
            lng: 80.6665,
            accuracy_m: 10,
          }),
        }
      ),
      { params: Promise.resolve({ id: ORDER_C }) }
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      payu_split_ref: string | null;
      payu_split_triggered: boolean;
      split: { restaurant_status: string; payu_split_ref: string | null };
    };
    expect(fetchSpy).toHaveBeenCalledTimes(["split_failed", "wrong_amount"].includes(scenario) ? 2 : 3);
    const forms = fetchSpy.mock.calls.map(([, options]) => new URLSearchParams(String(options?.body)));
    expect(forms[1].get("command")).toBe("payment_split");
    expect(JSON.parse(forms[1].get("var1")!).splitInfo.CHILD_KEY_VALID_01).toMatchObject({
      aggregatorSubAmt: "200.00", aggregatorCharges: "36.25",
    });
    if (success) {
      expect(forms[2].get("command")).toBe("release_settlement");
      expect(forms[2].get("var2")).toBe("7890");
    }
    expect(json.payu_split_triggered).toBe(success);
    expect(json.split.restaurant_status).toBe("PAYU_RELEASE_REQUESTED");
    expect(json.split.payu_split_ref).toBe(success ? "FD-SETC03_REST" : null);
  });

  it("lists settlements without leaking raw child key and records settlement_utr + settled_at for every restaurant", async () => {
    const listRes = await listSettlements(
      new Request("https://food-direct-rosy.vercel.app/api/admin/settlements", {
        headers: await authHeaders(ADMIN),
      })
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      settlements: Array<Record<string, unknown>>;
    };
    expect(listJson.settlements).toHaveLength(3);
    for (const s of listJson.settlements) {
      expect(s.payu_child_merchant_key).toBeUndefined();
    }

    // Cannot settle HELD_PENDING_PICKUP
    const heldRes = await settleSplit(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/settlements/${SPLIT_HELD}/settle`,
        {
          method: "POST",
          headers: await authHeaders(ADMIN),
          body: JSON.stringify({ settlement_utr: "UTRHELD0001" }),
        }
      ),
      { params: Promise.resolve({ id: SPLIT_HELD }) }
    );
    expect(heldRes.status).toBe(409);

    // Too-short UTR rejected with 400
    const badUtrRes = await settleSplit(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/settlements/${SPLIT_A}/settle`,
        {
          method: "POST",
          headers: await authHeaders(ADMIN),
          body: JSON.stringify({ settlement_utr: "12" }),
        }
      ),
      { params: Promise.resolve({ id: SPLIT_A }) }
    );
    expect(badUtrRes.status).toBe(400);

    // Settle Restaurant A pending split
    const settleARes = await settleSplit(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/settlements/${SPLIT_A}/settle`,
        {
          method: "POST",
          headers: await authHeaders(ADMIN),
          body: JSON.stringify({ settlement_utr: "UTRA20270101" }),
        }
      ),
      { params: Promise.resolve({ id: SPLIT_A }) }
    );
    expect(settleARes.status).toBe(200);
    const settledA = (
      (await settleARes.json()) as {
        settlement: {
          restaurant_status: string;
          settlement_utr: string;
          settled_at: string;
        };
      }
    ).settlement;
    expect(settledA.restaurant_status).toBe("SETTLED");
    expect(settledA.settlement_utr).toBe("UTRA20270101");
    expect(Date.parse(settledA.settled_at)).toBeGreaterThan(0);

    // Settle Restaurant B pending split
    const settleBRes = await settleSplit(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/settlements/${SPLIT_B}/settle`,
        {
          method: "POST",
          headers: await authHeaders(ADMIN),
          body: JSON.stringify({ settlement_utr: "UTRB20270101" }),
        }
      ),
      { params: Promise.resolve({ id: SPLIT_B }) }
    );
    expect(settleBRes.status).toBe(200);
    const settledB = (
      (await settleBRes.json()) as {
        settlement: {
          restaurant_status: string;
          settlement_utr: string;
          settled_at: string;
        };
      }
    ).settlement;
    expect(settledB.restaurant_status).toBe("SETTLED");
    expect(settledB.settlement_utr).toBe("UTRB20270101");
    expect(Date.parse(settledB.settled_at)).toBeGreaterThan(0);

    // Duplicate settle rejected with 409 ALREADY_SETTLED
    const dupRes = await settleSplit(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/settlements/${SPLIT_A}/settle`,
        {
          method: "POST",
          headers: await authHeaders(ADMIN),
          body: JSON.stringify({ settlement_utr: "UTRADUP9999" }),
        }
      ),
      { params: Promise.resolve({ id: SPLIT_A }) }
    );
    expect(dupRes.status).toBe(409);
    expect(((await dupRes.json()) as { code: string }).code).toBe(
      "ALREADY_SETTLED"
    );
  });
});
