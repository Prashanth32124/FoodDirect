import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";
import {
  formatCancelPayoutIdempotencyKey,
  formatOrderPayoutIdempotencyKey,
} from "@/lib/payments/payouts";

const REST_1 = "a1111111-1111-4111-8111-111111111101";

const ORDER_DELIVERED = "e1111111-1111-4111-8111-111111110001";
const ORDER_CANCEL_FREE = "e1111111-1111-4111-8111-111111110002";
const ORDER_CANCEL_STAGE2 = "e1111111-1111-4111-8111-111111110003";
const ORDER_ACTIVE_RETRY = "e1111111-1111-4111-8111-111111110004";
const ORDER_PRIOR_DAY = "e1111111-1111-4111-8111-111111110005";

const TRANSFER_QR_RETRY = "f1111111-1111-4111-8111-111111110001";
const TRANSFER_CANCEL_RETRY = "f1111111-1111-4111-8111-111111110002";
const TRANSFER_PRIOR_FAILED = "f1111111-1111-4111-8111-111111110003";
const TRANSFER_SETTLED = "f1111111-1111-4111-8111-111111110004";
const TRANSFER_INITIATED = "f1111111-1111-4111-8111-111111110005";

const IST_DATE = "2026-12-25";
const IN_DAY_ISO = "2026-12-25T06:00:00.000Z"; // 11:30 AM IST on 2026-12-25
const PRIOR_DAY_ISO = "2026-12-23T10:00:00.000Z"; // 3:30 PM IST on 2026-12-23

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

const state = {
  restaurants: new Map<string, Row>(),
  order_settlement_splits: new Map<string, Row>(),
  orders: new Map<string, Row>(),
  payout_transfers: new Map<string, Row>(),
  wallet_accounts: new Map<string, Row>(),
  wallet_ledger: new Map<string, Row>(),
  seq: 0,
};

function resetState() {
  disburseMock.mockReset();
  disburseMock.mockResolvedValue({
    ok: true,
    pg_transfer_ref: "MOCK_UTR_RETRY99",
    status: "SUCCESS",
  });

  state.restaurants.clear();
  state.order_settlement_splits.clear();
  state.orders.clear();
  state.payout_transfers.clear();
  state.wallet_accounts.clear();
  state.wallet_ledger.clear();
  state.seq = 0;

  state.restaurants.set(REST_1, {
    id: REST_1,
    name: "Sri Lakshmi Tiffin Center",
    area: "Benz Circle",
    pg_beneficiary_id: "ben_vja_sltc0001",
  });
}

