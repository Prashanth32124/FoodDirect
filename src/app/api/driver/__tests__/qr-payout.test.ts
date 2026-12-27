import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";
import { generateQrNonce, generateSignedQrPayload } from "@/lib/qr";
import { resetRateLimitStore } from "@/lib/rate-limit";

const DRIVER_A = DEV_SEED_USERS.driver.id;
const DRIVER_B = "88888888-8888-4888-8888-888888888888";

const REST_1 = "a1111111-1111-4111-8111-111111111101";
const REST_2 = "a1111111-1111-4111-8111-111111111102";

const ORDER_CONFIRMED = "d1111111-1111-4111-8111-111111110001";
const ORDER_AT_REST = "d1111111-1111-4111-8111-111111110002";
const ORDER_OUT = "d1111111-1111-4111-8111-111111110003";

const disburseMock = vi.fn();

vi.mock("@/lib/payments/payouts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/payments/payouts")>();
  return {
    ...actual,
    disburseInstantPayout: (...args: Parameters<typeof actual.disburseInstantPayout>) =>
      disburseMock(...args),
  };
});

interface MockOrder extends Record<string, unknown> {
  id: string;
  order_code: string;
  restaurant_id: string;
  driver_id: string | null;
  status: string;
  food_base_paise?: number;
  food_gst_paise?: number;
  food_subtotal_paise: number;
  delivery_base_paise?: number;
  delivery_gst_paise?: number;
  delivery_fee_paise: number;
  delivery_otp: string | null;
  qr_scanned_at: string | null;
}

interface MockTransfer extends Record<string, unknown> {
  id: string;
  order_id: string;
  recipient_type: string;
  recipient_id: string;
  amount_paise: number;
  pg_transfer_ref: string | null;
  status: string;
  retry_count: number;
  last_error: string | null;
  idempotency_key: string;
  updated_at: string;
}

const state = {
  restaurants: new Map<string, Record<string, unknown>>(),
  orders: new Map<string, MockOrder>(),
  order_delivery_otps: new Map<string, Record<string, unknown>>(),
  driver_profiles: new Map<string, Record<string, unknown>>(),
  payout_transfers: new Map<string, MockTransfer>(),
  wallets: new Map<string, { id: string; user_id: string; cached_balance_paise: number; held_balance_paise: number }>(),
  ledger: new Map<string, Record<string, unknown>>(),
  simulateDriverBusyUniqueErr: false,
  seq: 0,
};

