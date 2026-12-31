import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as cancelOrder } from "@/app/api/orders/[id]/cancel/route";
import { POST as pickupScan } from "@/app/api/orders/[id]/pickup-scan/route";
import { POST as verifyOtp } from "@/app/api/orders/[id]/verify-otp/route";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";
import {
  buildPayuPaymentSplitRequest,
  buildPayuReleaseSettlementPayload,
  computeOrderSettlementSplit,
  isPayuSplitEnabled,
} from "@/lib/payments/payu-split";
import { validateTipPaise } from "@/lib/pricing";
import { resetRateLimitStore } from "@/lib/rate-limit";
import {
  evaluatePickupProximity,
  generateRestaurantPickupQrToken,
  parseAndVerifyRestaurantPickupQr,
} from "@/lib/restaurant-qr";

const CUSTOMER = DEV_SEED_USERS.customer;
const DRIVER = DEV_SEED_USERS.driver;
const REST_A_ID = "a1111111-1111-4111-8111-111111111101";
const REST_B_ID = "a1111111-1111-4111-8111-111111111102";
const ORDER_PICKUP_ID = "e1111111-1111-4111-8111-111111110001";
const ORDER_OTP_ID = "e1111111-1111-4111-8111-111111110002";
const ORDER_CANCEL_ID = "e1111111-1111-4111-8111-111111110003";

interface Row extends Record<string, unknown> {
  id?: string;
}

const db = {
  users: new Map<string, Row>(),
  restaurants: new Map<string, Row>(),
  orders: new Map<string, Row>(),
  order_delivery_otps: new Map<string, Row>(),
  order_settlement_splits: new Map<string, Row>(),
  payout_transfers: new Map<string, Row>(),
  wallet_accounts: new Map<string, Row>(),
  wallet_ledger: new Map<string, Row>(),
  seq: 0,
};

function nextUuid(): string {
  db.seq += 1;
  return `88888888-8888-4888-8888-${String(db.seq).padStart(12, "0")}`;
}

