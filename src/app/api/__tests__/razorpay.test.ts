import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";
import { executeRefundPayout } from "@/lib/orders/refund-policy";
import {
  createEscrowCheckoutSession,
  createWalletTopupSession,
  signRazorpayCheckoutPayload,
  signRazorpayWebhookPayload,
  verifyRazorpayCheckoutSignature,
  verifyRazorpayWebhookSignature,
} from "@/lib/payments/provider";
import { resetRateLimitStore } from "@/lib/rate-limit";
import type { RefundTicketRow } from "@/types/database";

const CUSTOMER = DEV_SEED_USERS.customer;
const ORDER_ID = "c1111111-1111-4111-8111-111111110001";
const TOPUP_ID = "topup_11112222333344445555666677778888";
const TICKET_ID = "d1111111-1111-4111-8111-111111110001";
const RZP_ORDER_ID = "order_TestOrder123456";
const RZP_TOPUP_ORDER_ID = "order_TestTopup123456";
const RZP_PAYMENT_ID = "pay_TestPay123456";
const RZP_REFUND_ID = "rfnd_TestRefund123456";

interface Row extends Record<string, unknown> {
  id: string;
}

const db = {
  users: new Map<string, Row>(),
  orders: new Map<string, Row>(),
  wallet_topup_orders: new Map<string, Row>(),
  wallet_accounts: new Map<string, Row>(),
  wallet_ledger: new Map<string, Row>(),
  refund_tickets: new Map<string, Row>(),
  support_tickets: new Map<string, Row>(),
  seq: 0,
};

function nextUuid(): string {
  db.seq += 1;
  return `99999999-9999-4999-8999-${String(db.seq).padStart(12, "0")}`;
}

function resetDb() {
  db.users.clear();
  db.orders.clear();
  db.wallet_topup_orders.clear();
  db.wallet_accounts.clear();
  db.wallet_ledger.clear();
  db.refund_tickets.clear();
  db.support_tickets.clear();
  db.seq = 0;

  db.users.set(CUSTOMER.id, { ...CUSTOMER });
  db.orders.set(ORDER_ID, {
    id: ORDER_ID,
    order_code: "FD-RZP001",
    customer_id: CUSTOMER.id,
    status: "CREATED",
    wallet_used_paise: 0,
    upi_paid_paise: 24500,
    total_paise: 24500,
    cancel_stage: null,
    pg_payment_session_id: RZP_ORDER_ID,
    pg_payment_id: null,
  });
  db.wallet_topup_orders.set(TOPUP_ID, {
    id: TOPUP_ID,
    user_id: CUSTOMER.id,
    amount_paise: 50000,
    status: "PENDING",
    payment_session_id: RZP_TOPUP_ORDER_ID,
    cf_payment_id: null,
  });
}