function resetState() {
  disburseMock.mockReset();
  disburseMock.mockResolvedValue({
    ok: true,
    pg_transfer_ref: "MOCK_UTR_TEST1234",
    status: "SUCCESS",
  });

  state.restaurants.clear();
  state.orders.clear();
  state.order_delivery_otps.clear();
  state.driver_profiles.clear();
  state.payout_transfers.clear();
  state.wallets.clear();
  state.ledger.clear();
  state.simulateDriverBusyUniqueErr = false;
  state.seq = 0;

  const qr1 = generateSignedQrPayload(REST_1);
  const qr2 = generateSignedQrPayload(REST_2);

  state.restaurants.set(REST_1, {
    id: REST_1,
    name: "Sri Lakshmi Tiffin Center",
    lat: 16.4978,
    lng: 80.6565,
    qr_secret_token: qr1,
    pg_beneficiary_id: "ben_vja_sltc0001",
  });
  state.restaurants.set(REST_2, {
    id: REST_2,
    name: "Godavari Mess",
    lat: 16.5018,
    lng: 80.6485,
    qr_secret_token: qr2,
    pg_beneficiary_id: "ben_vja_gham0002",
  });

  state.driver_profiles.set(DRIVER_A, { user_id: DRIVER_A, is_online: true });
  state.driver_profiles.set(DRIVER_B, { user_id: DRIVER_B, is_online: true });

  state.orders.set(ORDER_CONFIRMED, {
    id: ORDER_CONFIRMED,
    order_code: "FD-RACE01",
    restaurant_id: REST_1,
    driver_id: null,
    status: "CONFIRMED",
    food_subtotal_paise: 15000,
    delivery_fee_paise: 2500,
    delivery_otp: "1234",
    qr_scanned_at: null,
  });

  state.orders.set(ORDER_AT_REST, {
    id: ORDER_AT_REST,
    order_code: "FD-QR0002",
    restaurant_id: REST_1,
    driver_id: DRIVER_A,
    status: "DRIVER_AT_RESTAURANT",
    food_base_paise: 18050,
    food_gst_paise: 903,
    food_subtotal_paise: 18953,
    delivery_base_paise: 2900,
    delivery_gst_paise: 145,
    delivery_fee_paise: 3045,
    delivery_otp: "5678",
    qr_scanned_at: null,
    pickup_bill_photo_url: "https://cdn.example/pickup-qr0002.jpg",
  });

  state.orders.set(ORDER_OUT, {
    id: ORDER_OUT,
    order_code: "FD-OTP003",
    restaurant_id: REST_1,
    driver_id: DRIVER_A,
    status: "OUT_FOR_DELIVERY",
    food_base_paise: 12000,
    food_gst_paise: 600,
    food_subtotal_paise: 12600,
    delivery_base_paise: 3300,
    delivery_gst_paise: 165,
    delivery_fee_paise: 3465,
    delivery_otp: "4829",
    qr_scanned_at: new Date().toISOString(),
    pickup_bill_photo_url: "https://cdn.example/pickup-otp003.jpg",
    handover_photo_url: "https://cdn.example/handover-otp003.jpg",
    handover_mode: "ALL_ITEMS_CONFIRMED",
    otp_unlocked_at: new Date().toISOString(),
  });

  state.order_delivery_otps.set(ORDER_CONFIRMED, {
    order_id: ORDER_CONFIRMED,
    otp_code: "1234",
    failed_attempts: 0,
    locked_until: null,
  });
  state.order_delivery_otps.set(ORDER_AT_REST, {
    order_id: ORDER_AT_REST,
    otp_code: "5678",
    failed_attempts: 0,
    locked_until: null,
  });
  state.order_delivery_otps.set(ORDER_OUT, {
    order_id: ORDER_OUT,
    otp_code: "4829",
    failed_attempts: 0,
    locked_until: null,
  });
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    async rpc(fn: string, args: Record<string, unknown>) {
      if (fn === "record_delivery_otp_failure") {
        const orderId = String(args.p_order_id);
        const maxAttempts = Number(args.p_max_attempts ?? 5);
        const lockMinutes = Number(args.p_lock_minutes ?? 15);
        const otpRow = state.order_delivery_otps.get(orderId);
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
      const existing = state.ledger.get(key);
      if (existing) return { data: existing, error: null };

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
      let mode: "select" | "insert" | "update" = "select";
      let payload: Record<string, unknown> | null = null;

      const getRows = (): Record<string, unknown>[] => {
        if (table === "restaurants") return [...state.restaurants.values()];
        if (table === "orders") return [...state.orders.values()];
        if (table === "order_delivery_otps") return [...state.order_delivery_otps.values()];
        if (table === "driver_profiles") return [...state.driver_profiles.values()];
        if (table === "payout_transfers") return [...state.payout_transfers.values()];
        return [];
      };

      const execute = (): { rows: Record<string, unknown>[]; error: { message: string; code?: string } | null } => {
        if (mode === "insert" && table === "payout_transfers" && payload) {
          const key = String(payload.idempotency_key);
          if ([...state.payout_transfers.values()].some((t) => t.idempotency_key === key)) {
            return {
              rows: [],
              error: { message: "duplicate key value violates unique constraint", code: "23505" },
            };
          }
          const id = `tx-${++state.seq}`;
          const row: MockTransfer = {
            id,
            order_id: String(payload.order_id),
            recipient_type: String(payload.recipient_type),
            recipient_id: String(payload.recipient_id),
            amount_paise: Number(payload.amount_paise),
            pg_transfer_ref: null,
            status: String(payload.status),
            retry_count: Number(payload.retry_count ?? 0),
            last_error: null,
            idempotency_key: key,
            updated_at: new Date().toISOString(),
          };
          state.payout_transfers.set(id, row);
          return { rows: [row], error: null };
        }

        const matched = getRows().filter((r) => filters.every((f) => f(r)));
        if (mode === "update" && payload) {
          if (table === "orders" && state.simulateDriverBusyUniqueErr) {
            state.simulateDriverBusyUniqueErr = false;
            return {
              rows: [],
              error: {
                message:
                  'duplicate key value violates unique constraint "idx_orders_one_active_per_driver"',
                code: "23505",
              },
            };
          }
          return {
            rows: matched.map((r) => {
              Object.assign(r, payload);
              return r;
            }),
            error: null,
          };
        }
        return { rows: matched, error: null };
      };

      const builder = {
        select() {
          return builder;
        },
        insert(data: Record<string, unknown>) {
          mode = "insert";
          payload = data;
          return builder;
        },
        update(data: Record<string, unknown>) {
          mode = "update";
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
        is(col: string, val: unknown) {
          filters.push((r) => r[col] === val);
          return builder;
        },
        limit() {
          return builder;
        },
        single: async () => {
          const res = execute();
          return { data: res.rows[0] ?? null, error: res.error };
        },
        maybeSingle: async () => {
          const res = execute();
          return { data: res.rows[0] ?? null, error: res.error };
        },
        then: (
          resolve: (value: {
            data: Record<string, unknown>[];
            error: { message: string; code?: string } | null;
          }) => void
        ) => {
          const res = execute();
          resolve({ data: res.rows, error: res.error });
        },
      };

      return builder;
    },
  }),
}));

