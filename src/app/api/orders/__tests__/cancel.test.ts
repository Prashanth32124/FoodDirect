import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";
import {
  formatCancelPayoutIdempotencyKey,
  formatOrderPayoutIdempotencyKey,
} from "@/lib/payments/payouts";

const CUSTOMER_A = DEV_SEED_USERS.customer.id;
const CUSTOMER_B = "77777777-7777-4777-8777-777777777777";
const DRIVER_A = DEV_SEED_USERS.driver.id;
const REST_1 = "a1111111-1111-4111-8111-111111111101";
const ORDER_ID = "c1111111-1111-4111-8111-111111110001";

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
  customer_id: string;
  restaurant_id: string;
  driver_id: string | null;
  status: string;
  delivery_address: string;
  delivery_lat: number;
  delivery_lng: number;
  distance_meters: number;
  food_subtotal_paise: number;
  delivery_fee_paise: number;
  platform_fee_paise: number;
  wallet_used_paise: number;
  upi_paid_paise: number;
  total_paise: number;
  delivery_otp: string | null;
  qr_scanned_at: string | null;
  merchant_deadline_at: string | null;
  cancel_stage: string | null;
  created_at: string;
  updated_at: string;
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

interface MockLedgerEntry {
  id: string;
  wallet_id: string;
  user_id: string;
  order_id: string | null;
  entry_type: string;
  amount_paise: number;
  balance_after_paise: number;
  note: string | null;
  idempotency_key: string;
}

const state = {
  restaurants: new Map<string, Record<string, unknown>>(),
  orders: new Map<string, MockOrder>(),
  order_delivery_otps: new Map<string, Record<string, unknown>>(),
  order_items: new Map<string, Record<string, unknown>>(),
  payout_transfers: new Map<string, MockTransfer>(),
  wallets: new Map<
    string,
    {
      id: string;
      user_id: string;
      cached_balance_paise: number;
      held_balance_paise: number;
    }
  >(),
  ledger: new Map<string, MockLedgerEntry>(),
  rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  /** Hook executed right before conditional `orders` UPDATE to simulate concurrent races. */
  onBeforeOrderUpdate: null as ((order: MockOrder) => boolean) | null,
  seq: 0,
};

function seedOrder(overrides: Partial<MockOrder> = {}): MockOrder {
  const now = new Date().toISOString();
  const order: MockOrder = {
    id: ORDER_ID,
    order_code: "FD-CANC01",
    customer_id: CUSTOMER_A,
    restaurant_id: REST_1,
    driver_id: null,
    status: "PAID_ESCROW",
    delivery_address: "Benz Circle, Vijayawada",
    delivery_lat: 16.4971,
    delivery_lng: 80.656,
    distance_meters: 1500,
    food_subtotal_paise: 18000,
    delivery_fee_paise: 2500,
    platform_fee_paise: 600,
    wallet_used_paise: 0,
    upi_paid_paise: 21100,
    total_paise: 21100,
    delivery_otp: "4829",
    qr_scanned_at: null,
    merchant_deadline_at: new Date(Date.now() + 180_000).toISOString(),
    cancel_stage: null,
    created_at: now,
    updated_at: now,
    ...overrides,
  };
  state.orders.set(order.id, order);
  if (order.delivery_otp) {
    state.order_delivery_otps.set(order.id, {
      id: order.id,
      order_id: order.id,
      otp_code: order.delivery_otp,
      failed_attempts: 0,
      locked_until: null,
    });
  }
  return order;
}

