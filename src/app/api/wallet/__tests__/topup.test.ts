import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";
import { paiseToRupees } from "@/lib/money";
import { disburseInstantPayout } from "@/lib/payments/payouts";
import { signWebhookPayload } from "@/lib/payments/provider";
import { resetRateLimitStore } from "@/lib/rate-limit";

const CUSTOMER = DEV_SEED_USERS.customer;

interface Row extends Record<string, unknown> {
  id: string;
}

const state = {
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
  state.topups.clear();
  state.wallets.clear();
  state.ledger.clear();
  state.seq = 0;
  getWallet(CUSTOMER.id);
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    async rpc(fn: string, args: Record<string, unknown>) {
      const key = String(args.p_idempotency_key);
      const existing = state.ledger.get(key);
      if (existing) {
        return { data: existing, error: null };
      }

      if (fn === "credit_wallet_atomic") {
        const userId = String(args.p_user_id);
        const amount = Number(args.p_amount_paise);
        const w = getWallet(userId);
        w.cached_balance_paise += amount;
        const entry: Row = {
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
        state.ledger.set(key, entry);
        return { data: entry, error: null };
      }

      return { data: null, error: { message: `Unhandled RPC: ${fn}` } };
    },
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let mode: "select" | "insert" | "update" = "select";
      let payload: Row | null = null;

      const getMap = () => {
        if (table === "wallet_topup_orders") return state.topups;
        if (table === "wallet_accounts")
          return state.wallets as unknown as Map<string, Row>;
        if (table === "wallet_ledger") return state.ledger;
        throw new Error(`Unexpected table: ${table}`);
      };

      let upsertPayload: Row | null = null;
      let upsertIgnore = false;

      const execute = (): Row[] => {
        const map = getMap();
        if (upsertPayload) {
          const key = String(upsertPayload.user_id ?? upsertPayload.id);
          const existing = map.get(key);
          if (existing) {
            if (!upsertIgnore) {
              Object.assign(existing, upsertPayload);
            }
            return [{ ...existing }];
          }
          const created: Row = {
            cached_balance_paise: 0,
            held_balance_paise: 0,
            updated_at: new Date().toISOString(),
            ...upsertPayload,
            id: (upsertPayload.id as string | undefined) ?? `w-${key}`,
          };
          map.set(key, created);
          return [{ ...created }];
        }
        if (mode === "insert" && payload) {
          const row: Row = { ...payload };
          map.set(row.id, row);
          return [{ ...row }];
        }
        const matched = [...map.values()].filter((r) => filters.every((f) => f(r)));
        if (mode === "update" && payload) {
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
        insert(data: Row) {
          mode = "insert";
          payload = data;
          return builder;
        },
        upsert(data: Record<string, unknown>, opts?: { ignoreDuplicates?: boolean }) {
          upsertPayload = data as Row;
          upsertIgnore = Boolean(opts?.ignoreDuplicates);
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
        order() {
          return builder;
        },
        limit() {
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

import { GET as fetchWalletRoute } from "@/app/api/wallet/route";
import { POST as createTopup } from "@/app/api/wallet/topup/create/route";
import { POST as verifyTopup } from "@/app/api/wallet/topup/verify/route";
import { POST as cashfreeWebhook } from "@/app/api/webhooks/cashfree/route";

describe("Real Cashfree Wallet Top-Up & Payout Manual Fallback", () => {
  const fetchSpy = vi.spyOn(globalThis, "fetch");

  beforeEach(() => {
    resetRateLimitStore();
    resetState();
    fetchSpy.mockReset();
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("DEV_AUTH_SECRET", "topup-test-dev-secret-1234567890");
    vi.stubEnv("ENABLE_WALLET_TOPUP", "true");
    vi.stubEnv("PAYMENT_MODE", "sandbox");
    vi.stubEnv("PAYMENT_GATEWAY", "cashfree");
    vi.stubEnv("CASHFREE_APP_ID", "cf_test_app_id");
    vi.stubEnv("CASHFREE_SECRET_KEY", "cf_test_secret_key");
    vi.stubEnv("CASHFREE_WEBHOOK_SECRET", "cf_test_webhook_secret");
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

  it("creates a real Cashfree sandbox order for wallet top-up and blocks mock mode", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          cf_order_id: 987654,
          payment_session_id: "session_cf_sandbox_123",
          payment_link: "https://sandbox.cashfree.com/pay/123",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const res = await createTopup(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/topup/create", {
        method: "POST",
        headers: await customerHeaders(),
        body: JSON.stringify({ amount_paise: 20000 }),
      })
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.topup_order_id).toMatch(/^topup_[a-f0-9]{32}$/);
    expect(body.payment_session_id).toBe("session_cf_sandbox_123");
    expect(body.mode).toBe("sandbox");
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://sandbox.cashfree.com/pg/orders",
      expect.objectContaining({ method: "POST" })
    );

    const sentBody = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body));
    expect(sentBody.order_amount).toBe("200.00");
    expect(sentBody.order_meta.notify_url).toBe(
      "https://food-direct-rosy.vercel.app/api/webhooks/cashfree"
    );

    // Blocked when PAYMENT_MODE=mock
    vi.stubEnv("PAYMENT_MODE", "mock");
    const mockRes = await createTopup(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/topup/create", {
        method: "POST",
        headers: await customerHeaders(),
        body: JSON.stringify({ amount_paise: 20000 }),
      })
    );
    expect(mockRes.status).toBe(400);
  });

  it("credits wallet EXACTLY ONCE even when both Cashfree webhook and verify endpoint succeed", async () => {
    fetchSpy
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            cf_order_id: 112233,
            payment_session_id: "session_cf_dual_check",
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            order_id: "placeholder",
            order_status: "PAID",
            order_amount: "500.00",
            cf_order_id: 112233,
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
    const { topup_order_id: topupId } = (await createRes.json()) as {
      topup_order_id: string;
    };

    // 1. Forged signature rejected with 401
    const rawBody = JSON.stringify({
      type: "PAYMENT_SUCCESS_WEBHOOK",
      data: {
        order: { order_id: topupId, order_amount: paiseToRupees(50000) },
        payment: { cf_payment_id: "pay_99", payment_amount: "500.00" },
      },
    });
    const ts = String(Date.now());
    const forgedRes = await cashfreeWebhook(
      new Request("https://food-direct-rosy.vercel.app/api/webhooks/cashfree", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-webhook-timestamp": ts,
          "x-webhook-signature": "invalid-sig",
        },
        body: rawBody,
      })
    );
    expect(forgedRes.status).toBe(401);
    expect(getWallet(CUSTOMER.id).cached_balance_paise).toBe(0);

    // 2. Amount mismatch rejected with 400
    const badBody = JSON.stringify({
      type: "PAYMENT_SUCCESS_WEBHOOK",
      data: {
        order: { order_id: topupId, order_amount: "10.00" },
        payment: { payment_amount: "10.00" },
      },
    });
    const mismatchRes = await cashfreeWebhook(
      new Request("https://food-direct-rosy.vercel.app/api/webhooks/cashfree", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-webhook-timestamp": ts,
          "x-webhook-signature": signWebhookPayload(badBody, ts),
        },
        body: badBody,
      })
    );
    expect(mismatchRes.status).toBe(400);
    expect(getWallet(CUSTOMER.id).cached_balance_paise).toBe(0);

    // 3. Valid webhook credits ₹500.00 once
    const validSig = signWebhookPayload(rawBody, ts);
    const whRes = await cashfreeWebhook(
      new Request("https://food-direct-rosy.vercel.app/api/webhooks/cashfree", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-webhook-timestamp": ts,
          "x-webhook-signature": validSig,
        },
        body: rawBody,
      })
    );
    expect(whRes.status).toBe(200);
    expect(getWallet(CUSTOMER.id).cached_balance_paise).toBe(50000);

    // 4. Duplicate webhook is strictly idempotent
    const whDup = await cashfreeWebhook(
      new Request("https://food-direct-rosy.vercel.app/api/webhooks/cashfree", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-webhook-timestamp": ts,
          "x-webhook-signature": validSig,
        },
        body: rawBody,
      })
    );
    expect(whDup.status).toBe(200);
    expect(getWallet(CUSTOMER.id).cached_balance_paise).toBe(50000);

    // 5. Return-redirect verify endpoint ALSO shares `cf_topup_<id>` -> still ₹500.00 (zero double-credit!)
    const verifyRes = await verifyTopup(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/topup/verify", {
        method: "POST",
        headers: await customerHeaders(),
        body: JSON.stringify({ topup_order_id: topupId }),
      })
    );
    expect(verifyRes.status).toBe(200);
    const verifyBody = await verifyRes.json();
    expect(verifyBody.credited).toBe(true);
    expect(getWallet(CUSTOMER.id).cached_balance_paise).toBe(50000);
    expect(state.ledger.size).toBe(1);
  });

  it("queues Counter QR payouts cleanly for manual UTR settlement when Cashfree Payouts keys are unset", async () => {
    const result = await disburseInstantPayout({
      beneficiaryId: "ben_vja_sltc0001",
      amountPaise: 18000,
      idempotencyKey: "payout_11111111111141118111111111111111",
      orderCode: "FD-PAY001",
      restaurantName: "Sri Lakshmi Tiffin Center",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe("RETRY");
      expect(result.error).toContain("/admin/finance");
    }
  });

  it("deduplicates Cashfree top-up sessions when client_idempotency_key matches", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          cf_order_id: 445566,
          payment_session_id: "session_cf_idem_1",
        }),
        { status: 200 }
      )
    );

    const headers = await customerHeaders();
    const first = await createTopup(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/topup/create", {
        method: "POST",
        headers,
        body: JSON.stringify({
          amount_paise: 25000,
          client_idempotency_key: "topup_key_xyz",
        }),
      })
    );
    expect(first.status).toBe(201);
    const firstJson = await first.json();
    expect(firstJson.payment_session_id).toBe("session_cf_idem_1");

    const second = await createTopup(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/topup/create", {
        method: "POST",
        headers,
        body: JSON.stringify({
          amount_paise: 25000,
          client_idempotency_key: "topup_key_xyz",
        }),
      })
    );
    expect(second.status).toBe(200);
    const secondJson = await second.json();
    expect(secondJson.idempotent).toBe(true);
    expect(secondJson.topup_order_id).toBe(firstJson.topup_order_id);
    expect(secondJson.payment_session_id).toBe("session_cf_idem_1");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("blocks top-up create/verify with 403 and exposes wallet_topup_enabled flag", async () => {
    const expectedMsg =
      "Wallet top-ups are currently disabled; please pay per order at checkout.";

    for (const flagValue of [undefined, "false"]) {
      if (flagValue === undefined) {
        delete process.env.ENABLE_WALLET_TOPUP;
      } else {
        vi.stubEnv("ENABLE_WALLET_TOPUP", flagValue);
      }

      const headers = await customerHeaders();
      const createRes = await createTopup(
        new Request("https://food-direct-rosy.vercel.app/api/wallet/topup/create", {
          method: "POST",
          headers,
          body: JSON.stringify({ amount_paise: 20000 }),
        })
      );
      expect(createRes.status).toBe(403);
      expect((await createRes.json()).error).toBe(expectedMsg);

      const verifyRes = await verifyTopup(
        new Request("https://food-direct-rosy.vercel.app/api/wallet/topup/verify", {
          method: "POST",
          headers,
          body: JSON.stringify({
            topup_order_id: "topup_11112222333344445555666677778888",
          }),
        })
      );
      expect(verifyRes.status).toBe(403);
      expect((await verifyRes.json()).error).toBe(expectedMsg);

      const walletRes = await fetchWalletRoute(
        new Request("https://food-direct-rosy.vercel.app/api/wallet", {
          headers,
        })
      );
      expect(walletRes.status).toBe(200);
      expect((await walletRes.json()).wallet_topup_enabled).toBe(false);
    }

    vi.stubEnv("ENABLE_WALLET_TOPUP", "true");
    const enabledWalletRes = await fetchWalletRoute(
      new Request("https://food-direct-rosy.vercel.app/api/wallet", {
        headers: await customerHeaders(),
      })
    );
    expect(enabledWalletRes.status).toBe(200);
    expect((await enabledWalletRes.json()).wallet_topup_enabled).toBe(true);
  });
});