function resetDb() {
  db.users.clear();
  db.restaurants.clear();
  db.orders.clear();
  db.order_delivery_otps.clear();
  db.order_settlement_splits.clear();
  db.payout_transfers.clear();
  db.wallet_accounts.clear();
  db.wallet_ledger.clear();
  db.seq = 0;

  db.users.set(CUSTOMER.id, { ...CUSTOMER });
  db.users.set(DRIVER.id, { ...DRIVER, driver_status: "APPROVED" });

  db.wallet_accounts.set(CUSTOMER.id, {
    id: `w-${CUSTOMER.id}`,
    user_id: CUSTOMER.id,
    cached_balance_paise: 0,
    held_balance_paise: 0,
  });
  db.wallet_accounts.set(DRIVER.id, {
    id: `w-${DRIVER.id}`,
    user_id: DRIVER.id,
    cached_balance_paise: 0,
    held_balance_paise: 0,
  });

  db.restaurants.set(REST_A_ID, {
    id: REST_A_ID,
    name: "Sri Lakshmi Tiffin Center",
    lat: 16.4978,
    lng: 80.6565,
    qr_token_version: 1,
    payu_child_merchant_key: null,
    settlement_mode: "ledger_manual",
    pg_beneficiary_id: null,
  });
  db.restaurants.set(REST_B_ID, {
    id: REST_B_ID,
    name: "Godavari Homely Andhra Mess",
    lat: 16.5018,
    lng: 80.6485,
    qr_token_version: 1,
    payu_child_merchant_key: null,
    settlement_mode: "ledger_manual",
    pg_beneficiary_id: null,
  });

  // Total = food_base 10000 + food_gst 500 + delivery_base 2500 + delivery_gst 125 + tip 2000 = 15125
  db.orders.set(ORDER_PICKUP_ID, {
    id: ORDER_PICKUP_ID,
    order_code: "FD-SPLIT1",
    customer_id: CUSTOMER.id,
    restaurant_id: REST_A_ID,
    driver_id: DRIVER.id,
    status: "DRIVER_AT_RESTAURANT",
    food_base_paise: 10000,
    food_gst_paise: 500,
    food_subtotal_paise: 10500,
    delivery_base_paise: 2500,
    delivery_gst_paise: 125,
    delivery_fee_paise: 2625,
    platform_fee_paise: 0,
    tip_paise: 2000,
    wallet_used_paise: 0,
    upi_paid_paise: 15125,
    total_paise: 15125,
    pg_payment_id: "403993715500001122",
    pickup_bill_photo_url: null,
  });

  db.orders.set(ORDER_OTP_ID, {
    id: ORDER_OTP_ID,
    order_code: "FD-TIP001",
    customer_id: CUSTOMER.id,
    restaurant_id: REST_A_ID,
    driver_id: DRIVER.id,
    status: "OUT_FOR_DELIVERY",
    food_base_paise: 10000,
    food_gst_paise: 500,
    food_subtotal_paise: 10500,
    delivery_base_paise: 2500,
    delivery_gst_paise: 125,
    delivery_fee_paise: 2625,
    platform_fee_paise: 0,
    tip_paise: 3000,
    wallet_used_paise: 0,
    upi_paid_paise: 15625,
    total_paise: 15625,
    handover_photo_url: "evidence/handover.jpg",
    handover_mode: "ALL_ITEMS_CONFIRMED",
    otp_unlocked_at: new Date().toISOString(),
  });
  db.order_delivery_otps.set(ORDER_OTP_ID, {
    id: ORDER_OTP_ID,
    order_id: ORDER_OTP_ID,
    otp_code: "4821",
    otp_type: "DELIVERY",
    failed_attempts: 0,
    locked_until: null,
  });
  db.order_settlement_splits.set(ORDER_OTP_ID, {
    id: nextUuid(),
    order_id: ORDER_OTP_ID,
    restaurant_id: REST_A_ID,
    driver_id: DRIVER.id,
    gross_total_paise: 15625,
    restaurant_amount_paise: 10000,
    driver_delivery_paise: 2500,
    driver_tip_paise: 3000,
    platform_fee_paise: 125,
    restaurant_status: "RELEASED_ON_QR_SCAN",
    driver_status: "HELD_PENDING_DELIVERY",
  });

  db.orders.set(ORDER_CANCEL_ID, {
    id: ORDER_CANCEL_ID,
    order_code: "FD-CANCIP",
    customer_id: CUSTOMER.id,
    restaurant_id: REST_A_ID,
    driver_id: DRIVER.id,
    status: "DRIVER_ASSIGNED",
    food_base_paise: 10000,
    food_gst_paise: 500,
    food_subtotal_paise: 10500,
    delivery_base_paise: 2500,
    delivery_gst_paise: 125,
    delivery_fee_paise: 2625,
    platform_fee_paise: 0,
    tip_paise: 2500,
    wallet_used_paise: 0,
    upi_paid_paise: 15625,
    total_paise: 15625,
    cancel_stage: null,
    accepted_at: new Date(Date.now() - 120_000).toISOString(),
    created_at: new Date(Date.now() - 180_000).toISOString(),
  });
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    async rpc(fn: string, args: Record<string, unknown>) {
      if (fn === "credit_wallet_atomic") {
        const userId = String(args.p_user_id);
        const amount = Number(args.p_amount_paise);
        const key = String(args.p_idempotency_key);
        const existing = [...db.wallet_ledger.values()].find(
          (r) => r.idempotency_key === key
        );
        if (existing) return { data: existing, error: null };
        const w = db.wallet_accounts.get(userId);
        if (!w) return { data: null, error: { message: "WALLET_NOT_FOUND" } };
        w.cached_balance_paise = Number(w.cached_balance_paise) + amount;
        const led: Row = {
          id: nextUuid(),
          wallet_id: w.id,
          user_id: userId,
          order_id: args.p_order_id ?? null,
          entry_type: args.p_entry_type,
          amount_paise: amount,
          balance_after_paise: w.cached_balance_paise,
          note: args.p_note ?? null,
          idempotency_key: key,
        };
        db.wallet_ledger.set(led.id!, led);
        return { data: led, error: null };
      }
      return { data: null, error: { message: `Unhandled rpc: ${fn}` } };
    },
    from(table: keyof typeof db) {
      const targetMap = db[table] as Map<string, Row>;
      const filters: Array<(row: Row) => boolean> = [];
      let mode: "select" | "insert" | "update" | "upsert" = "select";
      let payload: Record<string, unknown> | null = null;
      let conflictKey = "id";

      const apply = () =>
        [...targetMap.values()].filter((row) => filters.every((f) => f(row)));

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
        const matched = apply();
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
        async maybeSingle() {
          return { data: execute()[0] ?? null, error: null };
        },
        async single() {
          return { data: execute()[0] ?? null, error: null };
        },
        then(
          resolve: (val: { data: Row[]; error: null }) => unknown,
          reject?: (err: unknown) => unknown
        ) {
          return Promise.resolve({ data: execute(), error: null }).then(
            resolve,
            reject
          );
        },
      };
      return query;
    },
  }),
}));

async function authHeaders(user: typeof CUSTOMER) {
  const token = await signDevSessionToken(user);
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}