vi.mock("@/lib/notifications", () => ({
  dispatchMerchantNewOrderAlert: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    async rpc(fn: string, args: Record<string, unknown>) {
      if (fn === "credit_wallet_atomic") {
        const key = String(args.p_idempotency_key);
        const existing = [...db.wallet_ledger.values()].find(
          (r) => r.idempotency_key === key
        );
        if (existing) return { data: existing, error: null };
        const userId = String(args.p_user_id);
        const amount = Number(args.p_amount_paise);
        const w = db.wallet_accounts.get(userId) ?? {
          id: `w-${userId}`,
          user_id: userId,
          cached_balance_paise: 0,
          held_balance_paise: 0,
        };
        w.cached_balance_paise = Number(w.cached_balance_paise ?? 0) + amount;
        db.wallet_accounts.set(userId, w);
        const led: Row = {
          id: nextUuid(),
          wallet_id: w.id,
          order_id: args.p_order_id ?? null,
          entry_type: args.p_entry_type,
          amount_paise: amount,
          balance_after_paise: w.cached_balance_paise,
          idempotency_key: key,
        };
        db.wallet_ledger.set(led.id, led);
        return { data: led, error: null };
      }
      if (fn === "release_wallet_hold_atomic") {
        const userId = String(args.p_user_id);
        const amount = Number(args.p_amount_paise);
        const w = db.wallet_accounts.get(userId);
        if (w) {
          w.held_balance_paise = Math.max(
            0,
            Number(w.held_balance_paise ?? 0) - amount
          );
          w.cached_balance_paise = Number(w.cached_balance_paise ?? 0) + amount;
        }
        return { data: { ok: true }, error: null };
      }
      return { data: { ok: true }, error: null };
    },
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let updatePatch: Record<string, unknown> | null = null;
      let insertPayload: Record<string, unknown> | null = null;

      const getMap = (): Map<string, Row> => {
        if (table === "users") return db.users;
        if (table === "orders") return db.orders;
        if (table === "wallet_topup_orders") return db.wallet_topup_orders;
        if (table === "wallet_accounts") return db.wallet_accounts;
        if (table === "wallet_ledger") return db.wallet_ledger;
        if (table === "refund_tickets") return db.refund_tickets;
        if (table === "support_tickets") return db.support_tickets;
        throw new Error(`Unexpected table: ${table}`);
      };

      const execute = (): Row[] => {
        const map = getMap();
        if (insertPayload) {
          const row: Row = {
            id: (insertPayload.id as string | undefined) ?? nextUuid(),
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...insertPayload,
          };
          map.set(row.id, row);
          return [{ ...row }];
        }
        const matched = [...map.values()].filter((r) => filters.every((f) => f(r)));
        if (updatePatch) {
          return matched.map((r) => {
            Object.assign(r, updatePatch, { updated_at: new Date().toISOString() });
            return { ...r };
          });
        }
        return matched.map((r) => ({ ...r }));
      };

      const builder = {
        select: () => builder,
        eq(col: string, val: unknown) {
          filters.push((r) => r[col] === val);
          return builder;
        },
        in(col: string, vals: unknown[]) {
          filters.push((r) => vals.includes(r[col]));
          return builder;
        },
        limit: () => builder,
        update(p: Record<string, unknown>) {
          updatePatch = p;
          return builder;
        },
        insert(p: Record<string, unknown>) {
          insertPayload = p;
          return builder;
        },
        async maybeSingle() {
          return { data: execute()[0] ?? null, error: null };
        },
        async single() {
          return { data: execute()[0] ?? null, error: null };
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

async function authHeader() {
  const token = await signDevSessionToken({
    id: CUSTOMER.id,
    phone: CUSTOMER.phone,
    full_name: CUSTOMER.full_name,
    role: CUSTOMER.role,
    is_active: true,
  });
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

describe("Razorpay Integration (Orders, Wallet Top-Ups, Webhooks & RRN Refunds)", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("DEV_AUTH_SECRET", "unit-test-dev-secret-1234567890");
    vi.stubEnv("PAYMENT_MODE", "sandbox");
    vi.stubEnv("PAYMENT_GATEWAY", "razorpay");
    vi.stubEnv("PAYMENT_PROVIDER", "razorpay");
    vi.stubEnv("RAZORPAY_KEY_ID", "rzp_test_unit12345");
    vi.stubEnv("RAZORPAY_KEY_SECRET", "unit_razorpay_key_secret_abc");
    vi.stubEnv("RAZORPAY_WEBHOOK_SECRET", "unit_razorpay_webhook_secret_xyz");
    resetRateLimitStore();
    resetDb();
    fetchSpy = vi.spyOn(globalThis, "fetch");
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
  });

  it("creates Razorpay orders for both Order Checkout and Wallet Top-Up using exact integer paise", async () => {
    fetchSpy
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: RZP_ORDER_ID, amount: 24500, currency: "INR" }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: RZP_TOPUP_ORDER_ID,
            amount: 50000,
            currency: "INR",
          }),
          { status: 200 }
        )
      );

    const checkoutSession = await createEscrowCheckoutSession({
      orderId: ORDER_ID,
      orderCode: "FD-RZP001",
      amountPaise: 24500,
      customerId: CUSTOMER.id,
      customerPhone: CUSTOMER.phone,
      returnUrl: `https://food-direct-rosy.vercel.app/app?payment_order_id=${ORDER_ID}`,
    });

    expect(checkoutSession.provider).toBe("razorpay");
    expect(checkoutSession.razorpay_order_id).toBe(RZP_ORDER_ID);
    expect(checkoutSession.razorpay_key_id).toBe("rzp_test_unit12345");
    expect(checkoutSession.amount_paise).toBe(24500);
    expect(checkoutSession.payment_url).toContain(`/pay/razorpay/${RZP_ORDER_ID}`);

    const sentCheckoutBody = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body));
    expect(sentCheckoutBody.amount).toBe(24500);
    expect(sentCheckoutBody.currency).toBe("INR");
    expect(sentCheckoutBody.notes.purpose).toBe("order_checkout");
    expect(sentCheckoutBody.notes.order_id).toBe(ORDER_ID);

    const topupSession = await createWalletTopupSession({
      topupOrderId: TOPUP_ID,
      amountPaise: 50000,
      customerId: CUSTOMER.id,
      customerPhone: CUSTOMER.phone,
      returnUrl: `https://food-direct-rosy.vercel.app/app?wallet_topup_id=${TOPUP_ID}`,
    });

    expect(topupSession.razorpay_order_id).toBe(RZP_TOPUP_ORDER_ID);
    const sentTopupBody = JSON.parse(String(fetchSpy.mock.calls[1]?.[1]?.body));
    expect(sentTopupBody.amount).toBe(50000);
    expect(sentTopupBody.notes.purpose).toBe("wallet_topup");
    expect(sentTopupBody.notes.wallet_topup_id).toBe(TOPUP_ID);
  });

  it("verifies valid checkout HMAC and rejects tampered signatures with 401", async () => {
    const validSig = signRazorpayCheckoutPayload(RZP_ORDER_ID, RZP_PAYMENT_ID);
    expect(
      verifyRazorpayCheckoutSignature({
        razorpay_order_id: RZP_ORDER_ID,
        razorpay_payment_id: RZP_PAYMENT_ID,
        razorpay_signature: validSig,
      })
    ).toBe(true);
    expect(
      verifyRazorpayCheckoutSignature({
        razorpay_order_id: RZP_ORDER_ID,
        razorpay_payment_id: RZP_PAYMENT_ID,
        razorpay_signature: "0".repeat(validSig.length),
      })
    ).toBe(false);

    const { POST: verifyRoute } = await import(
      "@/app/api/payments/razorpay/verify/route"
    );

    // Tampered signature -> 401
    const badRes = await verifyRoute(
      new Request("http://localhost/api/payments/razorpay/verify", {
        method: "POST",
        headers: await authHeader(),
        body: JSON.stringify({
          razorpay_order_id: RZP_ORDER_ID,
          razorpay_payment_id: RZP_PAYMENT_ID,
          razorpay_signature: "deadbeef".repeat(8),
          order_id: ORDER_ID,
        }),
      })
    );
    expect(badRes.status).toBe(401);

    // Valid signature -> fetches payment -> marks PAID_ESCROW and stores pg_payment_id
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: RZP_PAYMENT_ID,
          order_id: RZP_ORDER_ID,
          amount: 24500,
          currency: "INR",
          status: "captured",
          notes: { order_id: ORDER_ID, purpose: "order_checkout" },
        }),
        { status: 200 }
      )
    );

    const okRes = await verifyRoute(
      new Request("http://localhost/api/payments/razorpay/verify", {
        method: "POST",
        headers: await authHeader(),
        body: JSON.stringify({
          razorpay_order_id: RZP_ORDER_ID,
          razorpay_payment_id: RZP_PAYMENT_ID,
          razorpay_signature: validSig,
          order_id: ORDER_ID,
        }),
      })
    );
    expect(okRes.status).toBe(200);
    expect(db.orders.get(ORDER_ID)?.status).toBe("PAID_ESCROW");
    expect(db.orders.get(ORDER_ID)?.pg_payment_id).toBe(RZP_PAYMENT_ID);
  });

  it("verifies webhook HMAC, handles payment.captured recovery & payment.failed release", async () => {
    expect(
      verifyRazorpayWebhookSignature("{}", crypto.randomBytes(32).toString("hex"))
    ).toBe(false);

    const { POST: webhook } = await import("@/app/api/webhooks/razorpay/route");

    // 1. Tampered webhook rejected with 401
    const badRes = await webhook(
      new Request("http://localhost/api/webhooks/razorpay", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-razorpay-signature": "bad_sig",
        },
        body: JSON.stringify({ event: "payment.captured" }),
      })
    );
    expect(badRes.status).toBe(401);

    // 2. payment.captured recovers wallet top-up idempotently
    const topupRaw = JSON.stringify({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_TopupRec1",
            order_id: RZP_TOPUP_ORDER_ID,
            amount: 50000,
            currency: "INR",
            status: "captured",
            notes: { wallet_topup_id: TOPUP_ID, purpose: "wallet_topup" },
          },
        },
      },
    });
    const topupSig = signRazorpayWebhookPayload(topupRaw);
    const cap1 = await webhook(
      new Request("http://localhost/api/webhooks/razorpay", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-razorpay-signature": topupSig,
        },
        body: topupRaw,
      })
    );
    expect(cap1.status).toBe(200);
    expect(db.wallet_topup_orders.get(TOPUP_ID)?.status).toBe("PAID");
    expect(db.wallet_accounts.get(CUSTOMER.id)?.cached_balance_paise).toBe(50000);

    // Duplicate delivery does NOT double-credit wallet
    const cap2 = await webhook(
      new Request("http://localhost/api/webhooks/razorpay", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-razorpay-signature": topupSig,
        },
        body: topupRaw,
      })
    );
    expect(cap2.status).toBe(200);
    expect(db.wallet_accounts.get(CUSTOMER.id)?.cached_balance_paise).toBe(50000);

    // 3. payment.failed cancels CREATED order & releases held wallet credits
    db.wallet_accounts.get(CUSTOMER.id)!.held_balance_paise = 5000;
    db.orders.get(ORDER_ID)!.wallet_used_paise = 5000;
    const failRaw = JSON.stringify({
      event: "payment.failed",
      payload: {
        payment: {
          entity: {
            id: "pay_Fail1",
            order_id: RZP_ORDER_ID,
            error_description: "Insufficient funds",
            notes: { order_id: ORDER_ID },
          },
        },
      },
    });
    const failRes = await webhook(
      new Request("http://localhost/api/webhooks/razorpay", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-razorpay-signature": signRazorpayWebhookPayload(failRaw),
        },
        body: failRaw,
      })
    );
    expect(failRes.status).toBe(200);
    expect(db.orders.get(ORDER_ID)?.status).toBe("CANCELLED_FREE");
    expect(db.orders.get(ORDER_ID)?.cancel_stage).toBe("PAYMENT_FAILED");
    expect(db.wallet_accounts.get(CUSTOMER.id)?.held_balance_paise).toBe(0);
  });

  it("initiates Razorpay refund without fake RRN, syncs real RRN on refund.processed, and flags refund.failed", async () => {
    db.orders.get(ORDER_ID)!.status = "DELIVERED";
    db.orders.get(ORDER_ID)!.pg_payment_id = RZP_PAYMENT_ID;
    const ticket: RefundTicketRow = {
      id: TICKET_ID,
      order_id: ORDER_ID,
      customer_id: CUSTOMER.id,
      issue_type: "FOOD_QUALITY",
      refund_amount_paise: 10000,
      destination: "ORIGINAL_SOURCE",
      status: "APPROVED",
      rrn_number: null,
      fault_party: "RESTAURANT",
      claim_photo_url: null,
      claim_photo_meta: null,
      priority: 2,
      notes: null,
      affected_items_json: null,
      refund_idempotency_key: null,
      gateway_refund_id: null,
      gateway_refund_meta: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      resolved_at: null,
    };
    db.refund_tickets.set(TICKET_ID, ticket as unknown as Row);

    // Programmatic Razorpay refund returns no immediate RRN -> NEVER fabricates one
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: RZP_REFUND_ID,
          status: "pending",
          acquirer_data: {},
        }),
        { status: 200 }
      )
    );

    const { createAdminClient } = await import("@/lib/supabase/admin");
    const updatedTicket = await executeRefundPayout(
      createAdminClient(),
      ticket,
      "ORIGINAL_SOURCE"
    );
    expect(updatedTicket.status).toBe("INITIATED");
    expect(updatedTicket.rrn_number).toBeNull();
    expect(updatedTicket.gateway_refund_id).toBe(RZP_REFUND_ID);

    // refund.processed webhook populates real acquirer RRN and marks CREDITED
    const { POST: webhook } = await import("@/app/api/webhooks/razorpay/route");
    const procRaw = JSON.stringify({
      event: "refund.processed",
      payload: {
        refund: {
          entity: {
            id: RZP_REFUND_ID,
            payment_id: RZP_PAYMENT_ID,
            acquirer_data: { rrn: "636198765432" },
            notes: { refund_ticket_id: TICKET_ID },
          },
        },
      },
    });
    const procRes = await webhook(
      new Request("http://localhost/api/webhooks/razorpay", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-razorpay-signature": signRazorpayWebhookPayload(procRaw),
        },
        body: procRaw,
      })
    );
    expect(procRes.status).toBe(200);
    expect(db.refund_tickets.get(TICKET_ID)?.status).toBe("CREDITED");
    expect(db.refund_tickets.get(TICKET_ID)?.rrn_number).toBe("636198765432");

    // refund.failed flags Priority 1 alert in support_tickets
    const failRaw = JSON.stringify({
      event: "refund.failed",
      payload: {
        refund: {
          entity: {
            id: "rfnd_Failed999",
            payment_id: RZP_PAYMENT_ID,
            notes: { refund_ticket_id: TICKET_ID },
          },
        },
      },
    });
    const failRes = await webhook(
      new Request("http://localhost/api/webhooks/razorpay", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-razorpay-signature": signRazorpayWebhookPayload(failRaw),
        },
        body: failRaw,
      })
    );
    expect(failRes.status).toBe(200);
    expect(db.refund_tickets.get(TICKET_ID)?.status).toBe("APPROVED");
    expect(db.refund_tickets.get(TICKET_ID)?.priority).toBe(1);
    const alert = [...db.support_tickets.values()].find(
      (s) => s.priority === 1 && s.category === "PAYMENT_REFUND"
    );
    expect(alert).toBeDefined();
  });
});