function seedBalancedIstDay() {
  // 1) DELIVERED order: food 18000, deliv 2500, plat 600 => total 21100 (wallet 5000 + upi 16100)
  state.orders.set(ORDER_DELIVERED, {
    id: ORDER_DELIVERED,
    order_code: "FD-DEL001",
    restaurant_id: REST_1,
    status: "DELIVERED",
    cancel_stage: null,
    food_subtotal_paise: 18000,
    delivery_fee_paise: 2500,
    platform_fee_paise: 600,
    wallet_used_paise: 5000,
    upi_paid_paise: 16100,
    total_paise: 21100,
    qr_scanned_at: IN_DAY_ISO,
    created_at: IN_DAY_ISO,
  });
  state.payout_transfers.set(TRANSFER_SETTLED, {
    id: TRANSFER_SETTLED,
    order_id: ORDER_DELIVERED,
    recipient_type: "RESTAURANT",
    recipient_id: REST_1,
    amount_paise: 18000,
    pg_transfer_ref: "UTR_DEL_001",
    status: "SUCCESS",
    retry_count: 0,
    last_error: null,
    idempotency_key: formatOrderPayoutIdempotencyKey(ORDER_DELIVERED),
    created_at: IN_DAY_ISO,
    updated_at: IN_DAY_ISO,
  });
  state.wallet_ledger.set("l-earn-1", {
    id: "l-earn-1",
    order_id: ORDER_DELIVERED,
    entry_type: "DRIVER_EARNING",
    amount_paise: 2500,
  });

  // 2) CANCELLED_FREE (PAID_ESCROW refunded 100%): total 13100 (upi 13100)
  state.orders.set(ORDER_CANCEL_FREE, {
    id: ORDER_CANCEL_FREE,
    order_code: "FD-CFREE2",
    restaurant_id: REST_1,
    status: "CANCELLED_FREE",
    cancel_stage: "CUSTOMER_STAGE_1_FREE",
    food_subtotal_paise: 10000,
    delivery_fee_paise: 2500,
    platform_fee_paise: 600,
    wallet_used_paise: 0,
    upi_paid_paise: 13100,
    total_paise: 13100,
    qr_scanned_at: null,
    created_at: IN_DAY_ISO,
  });
  state.wallet_ledger.set("l-refund-1", {
    id: "l-refund-1",
    order_id: ORDER_CANCEL_FREE,
    entry_type: "CREDIT",
    amount_paise: 13100,
  });

  // 3) CANCELLED_POST_ACCEPT (Stage 2): food 15000, deliv 2500, plat 600 => total 18100
  state.orders.set(ORDER_CANCEL_STAGE2, {
    id: ORDER_CANCEL_STAGE2,
    order_code: "FD-CS2003",
    restaurant_id: REST_1,
    status: "CANCELLED_POST_ACCEPT",
    cancel_stage: "CUSTOMER_STAGE_2_TRAVEL_COMP",
    food_subtotal_paise: 15000,
    delivery_fee_paise: 2500,
    platform_fee_paise: 600,
    wallet_used_paise: 0,
    upi_paid_paise: 18100,
    total_paise: 18100,
    qr_scanned_at: null,
    created_at: IN_DAY_ISO,
  });
  state.payout_transfers.set(TRANSFER_CANCEL_RETRY, {
    id: TRANSFER_CANCEL_RETRY,
    order_id: ORDER_CANCEL_STAGE2,
    recipient_type: "RESTAURANT",
    recipient_id: REST_1,
    amount_paise: 15000,
    pg_transfer_ref: null,
    status: "RETRY",
    retry_count: 1,
    last_error: "bank timeout",
    idempotency_key: formatCancelPayoutIdempotencyKey(ORDER_CANCEL_STAGE2),
    created_at: IN_DAY_ISO,
    updated_at: IN_DAY_ISO,
  });
  state.wallet_ledger.set("l-tcomp-1", {
    id: "l-tcomp-1",
    order_id: ORDER_CANCEL_STAGE2,
    entry_type: "TRAVEL_COMP",
    amount_paise: 2500,
  });

  // 4) Active DRIVER_AT_RESTAURANT order WITH an existing RETRY transfer
  // (verifies Safeguard #1: food_subtotal_paise is NOT double-counted!)
  state.orders.set(ORDER_ACTIVE_RETRY, {
    id: ORDER_ACTIVE_RETRY,
    order_code: "FD-ACT004",
    restaurant_id: REST_1,
    status: "DRIVER_AT_RESTAURANT",
    cancel_stage: null,
    food_subtotal_paise: 20000,
    delivery_fee_paise: 2900,
    platform_fee_paise: 600,
    wallet_used_paise: 0,
    upi_paid_paise: 23500,
    total_paise: 23500,
    qr_scanned_at: null,
    pickup_bill_photo_url: "https://cdn.example/pickup-act004.jpg",
    created_at: IN_DAY_ISO,
  });
  state.payout_transfers.set(TRANSFER_QR_RETRY, {
    id: TRANSFER_QR_RETRY,
    order_id: ORDER_ACTIVE_RETRY,
    recipient_type: "RESTAURANT",
    recipient_id: REST_1,
    amount_paise: 20000,
    pg_transfer_ref: null,
    status: "RETRY",
    retry_count: 2,
    last_error: "gateway 504",
    idempotency_key: formatOrderPayoutIdempotencyKey(ORDER_ACTIVE_RETRY),
    created_at: IN_DAY_ISO,
    updated_at: IN_DAY_ISO,
  });

  // 5) Non-order seed/promo credit in wallet_ledger (Safeguard #1: must NOT skew refunds!)
  state.wallet_ledger.set("l-seed-promo", {
    id: "l-seed-promo",
    order_id: null,
    entry_type: "CREDIT",
    amount_paise: 50000,
  });

  // 6) Prior-day FAILED transfer (must appear in cross-date urgent_payouts!)
  state.orders.set(ORDER_PRIOR_DAY, {
    id: ORDER_PRIOR_DAY,
    order_code: "FD-OLD005",
    restaurant_id: REST_1,
    status: "DRIVER_AT_RESTAURANT",
    cancel_stage: null,
    food_subtotal_paise: 12000,
    delivery_fee_paise: 2500,
    platform_fee_paise: 600,
    wallet_used_paise: 0,
    upi_paid_paise: 15100,
    total_paise: 15100,
    qr_scanned_at: null,
    created_at: PRIOR_DAY_ISO,
  });
  state.payout_transfers.set(TRANSFER_PRIOR_FAILED, {
    id: TRANSFER_PRIOR_FAILED,
    order_id: ORDER_PRIOR_DAY,
    recipient_type: "RESTAURANT",
    recipient_id: REST_1,
    amount_paise: 12000,
    pg_transfer_ref: null,
    status: "FAILED",
    retry_count: 3,
    last_error: "max retries exhausted",
    idempotency_key: formatOrderPayoutIdempotencyKey(ORDER_PRIOR_DAY),
    created_at: PRIOR_DAY_ISO,
    updated_at: PRIOR_DAY_ISO,
  });
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const filters: Array<(row: Row) => boolean> = [];
      let updatePatch: Record<string, unknown> | null = null;
      let orderCol: string | null = null;
      let orderAsc = true;

      const getMap = (): Map<string, Row> => {
        if (table === "order_settlement_splits") return state.order_settlement_splits;
        if (table === "orders") return state.orders;
        if (table === "restaurants") return state.restaurants;
        if (table === "payout_transfers") return state.payout_transfers;
        if (table === "wallet_accounts") return state.wallet_accounts;
        if (table === "wallet_ledger") return state.wallet_ledger;
        throw new Error(`Unexpected table: ${table}`);
      };

      const execute = (): Row[] => {
        const map = getMap();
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
            Object.assign(row, updatePatch, {
              updated_at: new Date().toISOString(),
            });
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
        neq(col: string, val: unknown) {
          filters.push((r) => r[col] !== val);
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
        update(patch: Record<string, unknown>) {
          updatePatch = patch;
          return builder;
        },
        async maybeSingle() {
          const rows = execute();
          return { data: rows[0] ?? null, error: null };
        },
        async single() {
          const rows = execute();
          if (!rows[0]) {
            return { data: null, error: { message: "Not found" } };
          }
          return { data: rows[0], error: null };
        },
        then(
          onFulfilled?: (v: { data: Row[]; error: null }) => unknown,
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

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
  vi.stubEnv("DEV_AUTH_SECRET", "unit-test-dev-secret-1234567890");
  vi.stubEnv("CRON_SECRET", "test-cron-secret-phase8");
  resetState();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function authHeader(role: "admin" | "customer" | "driver" | "merchant") {
  const token = await signDevSessionToken(DEV_SEED_USERS[role]);
  return { Authorization: `Bearer ${token}` };
}

describe("POST /api/admin/payouts/[transferId]/retry", () => {
  it("retries RETRY Counter QR transfer under exact stored idempotency_key and advances order", async () => {
    seedBalancedIstDay();
    const expectedKey = formatOrderPayoutIdempotencyKey(ORDER_ACTIVE_RETRY);

    const { POST } = await import("@/app/api/admin/payouts/[transferId]/retry/route");
    const req = new Request(
      `http://localhost:3000/api/admin/payouts/${TRANSFER_QR_RETRY}/retry`,
      { method: "POST", headers: await authHeader("admin") }
    );
    const res = await POST(req, {
      params: Promise.resolve({ transferId: TRANSFER_QR_RETRY }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.status).toBe("SUCCESS");
    expect(body.order_advanced).toBe(true);
    expect(state.payout_transfers.get(TRANSFER_QR_RETRY)!.status).toBe("SUCCESS");
    expect(state.orders.get(ORDER_ACTIVE_RETRY)!.status).toBe("OUT_FOR_DELIVERY");
    expect(disburseMock).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: expectedKey,
        amountPaise: 20000,
      })
    );
  });

  it("blocks INITIATED (409 PAYOUT_IN_PROGRESS) and SUCCESS (409 ALREADY_SETTLED)", async () => {
    seedBalancedIstDay();
    state.payout_transfers.set(TRANSFER_INITIATED, {
      id: TRANSFER_INITIATED,
      order_id: ORDER_ACTIVE_RETRY,
      recipient_type: "RESTAURANT",
      recipient_id: REST_1,
      amount_paise: 20000,
      status: "INITIATED",
      retry_count: 0,
      last_error: null,
      idempotency_key: "payout_inprogress_01",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const { POST } = await import("@/app/api/admin/payouts/[transferId]/retry/route");

    const resInit = await POST(
      new Request(`http://localhost:3000/api/admin/payouts/${TRANSFER_INITIATED}/retry`, {
        method: "POST",
        headers: await authHeader("admin"),
      }),
      { params: Promise.resolve({ transferId: TRANSFER_INITIATED }) }
    );
    expect(resInit.status).toBe(409);
    expect((await resInit.json()).code).toBe("PAYOUT_IN_PROGRESS");

    const resDone = await POST(
      new Request(`http://localhost:3000/api/admin/payouts/${TRANSFER_SETTLED}/retry`, {
        method: "POST",
        headers: await authHeader("admin"),
      }),
      { params: Promise.resolve({ transferId: TRANSFER_SETTLED }) }
    );
    expect(resDone.status).toBe(409);
    expect((await resDone.json()).code).toBe("ALREADY_SETTLED");
    expect(disburseMock).not.toHaveBeenCalled();
  });

  it("Safeguard #2: reverts INITIATED -> FAILED/RETRY with last_error if disburseInstantPayout throws", async () => {
    seedBalancedIstDay();
    disburseMock.mockRejectedValueOnce(new Error("ECONNRESET bank socket closed"));

    const { POST } = await import("@/app/api/admin/payouts/[transferId]/retry/route");
    const res = await POST(
      new Request(`http://localhost:3000/api/admin/payouts/${TRANSFER_QR_RETRY}/retry`, {
        method: "POST",
        headers: await authHeader("admin"),
      }),
      { params: Promise.resolve({ transferId: TRANSFER_QR_RETRY }) }
    );
    const body = await res.json();

    expect(res.status).toBe(502);
    expect(body.code).toBe("PAYOUT_TEMPORARY_ERROR");
    const transfer = state.payout_transfers.get(TRANSFER_QR_RETRY)!;
    // Was retry_count=2, so 3rd failed attempt escalates to FAILED (never stuck in INITIATED!)
    expect(transfer.status).toBe("FAILED");
    expect(transfer.retry_count).toBe(3);
    expect(String(transfer.last_error)).toContain("ECONNRESET");
  });
});

describe("POST /api/admin/payouts/retry-pending", () => {
  it("escalates RETRY -> FAILED at retry_count 3 and supports CRON_SECRET auth", async () => {
    seedBalancedIstDay();
    disburseMock
      .mockResolvedValueOnce({ ok: false, error: "bank down 1", status: "RETRY" })
      .mockResolvedValueOnce({ ok: false, error: "bank down 2", status: "RETRY" });

    const { POST } = await import("@/app/api/admin/payouts/retry-pending/route");
    const res = await POST(
      new Request("http://localhost:3000/api/admin/payouts/retry-pending", {
        method: "POST",
        headers: { "x-cron-secret": "test-cron-secret-phase8" },
      })
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({
      processed: 2,
      succeeded: 0,
      retried: 1, // TRANSFER_CANCEL_RETRY: 1 -> 2 (stays RETRY)
      failed: 1, // TRANSFER_QR_RETRY: 2 -> 3 (escalated to FAILED)
    });
    expect(state.payout_transfers.get(TRANSFER_CANCEL_RETRY)!.status).toBe("RETRY");
    expect(state.payout_transfers.get(TRANSFER_QR_RETRY)!.status).toBe("FAILED");
  });

  it("blocks invalid CRON_SECRET without admin auth (401)", async () => {
    const { POST } = await import("@/app/api/admin/payouts/retry-pending/route");
    const res = await POST(
      new Request("http://localhost:3000/api/admin/payouts/retry-pending", {
        method: "POST",
        headers: { "x-cron-secret": "wrong-secret" },
      })
    );
    expect(res.status).toBe(401);
  });
});

describe("POST /api/admin/payouts/[transferId]/manual-override", () => {
  it("marks MANUAL_PAID with external_utr and unblocks DRIVER_AT_RESTAURANT for payout_ transfers", async () => {
    seedBalancedIstDay();
    const { POST } = await import(
      "@/app/api/admin/payouts/[transferId]/manual-override/route"
    );
    const res = await POST(
      new Request(
        `http://localhost:3000/api/admin/payouts/${TRANSFER_QR_RETRY}/manual-override`,
        {
          method: "POST",
          headers: {
            ...(await authHeader("admin")),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            external_utr: "UTR429912345678",
            note: "HDFC IMPS manual settlement",
          }),
        }
      ),
      { params: Promise.resolve({ transferId: TRANSFER_QR_RETRY }) }
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.order_advanced).toBe(true);
    expect(state.payout_transfers.get(TRANSFER_QR_RETRY)!.status).toBe("MANUAL_PAID");
    expect(state.payout_transfers.get(TRANSFER_QR_RETRY)!.pg_transfer_ref).toBe(
      "UTR429912345678"
    );
    expect(state.orders.get(ORDER_ACTIVE_RETRY)!.status).toBe("OUT_FOR_DELIVERY");
  });

  it("keeps CANCELLED_POST_ACCEPT untouched for cancel_ transfers", async () => {
    seedBalancedIstDay();
    const { POST } = await import(
      "@/app/api/admin/payouts/[transferId]/manual-override/route"
    );
    const res = await POST(
      new Request(
        `http://localhost:3000/api/admin/payouts/${TRANSFER_CANCEL_RETRY}/manual-override`,
        {
          method: "POST",
          headers: {
            ...(await authHeader("admin")),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ external_utr: "UTR_CANCEL_9988" }),
        }
      ),
      { params: Promise.resolve({ transferId: TRANSFER_CANCEL_RETRY }) }
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.order_advanced).toBe(false);
    expect(state.payout_transfers.get(TRANSFER_CANCEL_RETRY)!.status).toBe(
      "MANUAL_PAID"
    );
    expect(state.orders.get(ORDER_CANCEL_STAGE2)!.status).toBe(
      "CANCELLED_POST_ACCEPT"
    );
  });

  it("Safeguard #3: rejects invalid/malformed external_utr with 400 and already-settled with 409", async () => {
    seedBalancedIstDay();
    const { POST } = await import(
      "@/app/api/admin/payouts/[transferId]/manual-override/route"
    );

    for (const badUtr of ["abc", "UTR with spaces", "bad@utr#123"]) {
      const resBad = await POST(
        new Request(
          `http://localhost:3000/api/admin/payouts/${TRANSFER_QR_RETRY}/manual-override`,
          {
            method: "POST",
            headers: {
              ...(await authHeader("admin")),
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ external_utr: badUtr }),
          }
        ),
        { params: Promise.resolve({ transferId: TRANSFER_QR_RETRY }) }
      );
      expect(resBad.status).toBe(400);
    }

    const resSettled = await POST(
      new Request(
        `http://localhost:3000/api/admin/payouts/${TRANSFER_SETTLED}/manual-override`,
        {
          method: "POST",
          headers: {
            ...(await authHeader("admin")),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ external_utr: "UTR_VALID_12345" }),
        }
      ),
      { params: Promise.resolve({ transferId: TRANSFER_SETTLED }) }
    );
    expect(resSettled.status).toBe(409);
    expect((await resSettled.json()).code).toBe("ALREADY_SETTLED");
  });
});

describe("GET /api/admin/finance (IST Reconciliation & Urgent Alerts)", () => {
  it.each(["SETTLED", "PAYU_RELEASE_REQUESTED", "RELEASED_ON_QR_SCAN"])(
    "includes %s QR settlements once, even alongside legacy records", async (status) => {
      seedBalancedIstDay();
      const { GET } = await import("@/app/api/admin/finance/route");
      state.order_settlement_splits.set("qr", {
        id: "qr", order_id: ORDER_DELIVERED, restaurant_status: status, restaurant_amount_paise: 18000,
      });
      for (const legacy of [true, false]) {
        if (!legacy) state.payout_transfers.delete(TRANSFER_SETTLED);
        const res = await GET(new Request("http://localhost/api/admin/finance?date=" + IST_DATE,
          { headers: await authHeader("admin") }));
        expect((await res.json()).reconciliation).toMatchObject({
          restaurant_payouts_settled_paise: legacy || status === "SETTLED" ? 18000 : 0,
          restaurant_payouts_pending_paise: legacy || status === "SETTLED" ? 35000 : 53000,
          reconciliation_diff_paise: 0,
        });
      }
    }
  );

  it("computes exact balanced integer-paise IST day reconciliation and cross-date urgent payouts", async () => {
    seedBalancedIstDay();
    const { GET } = await import("@/app/api/admin/finance/route");
    const res = await GET(
      new Request(`http://localhost:3000/api/admin/finance?date=${IST_DATE}`, {
        method: "GET",
        headers: await authHeader("admin"),
      })
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.reconciliation).toMatchObject({
      date_ist: IST_DATE,
      order_counts: {
        total: 4,
        delivered: 1,
        active: 1,
        cancelled_free: 1,
        cancelled_post_accept: 1,
      },
      gross_customer_upi_paise: 16100 + 13100 + 18100 + 23500, // 70800
      gross_wallet_credits_used_paise: 5000,
      total_inflow_paise: 75800,
      restaurant_payouts_settled_paise: 18000,
      restaurant_payouts_pending_paise: 15000 + 20000, // 35000
      driver_earnings_paise: 2500,
      driver_travel_comp_paise: 2500,
      // Non-order 50000 seed CREDIT MUST be excluded (Safeguard #1)
      customer_refunds_paise: 13100,
      // Platform fee on DELIVERED (600) + CANCELLED_POST_ACCEPT (600) + ACTIVE (600)
      net_platform_margin_paise: 1800,
      // Active order already has RETRY transfer (20000 in pending), so escrow holds ONLY delivery_fee_paise (2900)
      active_escrow_held_paise: 2900,
      reconciliation_diff_paise: 0,
      is_reconciled: true,
    });

    // Cross-date FAILED payout from 2026-12-23 must appear in urgent_payouts
    const urgentIds = body.urgent_payouts.map((t: { id: string }) => t.id);
    expect(urgentIds).toContain(TRANSFER_PRIOR_FAILED);
    expect(urgentIds).toContain(TRANSFER_QR_RETRY);
    expect(urgentIds).toContain(TRANSFER_CANCEL_RETRY);
  });

  it("flags is_reconciled: false when a ledger entry is missing", async () => {
    seedBalancedIstDay();
    // Remove driver earning ledger entry to simulate an accounting mismatch
    state.wallet_ledger.delete("l-earn-1");

    const { GET } = await import("@/app/api/admin/finance/route");
    const res = await GET(
      new Request(`http://localhost:3000/api/admin/finance?date=${IST_DATE}`, {
        method: "GET",
        headers: await authHeader("admin"),
      })
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.reconciliation.is_reconciled).toBe(false);
    expect(body.reconciliation.reconciliation_diff_paise).toBe(2500);
  });

  it("blocks non-admin roles with 403", async () => {
    const { GET } = await import("@/app/api/admin/finance/route");
    for (const role of ["customer", "driver", "merchant"] as const) {
      const res = await GET(
        new Request(`http://localhost:3000/api/admin/finance?date=${IST_DATE}`, {
          method: "GET",
          headers: await authHeader(role),
        })
      );
      expect(res.status).toBe(403);
    }
  });

  it("tracks Section 9(5) GST Payable separately and reconciles GST-inclusive orders to 0 paise", async () => {
    state.orders.set(ORDER_DELIVERED, {
      id: ORDER_DELIVERED,
      order_code: "FD-GST001",
      restaurant_id: REST_1,
      driver_id: "33333333-3333-4333-8333-333333333333",
      status: "DELIVERED",
      cancel_stage: null,
      food_base_paise: 18000,
      food_gst_paise: 900,
      food_subtotal_paise: 18900,
      delivery_base_paise: 2500,
      delivery_gst_paise: 125,
      delivery_fee_paise: 2625,
      platform_fee_paise: 0,
      wallet_used_paise: 21525,
      upi_paid_paise: 0,
      total_paise: 21525,
      qr_scanned_at: IN_DAY_ISO,
      created_at: IN_DAY_ISO,
    });
    state.payout_transfers.set(TRANSFER_SETTLED, {
      id: TRANSFER_SETTLED,
      order_id: ORDER_DELIVERED,
      recipient_type: "RESTAURANT",
      recipient_id: REST_1,
      amount_paise: 18000,
      pg_transfer_ref: "UTR_GST_001",
      status: "SUCCESS",
      retry_count: 0,
      last_error: null,
      idempotency_key: formatOrderPayoutIdempotencyKey(ORDER_DELIVERED),
      created_at: IN_DAY_ISO,
      updated_at: IN_DAY_ISO,
    });
    state.wallet_ledger.set("l-earn-gst", {
      id: "l-earn-gst",
      order_id: ORDER_DELIVERED,
      entry_type: "DRIVER_EARNING",
      amount_paise: 2500,
    });

    const { GET } = await import("@/app/api/admin/finance/route");
    const res = await GET(
      new Request(`http://localhost:3000/api/admin/finance?date=${IST_DATE}`, {
        method: "GET",
        headers: await authHeader("admin"),
      })
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.reconciliation).toMatchObject({
      total_inflow_paise: 21525,
      restaurant_payouts_settled_paise: 18000,
      driver_earnings_paise: 2500,
      food_gst_payable_paise: 900,
      delivery_gst_payable_paise: 125,
      gst_payable_paise: 1025,
      reconciliation_diff_paise: 0,
      is_reconciled: true,
    });
  });

  it("reconciles ITEMS_INSERT_FAILED, POST_CAPTURE_ROLLBACK, and QR_SCANNED_PAID without transfer row to 0 paise", async () => {
    state.orders.set("e1111111-1111-4111-8111-111111110010", {
      id: "e1111111-1111-4111-8111-111111110010",
      order_code: "FD-FAILIT",
      restaurant_id: REST_1,
      status: "CANCELLED_FREE",
      cancel_stage: "ITEMS_INSERT_FAILED",
      food_base_paise: 10000,
      food_gst_paise: 500,
      food_subtotal_paise: 10500,
      delivery_base_paise: 2500,
      delivery_gst_paise: 125,
      delivery_fee_paise: 2625,
      platform_fee_paise: 0,
      wallet_used_paise: 0,
      upi_paid_paise: 13125,
      total_paise: 13125,
      created_at: IN_DAY_ISO,
    });
    state.orders.set("e1111111-1111-4111-8111-111111110011", {
      id: "e1111111-1111-4111-8111-111111110011",
      order_code: "FD-PCROLL",
      restaurant_id: REST_1,
      status: "CANCELLED_FREE",
      cancel_stage: "POST_CAPTURE_ROLLBACK",
      food_base_paise: 10000,
      food_gst_paise: 500,
      food_subtotal_paise: 10500,
      delivery_base_paise: 2500,
      delivery_gst_paise: 125,
      delivery_fee_paise: 2625,
      platform_fee_paise: 0,
      wallet_used_paise: 13125,
      upi_paid_paise: 0,
      total_paise: 13125,
      created_at: IN_DAY_ISO,
    });
    state.orders.set("e1111111-1111-4111-8111-111111110012", {
      id: "e1111111-1111-4111-8111-111111110012",
      order_code: "FD-QRWIN",
      restaurant_id: REST_1,
      status: "QR_SCANNED_PAID",
      cancel_stage: null,
      food_base_paise: 10000,
      food_gst_paise: 500,
      food_subtotal_paise: 10500,
      delivery_base_paise: 2500,
      delivery_gst_paise: 125,
      delivery_fee_paise: 2625,
      platform_fee_paise: 0,
      wallet_used_paise: 0,
      upi_paid_paise: 13125,
      total_paise: 13125,
      created_at: IN_DAY_ISO,
    });

    const { GET } = await import("@/app/api/admin/finance/route");
    const res = await GET(
      new Request(`http://localhost:3000/api/admin/finance?date=${IST_DATE}`, {
        method: "GET",
        headers: await authHeader("admin"),
      })
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.reconciliation.reconciliation_diff_paise).toBe(0);
    expect(body.reconciliation.is_reconciled).toBe(true);
    expect(body.reconciliation.active_escrow_held_paise).toBe(12500);
  });

  it("blocks retry and manual-override for CANCELLED_FREE orders (409 ORDER_CANCELLED_NO_PAYOUT)", async () => {
    seedBalancedIstDay();
    state.orders.get(ORDER_ACTIVE_RETRY)!.status = "CANCELLED_FREE";

    const { POST: retryPost } = await import(
      "@/app/api/admin/payouts/[transferId]/retry/route"
    );
    const resRetry = await retryPost(
      new Request(
        `http://localhost:3000/api/admin/payouts/${TRANSFER_QR_RETRY}/retry`,
        { method: "POST", headers: await authHeader("admin") }
      ),
      { params: Promise.resolve({ transferId: TRANSFER_QR_RETRY }) }
    );
    expect(resRetry.status).toBe(409);
    expect((await resRetry.json()).code).toBe("ORDER_CANCELLED_NO_PAYOUT");

    const { POST: overridePost } = await import(
      "@/app/api/admin/payouts/[transferId]/manual-override/route"
    );
    const resOverride = await overridePost(
      new Request(
        `http://localhost:3000/api/admin/payouts/${TRANSFER_QR_RETRY}/manual-override`,
        {
          method: "POST",
          headers: {
            ...(await authHeader("admin")),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ external_utr: "UTR_BLOCKED_123" }),
        }
      ),
      { params: Promise.resolve({ transferId: TRANSFER_QR_RETRY }) }
    );
    expect(resOverride.status).toBe(409);
    expect((await resOverride.json()).code).toBe("ORDER_CANCELLED_NO_PAYOUT");
  });

  it("normalizes UTR, blocks duplicate UTRs, preserves last_error, and records audit columns", async () => {
    seedBalancedIstDay();
    const { POST: overridePost } = await import(
      "@/app/api/admin/payouts/[transferId]/manual-override/route"
    );

    // Duplicate against TRANSFER_SETTLED ("UTR_DEL_001"), case-insensitive
    const resDup = await overridePost(
      new Request(
        `http://localhost:3000/api/admin/payouts/${TRANSFER_QR_RETRY}/manual-override`,
        {
          method: "POST",
          headers: {
            ...(await authHeader("admin")),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ external_utr: "utr_del_001" }),
        }
      ),
      { params: Promise.resolve({ transferId: TRANSFER_QR_RETRY }) }
    );
    expect(resDup.status).toBe(409);
    expect((await resDup.json()).code).toBe("DUPLICATE_UTR");

    // Valid unique UTR preserves original last_error and sets audit columns
    const resOk = await overridePost(
      new Request(
        `http://localhost:3000/api/admin/payouts/${TRANSFER_QR_RETRY}/manual-override`,
        {
          method: "POST",
          headers: {
            ...(await authHeader("admin")),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            external_utr: "utr_audit_999",
            note: "Settled via NEFT",
          }),
        }
      ),
      { params: Promise.resolve({ transferId: TRANSFER_QR_RETRY }) }
    );
    expect(resOk.status).toBe(200);
    const updated = state.payout_transfers.get(TRANSFER_QR_RETRY)!;
    expect(updated.pg_transfer_ref).toBe("UTR_AUDIT_999");
    expect(updated.last_error).toBe("gateway 504");
    expect(updated.overridden_by).toBe(DEV_SEED_USERS.admin.id);
    expect(updated.override_note).toBe("Settled via NEFT");
    expect(typeof updated.overridden_at).toBe("string");
  });

  it("surfaces stale INITIATED (>5m) in urgent_payouts and allows retry/manual override", async () => {
    seedBalancedIstDay();
    const staleIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    state.payout_transfers.set(TRANSFER_INITIATED, {
      id: TRANSFER_INITIATED,
      order_id: ORDER_ACTIVE_RETRY,
      recipient_type: "RESTAURANT",
      recipient_id: REST_1,
      amount_paise: 20000,
      status: "INITIATED",
      retry_count: 1,
      last_error: null,
      idempotency_key: formatOrderPayoutIdempotencyKey(ORDER_ACTIVE_RETRY),
      created_at: staleIso,
      updated_at: staleIso,
    });

    const { GET } = await import("@/app/api/admin/finance/route");
    const finRes = await GET(
      new Request(`http://localhost:3000/api/admin/finance?date=${IST_DATE}`, {
        method: "GET",
        headers: await authHeader("admin"),
      })
    );
    const finBody = await finRes.json();
    const staleRow = finBody.urgent_payouts.find(
      (t: { id: string }) => t.id === TRANSFER_INITIATED
    );
    expect(staleRow).toBeDefined();
    expect(staleRow.is_stale_initiated).toBe(true);

    const { POST: retryPost } = await import(
      "@/app/api/admin/payouts/[transferId]/retry/route"
    );
    const retryRes = await retryPost(
      new Request(
        `http://localhost:3000/api/admin/payouts/${TRANSFER_INITIATED}/retry`,
        { method: "POST", headers: await authHeader("admin") }
      ),
      { params: Promise.resolve({ transferId: TRANSFER_INITIATED }) }
    );
    expect(retryRes.status).toBe(200);
    expect(state.payout_transfers.get(TRANSFER_INITIATED)!.status).toBe("SUCCESS");
  });

  it("reports wallet_integrity OK when balanced and DRIFT when wallet_accounts diverges", async () => {
    state.wallet_accounts.set("w-1", {
      id: "w-1",
      cached_balance_paise: 5000,
      held_balance_paise: 0,
    });
    state.wallet_ledger.set("wl-1", {
      id: "wl-1",
      wallet_id: "w-1",
      order_id: null,
      entry_type: "CREDIT",
      amount_paise: 5000,
    });

    const { GET } = await import("@/app/api/admin/finance/route");
    const okRes = await GET(
      new Request(`http://localhost:3000/api/admin/finance?date=${IST_DATE}`, {
        method: "GET",
        headers: await authHeader("admin"),
      })
    );
    expect((await okRes.json()).wallet_integrity.status).toBe("OK");

    state.wallet_accounts.get("w-1")!.cached_balance_paise = 6000;
    const driftRes = await GET(
      new Request(`http://localhost:3000/api/admin/finance?date=${IST_DATE}`, {
        method: "GET",
        headers: await authHeader("admin"),
      })
    );
    const driftBody = await driftRes.json();
    expect(driftBody.wallet_integrity.status).toBe("DRIFT");
    expect(driftBody.wallet_integrity.drifted_accounts).toBe(1);
    expect(driftBody.wallet_integrity.total_diff_paise).toBe(1000);
  });

  it("excludes is_test_archived orders and VOIDED payout_transfers from reconciliation & urgent queue, and rejects retry/manual override with 409 TRANSFER_VOIDED", async () => {
    const archivedOrderId = "e1111111-1111-4111-8111-111111110099";
    const voidedTransferId = "f1111111-1111-4111-8111-111111110099";

    state.orders.set(archivedOrderId, {
      id: archivedOrderId,
      order_code: "FD-ARCH99",
      restaurant_id: REST_1,
      driver_id: "33333333-3333-4333-8333-333333333333",
      status: "CANCELLED_POST_ACCEPT",
      cancel_stage: "CUSTOMER_STAGE_2_TRAVEL_COMP",
      is_test_archived: true,
      test_archive_reason: "Pre-launch synthetic test order",
      food_base_paise: 8500,
      food_gst_paise: 425,
      food_subtotal_paise: 8925,
      delivery_base_paise: 2500,
      delivery_gst_paise: 125,
      delivery_fee_paise: 2625,
      platform_fee_paise: 0,
      wallet_used_paise: 0,
      upi_paid_paise: 11550,
      total_paise: 11550,
      created_at: IN_DAY_ISO,
    });
    state.payout_transfers.set(voidedTransferId, {
      id: voidedTransferId,
      order_id: archivedOrderId,
      recipient_type: "RESTAURANT",
      recipient_id: REST_1,
      amount_paise: 8500,
      pg_transfer_ref: null,
      status: "VOIDED",
      retry_count: 3,
      last_error: null,
      idempotency_key: formatCancelPayoutIdempotencyKey(archivedOrderId),
      created_at: IN_DAY_ISO,
      updated_at: IN_DAY_ISO,
    });

    const { GET } = await import("@/app/api/admin/finance/route");
    const finRes = await GET(
      new Request(`http://localhost:3000/api/admin/finance?date=${IST_DATE}`, {
        method: "GET",
        headers: await authHeader("admin"),
      })
    );
    expect(finRes.status).toBe(200);
    const finBody = await finRes.json();
    expect(finBody.reconciliation).toMatchObject({
      order_counts: { total: 0 },
      total_inflow_paise: 0,
      restaurant_payouts_pending_paise: 0,
      reconciliation_diff_paise: 0,
      is_reconciled: true,
    });
    expect(finBody.urgent_payouts).toHaveLength(0);

    const { POST: retryPost } = await import(
      "@/app/api/admin/payouts/[transferId]/retry/route"
    );
    const retryRes = await retryPost(
      new Request(
        `http://localhost:3000/api/admin/payouts/${voidedTransferId}/retry`,
        { method: "POST", headers: await authHeader("admin") }
      ),
      { params: Promise.resolve({ transferId: voidedTransferId }) }
    );
    expect(retryRes.status).toBe(409);
    expect((await retryRes.json()).code).toBe("TRANSFER_VOIDED");
    expect(disburseMock).not.toHaveBeenCalled();

    const { POST: overridePost } = await import(
      "@/app/api/admin/payouts/[transferId]/manual-override/route"
    );
    const overrideRes = await overridePost(
      new Request(
        `http://localhost:3000/api/admin/payouts/${voidedTransferId}/manual-override`,
        {
          method: "POST",
          headers: {
            ...(await authHeader("admin")),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ external_utr: "UTR_SHOULD_FAIL" }),
        }
      ),
      { params: Promise.resolve({ transferId: voidedTransferId }) }
    );
    expect(overrideRes.status).toBe(409);
    expect((await overrideRes.json()).code).toBe("TRANSFER_VOIDED");
  });
});