function resetState() {
  disburseMock.mockReset();
  disburseMock.mockResolvedValue({
    ok: true,
    pg_transfer_ref: "MOCK_UTR_CANCEL01",
    status: "SUCCESS",
  });

  state.restaurants.clear();
  state.orders.clear();
  state.order_delivery_otps.clear();
  state.order_items.clear();
  state.payout_transfers.clear();
  state.wallets.clear();
  state.ledger.clear();
  state.rpcCalls = [];
  state.onBeforeOrderUpdate = null;
  state.seq = 0;

  state.restaurants.set(REST_1, {
    id: REST_1,
    name: "Sri Lakshmi Tiffin Center",
    area: "Benz Circle",
    address: "MG Road, Benz Circle",
    pg_beneficiary_id: "ben_vja_sltc0001",
  });

  state.wallets.set(CUSTOMER_A, {
    id: `w-${CUSTOMER_A}`,
    user_id: CUSTOMER_A,
    cached_balance_paise: 5000,
    held_balance_paise: 0,
  });

  state.wallets.set(DRIVER_A, {
    id: `w-${DRIVER_A}`,
    user_id: DRIVER_A,
    cached_balance_paise: 0,
    held_balance_paise: 0,
  });
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    async rpc(fn: string, args: Record<string, unknown>) {
      state.rpcCalls.push({ fn, args });
      const key = String(args.p_idempotency_key);
      const existing = state.ledger.get(key);
      if (existing) {
        return { data: existing, error: null };
      }

      const userId = String(args.p_user_id);
      const amount = Number(args.p_amount_paise);
      const w = state.wallets.get(userId) ?? {
        id: `w-${userId}`,
        user_id: userId,
        cached_balance_paise: 0,
        held_balance_paise: 0,
      };

      if (fn === "credit_wallet_atomic") {
        w.cached_balance_paise += amount;
        state.wallets.set(userId, w);
        const row: MockLedgerEntry = {
          id: `led-${++state.seq}`,
          wallet_id: w.id,
          user_id: userId,
          order_id: (args.p_order_id as string | null) ?? null,
          entry_type: String(args.p_entry_type),
          amount_paise: amount,
          balance_after_paise: w.cached_balance_paise,
          note: (args.p_note as string | null) ?? null,
          idempotency_key: key,
        };
        state.ledger.set(key, row);
        return { data: row, error: null };
      }

      if (fn === "release_wallet_hold_atomic") {
        if (w.held_balance_paise < amount) {
          return { data: null, error: { message: "INSUFFICIENT_HELD_BALANCE" } };
        }
        w.held_balance_paise -= amount;
        w.cached_balance_paise += amount;
        state.wallets.set(userId, w);
        const row: MockLedgerEntry = {
          id: `led-${++state.seq}`,
          wallet_id: w.id,
          user_id: userId,
          order_id: (args.p_order_id as string | null) ?? null,
          entry_type: "RELEASE",
          amount_paise: amount,
          balance_after_paise: w.cached_balance_paise,
          note: (args.p_note as string | null) ?? null,
          idempotency_key: key,
        };
        state.ledger.set(key, row);
        return { data: row, error: null };
      }

      return { data: null, error: { message: `Unhandled RPC ${fn}` } };
    },

    from(table: string) {
      const filters: Array<(row: Record<string, unknown>) => boolean> = [];
      let updatePatch: Record<string, unknown> | null = null;
      let insertPayload: Record<string, unknown> | null = null;

      const getMap = (): Map<string, Record<string, unknown>> => {
        if (table === "orders") return state.orders as Map<string, Record<string, unknown>>;
        if (table === "order_delivery_otps") return state.order_delivery_otps;
        if (table === "restaurants") return state.restaurants;
        if (table === "order_items") return state.order_items;
        if (table === "payout_transfers")
          return state.payout_transfers as Map<string, Record<string, unknown>>;
        if (table === "driver_profiles")
          return new Map<string, Record<string, unknown>>();
        if (table === "users")
          return new Map<string, Record<string, unknown>>();
        throw new Error(`Unexpected table: ${table}`);
      };

      const execute = (): Record<string, unknown>[] => {
        const map = getMap();

        if (insertPayload) {
          const row = {
            id: (insertPayload.id as string | undefined) ?? `row-${++state.seq}`,
            updated_at: new Date().toISOString(),
            ...insertPayload,
          };
          map.set(row.id, row);
          return [row];
        }

        const matched = [...map.values()].filter((r) => filters.every((f) => f(r)));

        if (updatePatch) {
          const updated: Record<string, unknown>[] = [];
          for (const row of matched) {
            if (table === "orders" && state.onBeforeOrderUpdate) {
              const proceed = state.onBeforeOrderUpdate(row as MockOrder);
              state.onBeforeOrderUpdate = null;
              if (!proceed) {
                continue;
              }
              // Re-check filters against potentially mutated row
              if (!filters.every((f) => f(row))) {
                continue;
              }
            }
            Object.assign(row, updatePatch, { updated_at: new Date().toISOString() });
            updated.push({ ...row });
          }
          return updated;
        }

        return matched.map((r) => ({ ...r }));
      };

      const builder = {
        select() {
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
        update(patch: Record<string, unknown>) {
          updatePatch = patch;
          return builder;
        },
        insert(payload: Record<string, unknown>) {
          insertPayload = payload;
          return builder;
        },
        async maybeSingle() {
          if (insertPayload && table === "payout_transfers") {
            const dup = [...state.payout_transfers.values()].find(
              (t) => t.idempotency_key === insertPayload?.idempotency_key
            );
            if (dup) {
              return { data: null, error: { message: "duplicate key value", code: "23505" } };
            }
          }
          const rows = execute();
          return { data: rows[0] ?? null, error: null };
        },
        async single() {
          if (insertPayload && table === "payout_transfers") {
            const dup = [...state.payout_transfers.values()].find(
              (t) => t.idempotency_key === insertPayload?.idempotency_key
            );
            if (dup) {
              return { data: null, error: { message: "duplicate key value", code: "23505" } };
            }
          }
          const rows = execute();
          if (!rows[0]) {
            return { data: null, error: { message: "Row not found" } };
          }
          return { data: rows[0], error: null };
        },
        then(
          onFulfilled?: (v: { data: Record<string, unknown>[]; error: null }) => unknown,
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

const origEnv = { ...process.env };

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
  vi.stubEnv("DEV_AUTH_SECRET", "unit-test-dev-secret-1234567890");
  vi.stubEnv("QR_HMAC_SECRET", "phase7-test-secret");
  resetState();
});

afterEach(() => {
  vi.unstubAllEnvs();
  process.env = { ...origEnv };
});

async function customerAuthHeader(customerId: string = CUSTOMER_A) {
  const token = await signDevSessionToken({
    id: customerId,
    phone: customerId === CUSTOMER_A ? "+919000000001" : "+919000000099",
    full_name: "Test Customer",
    role: "customer",
    is_active: true,
  });
  return { Authorization: `Bearer ${token}` };
}

async function makeCancelRequest(orderId: string, customerId: string = CUSTOMER_A) {
  return new Request(`http://localhost:3000/api/orders/${orderId}/cancel`, {
    method: "POST",
    headers: await customerAuthHeader(customerId),
  });
}

async function makeGetOrderRequest(orderId: string, customerId: string = CUSTOMER_A) {
  return new Request(`http://localhost:3000/api/orders/${orderId}`, {
    method: "GET",
    headers: await customerAuthHeader(customerId),
  });
}

describe("POST /api/orders/[id]/cancel (2-Stage Cancellation & Race Guards)", () => {
  it("Stage 1A: cancels CREATED order with held wallet and releases hold", async () => {
    seedOrder({
      status: "CREATED",
      wallet_used_paise: 5000,
      upi_paid_paise: 16100,
      total_paise: 21100,
    });
    state.wallets.get(CUSTOMER_A)!.held_balance_paise = 5000;

    const { POST } = await import("@/app/api/orders/[id]/cancel/route");
    const res = await POST(await makeCancelRequest(ORDER_ID), {
      params: Promise.resolve({ id: ORDER_ID }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.cancelled).toBe(true);
    expect(body.already_cancelled).toBe(false);
    expect(body.status).toBe("CANCELLED_FREE");
    expect(body.cancel_stage).toBe("CUSTOMER_STAGE_1_PRE_PAY");
    expect(body.customer_refund_paise).toBe(5000);
    expect(body.driver_travel_comp_paise).toBe(0);
    expect(body.restaurant_food_retained_paise).toBe(0);

    expect(state.orders.get(ORDER_ID)!.status).toBe("CANCELLED_FREE");
    expect(state.ledger.has(`release_cancel_${ORDER_ID}`)).toBe(true);
    expect(state.wallets.get(CUSTOMER_A)!.held_balance_paise).toBe(0);
    expect(state.wallets.get(CUSTOMER_A)!.cached_balance_paise).toBe(10000);
    expect(disburseMock).not.toHaveBeenCalled();
  });

  it("Stage 1B: cancels PAID_ESCROW order with 100% wallet refund under unified refund_free_<id>", async () => {
    seedOrder({
      status: "PAID_ESCROW",
      total_paise: 21100,
      upi_paid_paise: 21100,
    });

    const { POST } = await import("@/app/api/orders/[id]/cancel/route");
    const res = await POST(await makeCancelRequest(ORDER_ID), {
      params: Promise.resolve({ id: ORDER_ID }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.status).toBe("CANCELLED_FREE");
    expect(body.cancel_stage).toBe("CUSTOMER_STAGE_1_FREE");
    expect(body.customer_refund_paise).toBe(21100);
    expect(body.driver_travel_comp_paise).toBe(0);

    const ledgerRow = state.ledger.get(`refund_free_${ORDER_ID}`);
    expect(ledgerRow).toBeDefined();
    expect(ledgerRow?.entry_type).toBe("CREDIT");
    expect(ledgerRow?.amount_paise).toBe(21100);
    expect(ledgerRow?.user_id).toBe(CUSTOMER_A);
    expect(state.wallets.get(DRIVER_A)!.cached_balance_paise).toBe(0);
    expect(disburseMock).not.toHaveBeenCalled();
  });

  it("Stage 2 (DRIVER_ASSIGNED): pays driver TRAVEL_COMP + restaurant cancel_ payout idempotently", async () => {
    seedOrder({
      status: "DRIVER_ASSIGNED",
      driver_id: DRIVER_A,
      food_subtotal_paise: 18000,
      delivery_fee_paise: 2500,
      total_paise: 21100,
    });

    const expectedCancelKey = formatCancelPayoutIdempotencyKey(ORDER_ID);
    expect(expectedCancelKey).toBe(`cancel_${ORDER_ID.replace(/-/g, "")}`);
    expect(expectedCancelKey.length).toBe(39);

    const { POST } = await import("@/app/api/orders/[id]/cancel/route");
    const res1 = await POST(await makeCancelRequest(ORDER_ID), {
      params: Promise.resolve({ id: ORDER_ID }),
    });
    const body1 = await res1.json();

    expect(res1.status).toBe(200);
    expect(body1.cancelled).toBe(true);
    expect(body1.already_cancelled).toBe(false);
    expect(body1.status).toBe("CANCELLED_POST_ACCEPT");
    expect(body1.driver_travel_comp_paise).toBe(2500);
    expect(body1.customer_refund_paise).toBe(0);
    expect(body1.restaurant_food_retained_paise).toBe(18000);
    expect(body1.restaurant_payout_status).toBe("SUCCESS");

    const driverLedger = state.ledger.get(`travel_comp_${ORDER_ID}`);
    expect(driverLedger).toBeDefined();
    expect(driverLedger?.entry_type).toBe("TRAVEL_COMP");
    expect(driverLedger?.user_id).toBe(DRIVER_A);
    expect(driverLedger?.amount_paise).toBe(2500);
    expect(state.wallets.get(DRIVER_A)!.cached_balance_paise).toBe(2500);

    expect(disburseMock).toHaveBeenCalledTimes(1);
    expect(disburseMock).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: expectedCancelKey,
        amountPaise: 18000,
        beneficiaryId: "ben_vja_sltc0001",
      })
    );

    // Duplicate cancel call must be strictly idempotent (zero double credit/payout)
    const res2 = await POST(await makeCancelRequest(ORDER_ID), {
      params: Promise.resolve({ id: ORDER_ID }),
    });
    const body2 = await res2.json();

    expect(res2.status).toBe(200);
    expect(body2.already_cancelled).toBe(true);
    expect(state.wallets.get(DRIVER_A)!.cached_balance_paise).toBe(2500);
    expect(disburseMock).toHaveBeenCalledTimes(1);
  });

  it("Stage 2 (DRIVER_AT_RESTAURANT): pays driver TRAVEL_COMP and restaurant cancel_ payout", async () => {
    seedOrder({
      status: "DRIVER_AT_RESTAURANT",
      driver_id: DRIVER_A,
      food_subtotal_paise: 19500,
      delivery_fee_paise: 2900,
      total_paise: 23000,
    });

    const { POST } = await import("@/app/api/orders/[id]/cancel/route");
    const res = await POST(await makeCancelRequest(ORDER_ID), {
      params: Promise.resolve({ id: ORDER_ID }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.status).toBe("CANCELLED_POST_ACCEPT");
    expect(body.driver_travel_comp_paise).toBe(2900);
    expect(body.restaurant_food_retained_paise).toBe(19500);
    expect(state.wallets.get(DRIVER_A)!.cached_balance_paise).toBe(2900);
    expect(disburseMock).toHaveBeenCalledTimes(1);
  });

  it("Stage 2 (CONFIRMED, no driver yet): refunds unused delivery fee to customer + pays restaurant", async () => {
    seedOrder({
      status: "CONFIRMED",
      driver_id: null,
      food_subtotal_paise: 18000,
      delivery_fee_paise: 2500,
      total_paise: 21100,
    });

    const { POST } = await import("@/app/api/orders/[id]/cancel/route");
    const res = await POST(await makeCancelRequest(ORDER_ID), {
      params: Promise.resolve({ id: ORDER_ID }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.status).toBe("CANCELLED_POST_ACCEPT");
    expect(body.customer_refund_paise).toBe(2500);
    expect(body.driver_travel_comp_paise).toBe(0);
    expect(body.restaurant_food_retained_paise).toBe(18000);

    const custRefund = state.ledger.get(`refund_unused_delivery_${ORDER_ID}`);
    expect(custRefund).toBeDefined();
    expect(custRefund?.entry_type).toBe("CREDIT");
    expect(custRefund?.user_id).toBe(CUSTOMER_A);
    expect(custRefund?.amount_paise).toBe(2500);
    expect(state.ledger.has(`travel_comp_${ORDER_ID}`)).toBe(false);
    expect(disburseMock).toHaveBeenCalledTimes(1);
  });

  it("Guard #1: uses post-UPDATE driver_id when a driver claims the order mid-request", async () => {
    seedOrder({
      status: "CONFIRMED",
      driver_id: null,
      food_subtotal_paise: 18000,
      delivery_fee_paise: 2500,
      total_paise: 21100,
    });

    // Simulate driver claiming the order right after SELECT and right before UPDATE
    state.onBeforeOrderUpdate = (order) => {
      order.status = "DRIVER_ASSIGNED";
      order.driver_id = DRIVER_A;
      return true;
    };

    const { POST } = await import("@/app/api/orders/[id]/cancel/route");
    const res = await POST(await makeCancelRequest(ORDER_ID), {
      params: Promise.resolve({ id: ORDER_ID }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.driver_travel_comp_paise).toBe(2500);
    expect(body.customer_refund_paise).toBe(0);
    expect(state.ledger.has(`travel_comp_${ORDER_ID}`)).toBe(true);
    expect(state.ledger.has(`refund_unused_delivery_${ORDER_ID}`)).toBe(false);
    expect(state.wallets.get(DRIVER_A)!.cached_balance_paise).toBe(2500);
  });

  it.each(["INITIATED", "SUCCESS", "RETRY", "MANUAL_PAID"] as const)(
    "Guard #2: rejects Stage 2 cancel with 409 when payout_<uuidNoHyphens> exists in %s",
    async (payoutStatus) => {
      seedOrder({
        status: "DRIVER_AT_RESTAURANT",
        driver_id: DRIVER_A,
      });

      const qrKey = formatOrderPayoutIdempotencyKey(ORDER_ID);
      state.payout_transfers.set("t-qr-1", {
        id: "t-qr-1",
        order_id: ORDER_ID,
        recipient_type: "RESTAURANT",
        recipient_id: REST_1,
        amount_paise: 18000,
        pg_transfer_ref: payoutStatus === "SUCCESS" ? "MOCK_UTR_QR1" : null,
        status: payoutStatus,
        retry_count: payoutStatus === "RETRY" ? 1 : 0,
        last_error: payoutStatus === "RETRY" ? "timeout" : null,
        idempotency_key: qrKey,
        updated_at: new Date().toISOString(),
      });

      const { POST } = await import("@/app/api/orders/[id]/cancel/route");
      const res = await POST(await makeCancelRequest(ORDER_ID), {
        params: Promise.resolve({ id: ORDER_ID }),
      });
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body.code).toBe("ORDER_CANNOT_BE_CANCELLED");
      expect(state.orders.get(ORDER_ID)!.status).toBe("DRIVER_AT_RESTAURANT");
      expect(state.rpcCalls).toHaveLength(0);
      expect(disburseMock).not.toHaveBeenCalled();
    }
  );

  it("Guard #3: returns 409 ORDER_STATE_CHANGED with zero side effects when conditional UPDATE affects 0 rows", async () => {
    seedOrder({
      status: "PAID_ESCROW",
      total_paise: 21100,
    });

    // Simulate concurrent merchant acceptance turning PAID_ESCROW -> CONFIRMED before UPDATE
    state.onBeforeOrderUpdate = (order) => {
      order.status = "CONFIRMED";
      return true;
    };

    const { POST } = await import("@/app/api/orders/[id]/cancel/route");
    const res = await POST(await makeCancelRequest(ORDER_ID), {
      params: Promise.resolve({ id: ORDER_ID }),
    });
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.code).toBe("ORDER_STATE_CHANGED");
    expect(state.orders.get(ORDER_ID)!.status).toBe("CONFIRMED");
    expect(state.rpcCalls).toHaveLength(0);
    expect(disburseMock).not.toHaveBeenCalled();
  });

  it.each(["QR_SCANNED_PAID", "OUT_FOR_DELIVERY", "DELIVERED"] as const)(
    "rejects cancellation for non-cancellable state %s with 409 ORDER_CANNOT_BE_CANCELLED",
    async (status) => {
      seedOrder({ status, driver_id: DRIVER_A });

      const { POST } = await import("@/app/api/orders/[id]/cancel/route");
      const res = await POST(await makeCancelRequest(ORDER_ID), {
        params: Promise.resolve({ id: ORDER_ID }),
      });
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body.code).toBe("ORDER_CANNOT_BE_CANCELLED");
      expect(state.rpcCalls).toHaveLength(0);
      expect(disburseMock).not.toHaveBeenCalled();
    }
  );

  it("rejects cancellation when another customer owns the order (403 FORBIDDEN)", async () => {
    seedOrder({ customer_id: CUSTOMER_A, status: "PAID_ESCROW" });

    const { POST } = await import("@/app/api/orders/[id]/cancel/route");
    const res = await POST(await makeCancelRequest(ORDER_ID, CUSTOMER_B), {
      params: Promise.resolve({ id: ORDER_ID }),
    });
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.code).toBe("FORBIDDEN");
    expect(state.orders.get(ORDER_ID)!.status).toBe("PAID_ESCROW");
    expect(state.rpcCalls).toHaveLength(0);
  });
});

describe("GET /api/orders/[id] server-computed cancel_policy", () => {
  it("returns accurate cancel_policy for PAID_ESCROW", async () => {
    seedOrder({ status: "PAID_ESCROW", total_paise: 21100 });
    const { GET } = await import("@/app/api/orders/[id]/route");
    const res = await GET(await makeGetOrderRequest(ORDER_ID), {
      params: Promise.resolve({ id: ORDER_ID }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.cancel_policy).toMatchObject({
      can_cancel: true,
      stage: "STAGE_1_FREE",
      estimated_refund_paise: 21100,
      driver_travel_comp_paise: 0,
      restaurant_food_retained_paise: 0,
    });
    expect(body.order.delivery_otp).toBeNull();
    expect(body.tax_invoice).not.toBeNull();
  });

  it("returns tax_invoice: null for unpaid CREATED and CANCELLED_FREE orders", async () => {
    const { GET } = await import("@/app/api/orders/[id]/route");

    seedOrder({ status: "CREATED", total_paise: 21100 });
    const createdRes = await GET(await makeGetOrderRequest(ORDER_ID), {
      params: Promise.resolve({ id: ORDER_ID }),
    });
    expect(createdRes.status).toBe(200);
    expect((await createdRes.json()).tax_invoice).toBeNull();

    seedOrder({
      status: "CANCELLED_FREE",
      cancel_stage: "CUSTOMER_STAGE_1_FREE",
      total_paise: 21100,
    });
    const cancelledRes = await GET(await makeGetOrderRequest(ORDER_ID), {
      params: Promise.resolve({ id: ORDER_ID }),
    });
    expect(cancelledRes.status).toBe(200);
    expect((await cancelledRes.json()).tax_invoice).toBeNull();
  });

  it("returns accurate cancel_policy for CONFIRMED with no driver", async () => {
    seedOrder({
      status: "CONFIRMED",
      driver_id: null,
      food_subtotal_paise: 18000,
      delivery_fee_paise: 2500,
    });
    const { GET } = await import("@/app/api/orders/[id]/route");
    const res = await GET(await makeGetOrderRequest(ORDER_ID), {
      params: Promise.resolve({ id: ORDER_ID }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.cancel_policy).toMatchObject({
      can_cancel: true,
      stage: "STAGE_2_PENALTY",
      estimated_refund_paise: 2500,
      driver_travel_comp_paise: 0,
      restaurant_food_retained_paise: 18000,
    });
  });

  it("returns accurate cancel_policy for DRIVER_ASSIGNED", async () => {
    seedOrder({
      status: "DRIVER_ASSIGNED",
      driver_id: DRIVER_A,
      food_subtotal_paise: 18000,
      delivery_fee_paise: 2500,
    });
    const { GET } = await import("@/app/api/orders/[id]/route");
    const res = await GET(await makeGetOrderRequest(ORDER_ID), {
      params: Promise.resolve({ id: ORDER_ID }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.cancel_policy).toMatchObject({
      can_cancel: true,
      stage: "STAGE_2_PENALTY",
      estimated_refund_paise: 0,
      driver_travel_comp_paise: 2500,
      restaurant_food_retained_paise: 18000,
    });
  });

  it("returns LOCKED cancel_policy and withholds OTP until unlocked (reveals after unlock)", async () => {
    seedOrder({
      status: "OUT_FOR_DELIVERY",
      driver_id: DRIVER_A,
      delivery_otp: "4829",
    });
    const { GET } = await import("@/app/api/orders/[id]/route");
    const lockedRes = await GET(await makeGetOrderRequest(ORDER_ID), {
      params: Promise.resolve({ id: ORDER_ID }),
    });
    const lockedBody = await lockedRes.json();

    expect(lockedRes.status).toBe(200);
    expect(lockedBody.cancel_policy).toMatchObject({
      can_cancel: false,
      stage: "LOCKED",
      estimated_refund_paise: 0,
      driver_travel_comp_paise: 0,
      restaurant_food_retained_paise: 0,
    });
    expect(lockedBody.order.delivery_otp).toBeNull();

    // Once unlocked via ALL_ITEMS_CONFIRMED, OTP is exposed
    Object.assign(state.orders.get(ORDER_ID)!, {
      handover_mode: "ALL_ITEMS_CONFIRMED",
      otp_unlocked_at: new Date().toISOString(),
    });
    const res = await GET(await makeGetOrderRequest(ORDER_ID), {
      params: Promise.resolve({ id: ORDER_ID }),
    });
    const body = await res.json();
    expect(body.order.delivery_otp).toBe("4829");
  });

  it("Stage 2 GST split: pays restaurant food_base_paise and driver delivery_base_paise; refunds inclusive delivery_fee_paise when no driver", async () => {
    seedOrder({
      status: "DRIVER_ASSIGNED",
      driver_id: DRIVER_A,
      food_base_paise: 18000,
      food_gst_paise: 900,
      food_subtotal_paise: 18900,
      delivery_base_paise: 2500,
      delivery_gst_paise: 125,
      delivery_fee_paise: 2625,
      platform_fee_paise: 0,
      total_paise: 21525,
    });

    const { POST } = await import("@/app/api/orders/[id]/cancel/route");
    const res = await POST(await makeCancelRequest(ORDER_ID), {
      params: Promise.resolve({ id: ORDER_ID }),
    });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.driver_travel_comp_paise).toBe(2500);
    expect(body.restaurant_food_retained_paise).toBe(18000);
    expect(disburseMock).toHaveBeenCalledWith(
      expect.objectContaining({ amountPaise: 18000 })
    );

    // No-driver Stage 2 cancel refunds full GST-inclusive delivery fee (2625)
    resetState();
    seedOrder({
      status: "CONFIRMED",
      driver_id: null,
      food_base_paise: 18000,
      food_gst_paise: 900,
      food_subtotal_paise: 18900,
      delivery_base_paise: 2500,
      delivery_gst_paise: 125,
      delivery_fee_paise: 2625,
      platform_fee_paise: 0,
      total_paise: 21525,
    });
    const resNoDriver = await POST(await makeCancelRequest(ORDER_ID), {
      params: Promise.resolve({ id: ORDER_ID }),
    });
    const bodyNoDriver = await resNoDriver.json();
    expect(resNoDriver.status).toBe(200);
    expect(bodyNoDriver.customer_refund_paise).toBe(2625);
    expect(bodyNoDriver.restaurant_food_retained_paise).toBe(18000);
  });
});