describe("Tips, Individual Restaurant QRs & Atomic 3-Way Splits", () => {
  beforeEach(() => {
    resetDb();
    resetRateLimitStore();
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("DEV_AUTH_SECRET", "split-test-dev-secret-1234567890");
    vi.stubEnv("QR_SIGNING_SECRET", "synthetic-qr-signing-secret-v1");
    delete process.env.PAYU_SPLIT_ENABLED;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("validates tip_paise bounds (0 or 100..50000 integer) with zero cut/tax", () => {
    expect(validateTipPaise(undefined)).toBe(0);
    expect(validateTipPaise(0)).toBe(0);
    expect(validateTipPaise(1000)).toBe(1000);
    expect(validateTipPaise(50000)).toBe(50000);
    expect(() => validateTipPaise(-100)).toThrow();
    expect(() => validateTipPaise(50)).toThrow();
    expect(() => validateTipPaise(50001)).toThrow();
    expect(() => validateTipPaise(10.5)).toThrow();
  });

  it("computes exact 3-way split invariant and defaults PAYU_SPLIT_ENABLED=false", () => {
    expect(isPayuSplitEnabled()).toBe(false);
    const split = computeOrderSettlementSplit({
      food_base_paise: 10000,
      food_subtotal_paise: 10500,
      delivery_base_paise: 2500,
      delivery_fee_paise: 2625,
      platform_fee_paise: 0,
      tip_paise: 2000,
      total_paise: 15125,
    });
    expect(
      split.restaurant_amount_paise +
        split.driver_delivery_paise +
        split.driver_tip_paise +
        split.platform_fee_paise
    ).toBe(split.gross_total_paise);
    expect(split.driver_tip_paise).toBe(2000);

    const payuReq = buildPayuPaymentSplitRequest({
      childMerchantKey: "CHILD_KEY_SYNTH",
      restaurantAmountPaise: 10000,
      platformAmountPaise: 625,
      orderCode: "FD-SPLIT1",
    });
    expect(payuReq.api_version).toBe("7");
    expect(payuReq.splitRequest.splitInfo.CHILD_KEY_SYNTH?.aggregatorSubAmt).toBe(
      "100.00"
    );

    const rel = buildPayuReleaseSettlementPayload({
      key: "SYNTH_KEY",
      salt: "SYNTH_SALT",
      mihpayid: "123456",
      splitTxnid: "FD-SPLIT1_REST",
      amountPaise: 10000,
      mode: "test",
    });
    expect(rel.url).toBe("https://test.payu.in/merchant/postservice?form=2");
    expect(rel.form.hash).toBe(
      crypto
        .createHash("sha512")
        .update("SYNTH_KEY|release_payment|123456|SYNTH_SALT", "utf8")
        .digest("hex")
    );
  });

  it("verifies individual FDQR1 tokens, rejects wrong restaurant/rotated version, checks proximity, and keeps duplicate scans idempotent", async () => {
    const tokenA_v1 = generateRestaurantPickupQrToken(REST_A_ID, 1);
    const tokenB_v1 = generateRestaurantPickupQrToken(REST_B_ID, 1);
    expect(parseAndVerifyRestaurantPickupQr(tokenA_v1)).toEqual({
      valid: true,
      restaurantId: REST_A_ID,
      version: 1,
    });
    expect(parseAndVerifyRestaurantPickupQr(`${tokenA_v1.slice(0, -1)}0`).valid).toBe(
      false
    );

    // Wrong restaurant QR -> 403 INVALID_RESTAURANT_QR
    const wrongRes = await pickupScan(
      new Request(
        `https://food-direct-rosy.vercel.app/api/orders/${ORDER_PICKUP_ID}/pickup-scan`,
        {
          method: "POST",
          headers: await authHeaders(DRIVER),
          body: JSON.stringify({
            qr_token: tokenB_v1,
            lat: 16.4978,
            lng: 80.6565,
            accuracy_m: 10,
          }),
        }
      ),
      { params: Promise.resolve({ id: ORDER_PICKUP_ID }) }
    );
    expect(wrongRes.status).toBe(403);
    expect(((await wrongRes.json()) as { code?: string }).code).toBe(
      "INVALID_RESTAURANT_QR"
    );

    // Proximity block when accurate GPS > 200m
    expect(
      evaluatePickupProximity({
        driverLat: 16.51,
        driverLng: 80.6565,
        driverAccuracyM: 12,
        restaurantLat: 16.4978,
        restaurantLng: 80.6565,
      }).blocked
    ).toBe(true);

    // Valid scan releases restaurant share ONLY; driver stays HELD_PENDING_DELIVERY
    const okRes = await pickupScan(
      new Request(
        `https://food-direct-rosy.vercel.app/api/orders/${ORDER_PICKUP_ID}/pickup-scan`,
        {
          method: "POST",
          headers: await authHeaders(DRIVER),
          body: JSON.stringify({
            qr_token: tokenA_v1,
            lat: 16.4978,
            lng: 80.6565,
            accuracy_m: 10,
          }),
        }
      ),
      { params: Promise.resolve({ id: ORDER_PICKUP_ID }) }
    );
    expect(okRes.status, await okRes.clone().text()).toBe(200);
    const okJson = (await okRes.json()) as {
      already_released: boolean;
      split: { restaurant_status: string; driver_status: string; restaurant_amount_paise: number; driver_tip_paise: number };
    };
    expect(okJson.already_released).toBe(false);
    expect(okJson.split.restaurant_status).toBe("RELEASED_ON_QR_SCAN");
    expect(okJson.split.driver_status).toBe("HELD_PENDING_DELIVERY");
    expect(okJson.split.restaurant_amount_paise).toBe(10000);
    expect(okJson.split.driver_tip_paise).toBe(2000);

    // Duplicate scan is idempotent
    const dupRes = await pickupScan(
      new Request(
        `https://food-direct-rosy.vercel.app/api/orders/${ORDER_PICKUP_ID}/pickup-scan`,
        {
          method: "POST",
          headers: await authHeaders(DRIVER),
          body: JSON.stringify({
            qr_token: tokenA_v1,
            lat: 16.4978,
            lng: 80.6565,
            accuracy_m: 10,
          }),
        }
      ),
      { params: Promise.resolve({ id: ORDER_PICKUP_ID }) }
    );
    expect(dupRes.status).toBe(200);
    expect(((await dupRes.json()) as { already_released: boolean }).already_released).toBe(true);

    // Rotate restaurant A to v2; old v1 fails for A while B v1 stays valid
    const restA = db.restaurants.get(REST_A_ID)!;
    restA.qr_token_version = 2;
    db.order_settlement_splits.clear();
    const staleRes = await pickupScan(
      new Request(
        `https://food-direct-rosy.vercel.app/api/orders/${ORDER_PICKUP_ID}/pickup-scan`,
        {
          method: "POST",
          headers: await authHeaders(DRIVER),
          body: JSON.stringify({
            qr_token: tokenA_v1,
            lat: 16.4978,
            lng: 80.6565,
            accuracy_m: 10,
          }),
        }
      ),
      { params: Promise.resolve({ id: ORDER_PICKUP_ID }) }
    );
    expect(staleRes.status).toBe(403);
    expect(((await staleRes.json()) as { code?: string }).code).toBe(
      "INVALID_RESTAURANT_QR"
    );
    expect(parseAndVerifyRestaurantPickupQr(tokenB_v1).valid).toBe(true);
  });

  it("credits 100% of tip on Delivery OTP and refunds 100% of tip on post-accept cancellation", async () => {
    const otpRes = await verifyOtp(
      new Request(
        `https://food-direct-rosy.vercel.app/api/orders/${ORDER_OTP_ID}/verify-otp`,
        {
          method: "POST",
          headers: await authHeaders(DRIVER),
          body: JSON.stringify({ delivery_otp: "4821" }),
        }
      ),
      { params: Promise.resolve({ id: ORDER_OTP_ID }) }
    );
    expect(otpRes.status).toBe(200);
    const otpJson = (await otpRes.json()) as {
      earned_paise: number;
      delivery_earning_paise: number;
      tip_paise: number;
    };
    expect(otpJson.delivery_earning_paise).toBe(2500);
    expect(otpJson.tip_paise).toBe(3000);
    expect(otpJson.earned_paise).toBe(5500);
    expect(db.wallet_accounts.get(DRIVER.id)?.cached_balance_paise).toBe(5500);
    expect(
      [...db.order_settlement_splits.values()].find(
        (s) => s.order_id === ORDER_OTP_ID
      )?.driver_status
    ).toBe("CREDITED_TO_WALLET");

    // Post-accept cancellation keeps TRAVEL_COMP = delivery_base (2500) and refunds 100% tip (2500) to customer
    const cancelRes = await cancelOrder(
      new Request(
        `https://food-direct-rosy.vercel.app/api/orders/${ORDER_CANCEL_ID}/cancel`,
        {
          method: "POST",
          headers: await authHeaders(CUSTOMER),
        }
      ),
      { params: Promise.resolve({ id: ORDER_CANCEL_ID }) }
    );
    expect(cancelRes.status).toBe(200);
    const cancelJson = (await cancelRes.json()) as {
      customer_refund_paise: number;
      driver_travel_comp_paise: number;
    };
    expect(cancelJson.customer_refund_paise).toBe(2500);
    expect(cancelJson.driver_travel_comp_paise).toBe(2500);
    expect(db.wallet_accounts.get(CUSTOMER.id)?.cached_balance_paise).toBe(2500);
  });
});