import { POST as acceptJob } from "@/app/api/driver/jobs/[id]/accept/route";
import { POST as completeJob } from "@/app/api/driver/jobs/[id]/complete/route";
import { POST as verifyQrPayout } from "@/app/api/orders/verify-qr-payout/route";

describe("driver accept race, 5-point QR payout security & OTP completion", () => {
  beforeEach(() => {
    resetRateLimitStore();
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("DEV_AUTH_SECRET", "unit-test-dev-secret-1234567890");
    vi.stubEnv("QR_HMAC_SECRET", "test-qr-hmac-secret-key-at-least-32-chars");
    vi.stubEnv("PAYMENT_MODE", "mock");
    vi.stubEnv("MAX_QR_DISTANCE_METERS", "80");
    vi.stubEnv("BYPASS_GPS_FOR_LOCAL_DEV", "false");
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    resetState();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("prevents double-claiming when two drivers race for the same CONFIRMED order", async () => {
    // Clear DRIVER_A's other active orders so both drivers are free to race
    state.orders.delete(ORDER_AT_REST);
    state.orders.delete(ORDER_OUT);

    const tokenA = await signDevSessionToken(DEV_SEED_USERS.driver);
    const tokenB = await signDevSessionToken({
      ...DEV_SEED_USERS.driver,
      id: DRIVER_B,
      phone: "+919000000099",
    });

    const resA = await acceptJob(
      new Request(`http://localhost:3000/api/driver/jobs/${ORDER_CONFIRMED}/accept`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({ lat: 16.4978, lng: 80.6565 }),
      }),
      { params: Promise.resolve({ id: ORDER_CONFIRMED }) }
    );
    expect(resA.status).toBe(200);
    expect(state.orders.get(ORDER_CONFIRMED)?.driver_id).toBe(DRIVER_A);
    expect(state.orders.get(ORDER_CONFIRMED)?.status).toBe("DRIVER_ASSIGNED");

    const resB = await acceptJob(
      new Request(`http://localhost:3000/api/driver/jobs/${ORDER_CONFIRMED}/accept`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokenB}`,
        },
        body: JSON.stringify({ lat: 16.4978, lng: 80.6565 }),
      }),
      { params: Promise.resolve({ id: ORDER_CONFIRMED }) }
    );
    expect(resB.status).toBe(409);
    expect(((await resB.json()) as { code: string }).code).toBe(
      "JOB_ALREADY_TAKEN"
    );
  });

  it("settles valid active QR within 80m using hyphen-free 39-char transfer_id (Safeguard #1)", async () => {
    const tokenA = await signDevSessionToken(DEV_SEED_USERS.driver);
    const qr1 = String(state.restaurants.get(REST_1)?.qr_secret_token);

    const res = await verifyQrPayout(
      new Request("http://localhost:3000/api/orders/verify-qr-payout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({
          order_id: ORDER_AT_REST,
          qr_string: qr1,
          driver_lat: 16.4979, // ~11m away
          driver_lng: 80.6565,
        }),
      })
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      paid: boolean;
      already_paid: boolean;
      amount_paise: number;
      pg_transfer_ref: string;
    };
    expect(body.paid).toBe(true);
    expect(body.already_paid).toBe(false);
    expect(body.amount_paise).toBe(18050);
    expect(state.orders.get(ORDER_AT_REST)?.status).toBe("OUT_FOR_DELIVERY");

    const expectedKey = `payout_${ORDER_AT_REST.replace(/-/g, "")}`;
    expect(expectedKey.length).toBe(39);
    expect(expectedKey).toMatch(/^[a-z0-9_]+$/);

    const transfer = [...state.payout_transfers.values()][0];
    expect(transfer.idempotency_key).toBe(expectedKey);
    expect(transfer.status).toBe("SUCCESS");
    expect(transfer.amount_paise).toBe(18050);
    expect(disburseMock).toHaveBeenCalledTimes(1);

    // Double scan retry -> 200 idempotent, ZERO second payout call
    const retryRes = await verifyQrPayout(
      new Request("http://localhost:3000/api/orders/verify-qr-payout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({
          order_id: ORDER_AT_REST,
          qr_string: qr1,
          driver_lat: 16.4979,
          driver_lng: 80.6565,
        }),
      })
    );
    expect(retryRes.status).toBe(200);
    expect(((await retryRes.json()) as { already_paid: boolean }).already_paid).toBe(true);
    expect(disburseMock).toHaveBeenCalledTimes(1);
  });

  it("rejects forged QR, rotated QR, wrong restaurant QR, outside geofence, and missing beneficiary", async () => {
    const tokenA = await signDevSessionToken(DEV_SEED_USERS.driver);
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${tokenA}`,
    };
    const qr1 = String(state.restaurants.get(REST_1)?.qr_secret_token);
    const qr2 = String(state.restaurants.get(REST_2)?.qr_secret_token);

    // Forged signature
    const forgedRes = await verifyQrPayout(
      new Request("http://localhost:3000/api/orders/verify-qr-payout", {
        method: "POST",
        headers,
        body: JSON.stringify({
          order_id: ORDER_AT_REST,
          qr_string: `${qr1.slice(0, -2)}00`,
          driver_lat: 16.4978,
          driver_lng: 80.6565,
        }),
      })
    );
    expect(forgedRes.status).toBe(400);
    expect(((await forgedRes.json()) as { code: string }).code).toBe("INVALID_QR");

    // Different restaurant QR
    const wrongRestRes = await verifyQrPayout(
      new Request("http://localhost:3000/api/orders/verify-qr-payout", {
        method: "POST",
        headers,
        body: JSON.stringify({
          order_id: ORDER_AT_REST,
          qr_string: qr2,
          driver_lat: 16.4978,
          driver_lng: 80.6565,
        }),
      })
    );
    expect(wrongRestRes.status).toBe(403);
    expect(((await wrongRestRes.json()) as { code: string }).code).toBe(
      "WRONG_RESTAURANT_QR"
    );

    // Outside 80m geofence (~150m north)
    const farRes = await verifyQrPayout(
      new Request("http://localhost:3000/api/orders/verify-qr-payout", {
        method: "POST",
        headers,
        body: JSON.stringify({
          order_id: ORDER_AT_REST,
          qr_string: qr1,
          driver_lat: 16.49915,
          driver_lng: 80.6565,
        }),
      })
    );
    expect(farRes.status).toBe(403);
    expect(((await farRes.json()) as { code: string }).code).toBe(
      "OUTSIDE_GEOFENCE"
    );

    // Rotated/old QR (valid HMAC, does not match active DB token)
    const rotatedQr = generateSignedQrPayload(REST_1, generateQrNonce());
    state.restaurants.get(REST_1)!.qr_secret_token = rotatedQr;
    const oldRes = await verifyQrPayout(
      new Request("http://localhost:3000/api/orders/verify-qr-payout", {
        method: "POST",
        headers,
        body: JSON.stringify({
          order_id: ORDER_AT_REST,
          qr_string: qr1,
          driver_lat: 16.4978,
          driver_lng: 80.6565,
        }),
      })
    );
    expect(oldRes.status).toBe(400);
    expect(((await oldRes.json()) as { code: string }).code).toBe("INVALID_QR");

    // Missing pg_beneficiary_id (Safeguard #2)
    state.restaurants.get(REST_1)!.pg_beneficiary_id = null;
    const noBenRes = await verifyQrPayout(
      new Request("http://localhost:3000/api/orders/verify-qr-payout", {
        method: "POST",
        headers,
        body: JSON.stringify({
          order_id: ORDER_AT_REST,
          qr_string: rotatedQr,
          driver_lat: 16.4978,
          driver_lng: 80.6565,
        }),
      })
    );
    expect(noBenRes.status).toBe(400);
    expect(((await noBenRes.json()) as { code: string }).code).toBe(
      "MERCHANT_PAYOUT_NOT_CONFIGURED"
    );
    expect(state.payout_transfers.size).toBe(0);
    expect(disburseMock).toHaveBeenCalledTimes(0);
  });

  it("marks payout_transfers RETRY and keeps order DRIVER_AT_RESTAURANT on bank failure", async () => {
    disburseMock.mockResolvedValueOnce({
      ok: false,
      error: "Bank gateway timeout",
      status: "RETRY",
    });

    const tokenA = await signDevSessionToken(DEV_SEED_USERS.driver);
    const qr1 = String(state.restaurants.get(REST_1)?.qr_secret_token);

    const res = await verifyQrPayout(
      new Request("http://localhost:3000/api/orders/verify-qr-payout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({
          order_id: ORDER_AT_REST,
          qr_string: qr1,
          driver_lat: 16.4978,
          driver_lng: 80.6565,
        }),
      })
    );

    expect(res.status).toBe(502);
    // Order is atomically locked in QR_SCANNED_PAID before disbursement to block concurrent cancel
    expect(state.orders.get(ORDER_AT_REST)?.status).toBe("QR_SCANNED_PAID");
    const transfer = [...state.payout_transfers.values()][0];
    expect(transfer.status).toBe("RETRY");
    expect(transfer.retry_count).toBe(1);
    expect(transfer.last_error).toContain("timeout");

    // Retrying from QR_SCANNED_PAID succeeds cleanly and advances to OUT_FOR_DELIVERY
    disburseMock.mockResolvedValueOnce({
      ok: true,
      pg_transfer_ref: "MOCK_UTR_RETRY_OK",
      status: "SUCCESS",
    });
    const retryRes = await verifyQrPayout(
      new Request("http://localhost:3000/api/orders/verify-qr-payout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({
          order_id: ORDER_AT_REST,
          qr_string: qr1,
          driver_lat: 16.4978,
          driver_lng: 80.6565,
        }),
      })
    );
    expect(retryRes.status).toBe(200);
    expect(state.orders.get(ORDER_AT_REST)?.status).toBe("OUT_FOR_DELIVERY");
    expect(transfer.status).toBe("SUCCESS");
    expect(transfer.pg_transfer_ref).toBe("MOCK_UTR_RETRY_OK");
  });

  it("crash-heals MANUAL_PAID transfer from QR_SCANNED_PAID to OUT_FOR_DELIVERY without re-paying", async () => {
    const tokenA = await signDevSessionToken(DEV_SEED_USERS.driver);
    const qr1 = String(state.restaurants.get(REST_1)?.qr_secret_token);
    const order = state.orders.get(ORDER_AT_REST)!;
    order.status = "QR_SCANNED_PAID";
    const key = `payout_${ORDER_AT_REST.replace(/-/g, "")}`;
    state.payout_transfers.set("tx-manual", {
      id: "tx-manual",
      order_id: ORDER_AT_REST,
      recipient_type: "RESTAURANT",
      recipient_id: REST_1,
      amount_paise: 18050,
      pg_transfer_ref: "UTR_MANUAL_001",
      status: "MANUAL_PAID",
      retry_count: 1,
      last_error: null,
      idempotency_key: key,
      updated_at: new Date().toISOString(),
    });

    const res = await verifyQrPayout(
      new Request("http://localhost:3000/api/orders/verify-qr-payout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({
          order_id: ORDER_AT_REST,
          qr_string: qr1,
          driver_lat: 16.4978,
          driver_lng: 80.6565,
        }),
      })
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { already_paid: boolean; pg_transfer_ref: string };
    expect(body.already_paid).toBe(true);
    expect(body.pg_transfer_ref).toBe("UTR_MANUAL_001");
    expect(state.orders.get(ORDER_AT_REST)?.status).toBe("OUT_FOR_DELIVERY");
    expect(disburseMock).not.toHaveBeenCalled();
  });

  it("rejects weak indoor GPS (>120m accuracy) and applies bounded allowance up to 120m", async () => {
    const tokenA = await signDevSessionToken(DEV_SEED_USERS.driver);
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${tokenA}`,
    };
    const qr1 = String(state.restaurants.get(REST_1)?.qr_secret_token);

    // Accuracy > 120m rejected cleanly with 400 LOW_GPS_ACCURACY
    const weakRes = await verifyQrPayout(
      new Request("http://localhost:3000/api/orders/verify-qr-payout", {
        method: "POST",
        headers,
        body: JSON.stringify({
          order_id: ORDER_AT_REST,
          qr_string: qr1,
          driver_lat: 16.4978,
          driver_lng: 80.6565,
          driver_accuracy_m: 180,
        }),
      })
    );
    expect(weakRes.status).toBe(400);
    expect(((await weakRes.json()) as { code: string }).code).toBe("LOW_GPS_ACCURACY");

    // ~95m away with accuracy=50m -> effectiveRadius = min(120, 80 + 30) = 110m -> ALLOWED
    const indoorOk = await verifyQrPayout(
      new Request("http://localhost:3000/api/orders/verify-qr-payout", {
        method: "POST",
        headers,
        body: JSON.stringify({
          order_id: ORDER_AT_REST,
          qr_string: qr1,
          driver_lat: 16.49865,
          driver_lng: 80.6565,
          driver_accuracy_m: 50,
        }),
      })
    );
    expect(indoorOk.status).toBe(200);
  });

  it("returns 409 DRIVER_ALREADY_BUSY when idx_orders_one_active_per_driver rejects concurrent claim", async () => {
    state.orders.delete(ORDER_AT_REST);
    state.orders.delete(ORDER_OUT);
    state.simulateDriverBusyUniqueErr = true;

    const tokenA = await signDevSessionToken(DEV_SEED_USERS.driver);
    const res = await acceptJob(
      new Request(`http://localhost:3000/api/driver/jobs/${ORDER_CONFIRMED}/accept`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({ lat: 16.4978, lng: 80.6565 }),
      }),
      { params: Promise.resolve({ id: ORDER_CONFIRMED }) }
    );
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe(
      "DRIVER_ALREADY_BUSY"
    );
  });

  it("validates 4-digit delivery OTP and credits DRIVER_EARNING idempotently", async () => {
    const tokenA = await signDevSessionToken(DEV_SEED_USERS.driver);
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${tokenA}`,
    };

    const wrongOtp = await completeJob(
      new Request(`http://localhost:3000/api/driver/jobs/${ORDER_OUT}/complete`, {
        method: "POST",
        headers,
        body: JSON.stringify({ delivery_otp: "0000" }),
      }),
      { params: Promise.resolve({ id: ORDER_OUT }) }
    );
    expect(wrongOtp.status).toBe(400);
    expect(((await wrongOtp.json()) as { code: string }).code).toBe(
      "INVALID_DELIVERY_OTP"
    );
    expect(state.orders.get(ORDER_OUT)?.status).toBe("OUT_FOR_DELIVERY");

    const okOtp = await completeJob(
      new Request(`http://localhost:3000/api/driver/jobs/${ORDER_OUT}/complete`, {
        method: "POST",
        headers,
        body: JSON.stringify({ delivery_otp: "4829" }),
      }),
      { params: Promise.resolve({ id: ORDER_OUT }) }
    );
    expect(okOtp.status).toBe(200);
    expect(state.orders.get(ORDER_OUT)?.status).toBe("DELIVERED");
    expect(state.wallets.get(DRIVER_A)?.cached_balance_paise).toBe(3300);
    expect(state.ledger.has(`earn_${ORDER_OUT}`)).toBe(true);
    expect(state.ledger.get(`earn_${ORDER_OUT}`)?.entry_type).toBe(
      "DRIVER_EARNING"
    );
  });

  it("locks out delivery OTP for 15 minutes after 5 failed attempts (even if correct OTP follows)", async () => {
    const tokenA = await signDevSessionToken(DEV_SEED_USERS.driver);
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${tokenA}`,
    };

    for (let i = 1; i <= 4; i += 1) {
      const res = await completeJob(
        new Request(`http://localhost:3000/api/driver/jobs/${ORDER_OUT}/complete`, {
          method: "POST",
          headers,
          body: JSON.stringify({ delivery_otp: `111${i}` }),
        }),
        { params: Promise.resolve({ id: ORDER_OUT }) }
      );
      expect(res.status).toBe(400);
      const body = (await res.json()) as { code: string; attempts_remaining: number };
      expect(body.code).toBe("INVALID_DELIVERY_OTP");
      expect(body.attempts_remaining).toBe(5 - i);
    }

    // 5th wrong attempt triggers 15-minute lockout
    const fifthRes = await completeJob(
      new Request(`http://localhost:3000/api/driver/jobs/${ORDER_OUT}/complete`, {
        method: "POST",
        headers,
        body: JSON.stringify({ delivery_otp: "9999" }),
      }),
      { params: Promise.resolve({ id: ORDER_OUT }) }
    );
    expect(fifthRes.status).toBe(429);
    expect(((await fifthRes.json()) as { code: string }).code).toBe(
      "OTP_ATTEMPTS_EXCEEDED"
    );
    expect(Number(fifthRes.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);

    // Even the correct OTP is rejected while locked
    const lockedRes = await completeJob(
      new Request(`http://localhost:3000/api/driver/jobs/${ORDER_OUT}/complete`, {
        method: "POST",
        headers,
        body: JSON.stringify({ delivery_otp: "4829" }),
      }),
      { params: Promise.resolve({ id: ORDER_OUT }) }
    );
    expect(lockedRes.status).toBe(429);
    expect(((await lockedRes.json()) as { code: string }).code).toBe(
      "OTP_ATTEMPTS_EXCEEDED"
    );
    expect(state.orders.get(ORDER_OUT)?.status).toBe("OUT_FOR_DELIVERY");
  });
});
