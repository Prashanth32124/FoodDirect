import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as adminListWithdrawals } from "@/app/api/admin/withdrawals/route";
import { POST as adminWithdrawalAction } from "@/app/api/admin/withdrawals/[id]/action/route";
import { GET as adminRevealPayoutDetails } from "@/app/api/admin/withdrawals/[id]/payout-details/route";
import { POST as cancelWithdrawal } from "@/app/api/wallet/withdrawals/[id]/cancel/route";
import {
  GET as listWithdrawals,
  POST as createWithdrawal,
} from "@/app/api/wallet/withdrawals/route";
import { POST as payuWebhook } from "@/app/api/webhooks/payu/route";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";
import { formatLedgerEntryPresentation } from "@/lib/order-display-helpers";
import { generatePayuCommandHash, initiatePayuRefund } from "@/lib/payments/payu";
import { resetRateLimitStore } from "@/lib/rate-limit";
import {
  formatWithdrawalStatusLabel,
  isManualPaidSourceRefund,
  resolveRefundStepperState,
} from "@/lib/withdrawals";

const TEST_KEY = "TESTMERCHKEY";
const TEST_SALT = "TESTMERCHSALT123456";
const CUSTOMER = DEV_SEED_USERS.customer;
const DRIVER = DEV_SEED_USERS.driver;
const ADMIN = DEV_SEED_USERS.admin;
const CANCELLED_ORDER_ID = "f1111111-1111-4111-8111-111111110001";

interface Row extends Record<string, unknown> {
  id: string;
}

const db = {
  users: new Map<string, Row>(),
  orders: new Map<string, Row>(),
  wallet_accounts: new Map<string, Row>(),
  wallet_ledger: new Map<string, Row>(),
  withdrawal_requests: new Map<string, Row>(),
  seq: 0,
};

function nextUuid(): string {
  db.seq += 1;
  return `77777777-7777-4777-8777-${String(db.seq).padStart(12, "0")}`;
}

function resetDb() {
  db.users.clear();
  db.orders.clear();
  db.wallet_accounts.clear();
  db.wallet_ledger.clear();
  db.withdrawal_requests.clear();
  db.seq = 0;

  db.users.set(CUSTOMER.id, { ...CUSTOMER });
  db.users.set(DRIVER.id, { ...DRIVER, driver_status: "APPROVED" });
  db.users.set(ADMIN.id, { ...ADMIN, admin_role: "SUPER_ADMIN" });

  db.wallet_accounts.set(CUSTOMER.id, {
    id: `w-${CUSTOMER.id}`,
    user_id: CUSTOMER.id,
    cached_balance_paise: 15000,
    held_balance_paise: 0,
  });
  db.wallet_accounts.set(DRIVER.id, {
    id: `w-${DRIVER.id}`,
    user_id: DRIVER.id,
    cached_balance_paise: 20000,
    held_balance_paise: 0,
  });

  db.orders.set(CANCELLED_ORDER_ID, {
    id: CANCELLED_ORDER_ID,
    order_code: "FD-CANC01",
    customer_id: CUSTOMER.id,
    status: "CANCELLED_FREE",
    upi_paid_paise: 15000,
    pg_payment_id: "403993715599887766",
  });
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    async rpc(fn: string, args: Record<string, unknown>) {
      const userId = String(args.p_user_id);
      const amount = Number(args.p_amount_paise);
      const key = String(args.p_idempotency_key);
      const existing = [...db.wallet_ledger.values()].find(
        (r) => r.idempotency_key === key
      );
      if (existing) return { data: existing, error: null };

      const w = db.wallet_accounts.get(userId);
      if (!w) return { data: null, error: { message: "WALLET_NOT_FOUND" } };

      if (fn === "hold_wallet_atomic") {
        if (Number(w.cached_balance_paise) < amount) {
          return {
            data: null,
            error: { message: "INSUFFICIENT_WALLET_BALANCE" },
          };
        }
        w.cached_balance_paise = Number(w.cached_balance_paise) - amount;
        w.held_balance_paise = Number(w.held_balance_paise) + amount;
      } else if (fn === "release_wallet_hold_atomic") {
        if (Number(w.held_balance_paise) < amount) {
          return {
            data: null,
            error: { message: "INSUFFICIENT_HELD_BALANCE" },
          };
        }
        w.held_balance_paise = Number(w.held_balance_paise) - amount;
        w.cached_balance_paise = Number(w.cached_balance_paise) + amount;
      } else if (fn === "capture_wallet_hold_atomic") {
        if (Number(w.held_balance_paise) < amount) {
          return {
            data: null,
            error: { message: "INSUFFICIENT_HELD_BALANCE" },
          };
        }
        w.held_balance_paise = Number(w.held_balance_paise) - amount;
      }

      const led: Row = {
        id: nextUuid(),
        wallet_id: w.id,
        order_id: args.p_order_id ?? null,
        entry_type: fn,
        amount_paise: amount,
        balance_after_paise: w.cached_balance_paise,
        idempotency_key: key,
      };
      db.wallet_ledger.set(led.id, led);
      return { data: led, error: null };
    },
    from(table: keyof typeof db) {
      const targetMap = db[table] as Map<string, Row>;
      const filters: Array<(row: Row) => boolean> = [];
      let mode: "select" | "insert" | "update" = "select";
      let payload: Record<string, unknown> | null = null;

      const apply = () =>
        [...targetMap.values()].filter((row) => filters.every((f) => f(row)));

      const execute = (): Row[] => {
        if (mode === "insert" && payload) {
          const row: Row = {
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            utr_or_ref: null,
            admin_note: null,
            processed_at: null,
            processed_by: null,
            hold_ledger_entry_id: null,
            settlement_ledger_entry_id: null,
            bank_account_number: null,
            bank_account_number_last4: null,
            ifsc_code: null,
            upi_id: null,
            account_holder_name: null,
            source_order_id: null,
            ...payload,
            id: String(payload.id ?? nextUuid()),
          };
          targetMap.set(row.id, row);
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
        gt(col: string, val: number) {
          filters.push((row) => Number(row[col] ?? 0) > val);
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

describe("Withdrawal & Refund-to-Source Requests", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    resetDb();
    resetRateLimitStore();
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("DEV_AUTH_SECRET", "wd-test-dev-secret-1234567890");
    vi.stubEnv("PAYU_MODE", "live");
    vi.stubEnv("PAYU_MERCHANT_KEY", TEST_KEY);
    vi.stubEnv("PAYU_MERCHANT_SALT", TEST_SALT);
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.unstubAllEnvs();
  });

  it("blocks customer from arbitrary bank withdrawal (403) and validates driver IFSC/UPI", async () => {
    const arbRes = await createWithdrawal(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "POST",
        headers: await authHeaders(CUSTOMER),
        body: JSON.stringify({
          role_context: "customer",
          request_type: "manual_bank_withdrawal",
          amount_paise: 5000,
          payout_method: "bank_transfer",
          account_holder_name: "Test",
          bank_account_number: "123456789012",
          ifsc_code: "HDFC0001234",
        }),
      })
    );
    expect(arbRes.status).toBe(403);

    const badIfsc = await createWithdrawal(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "POST",
        headers: await authHeaders(DRIVER),
        body: JSON.stringify({
          role_context: "driver",
          request_type: "driver_payout",
          amount_paise: 10000,
          payout_method: "bank_transfer",
          account_holder_name: "Pilot Rider",
          bank_account_number: "123456789012",
          ifsc_code: "INVALID",
        }),
      })
    );
    expect(badIfsc.status).toBe(400);

    const badUpi = await createWithdrawal(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "POST",
        headers: await authHeaders(DRIVER),
        body: JSON.stringify({
          role_context: "driver",
          request_type: "driver_payout",
          amount_paise: 10000,
          payout_method: "upi",
          upi_id: "not-a-valid-upi",
        }),
      })
    );
    expect(badUpi.status).toBe(400);
  });

  it("holds funds atomically on driver payout, blocks duplicate active/overdraft (409), masks bank account, and releases on cancel", async () => {
    const overRes = await createWithdrawal(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "POST",
        headers: await authHeaders(DRIVER),
        body: JSON.stringify({
          role_context: "driver",
          request_type: "driver_payout",
          amount_paise: 50000,
          payout_method: "upi",
          upi_id: "pilot@okaxis",
        }),
      })
    );
    expect(overRes.status).toBe(409);

    const createRes = await createWithdrawal(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "POST",
        headers: await authHeaders(DRIVER),
        body: JSON.stringify({
          role_context: "driver",
          request_type: "driver_payout",
          amount_paise: 10000,
          payout_method: "bank_transfer",
          account_holder_name: "Pilot Rider",
          bank_account_number: "12345678901234",
          ifsc_code: "HDFC0001234",
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const createdJson = (await createRes.json()) as {
      withdrawal: { id: string; bank_account_masked: string; bank_account_number?: string };
    };
    expect(createdJson.withdrawal.bank_account_masked).toBe("••••1234");
    expect(createdJson.withdrawal.bank_account_number).toBeUndefined();
    expect(db.wallet_accounts.get(DRIVER.id)?.cached_balance_paise).toBe(10000);
    expect(db.wallet_accounts.get(DRIVER.id)?.held_balance_paise).toBe(10000);

    // Duplicate active request blocked (409)
    const dupRes = await createWithdrawal(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "POST",
        headers: await authHeaders(DRIVER),
        body: JSON.stringify({
          role_context: "driver",
          request_type: "driver_payout",
          amount_paise: 5000,
          payout_method: "upi",
          upi_id: "pilot@okaxis",
        }),
      })
    );
    expect(dupRes.status).toBe(409);

    // User cancel releases hold back to cached_balance_paise
    const cancelRes = await cancelWithdrawal(
      new Request(
        `https://food-direct-rosy.vercel.app/api/wallet/withdrawals/${createdJson.withdrawal.id}/cancel`,
        { method: "POST", headers: await authHeaders(DRIVER) }
      ),
      { params: Promise.resolve({ id: createdJson.withdrawal.id }) }
    );
    expect(cancelRes.status).toBe(200);
    expect(db.wallet_accounts.get(DRIVER.id)?.cached_balance_paise).toBe(20000);
    expect(db.wallet_accounts.get(DRIVER.id)?.held_balance_paise).toBe(0);
  });

  it("handles admin mark_paid (DEBIT + UTR) and reject (RELEASE hold)", async () => {
    const createRes = await createWithdrawal(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "POST",
        headers: await authHeaders(DRIVER),
        body: JSON.stringify({
          role_context: "driver",
          request_type: "driver_payout",
          amount_paise: 8000,
          payout_method: "upi",
          upi_id: "pilot@okaxis",
        }),
      })
    );
    const { withdrawal } = (await createRes.json()) as { withdrawal: { id: string } };

    // mark_paid without UTR rejected
    const noUtr = await adminWithdrawalAction(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/withdrawals/${withdrawal.id}/action`,
        {
          method: "POST",
          headers: await authHeaders(ADMIN),
          body: JSON.stringify({ action: "mark_paid" }),
        }
      ),
      { params: Promise.resolve({ id: withdrawal.id }) }
    );
    expect(noUtr.status).toBe(400);

    // mark_paid with UTR captures HOLD -> DEBIT
    const paidRes = await adminWithdrawalAction(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/withdrawals/${withdrawal.id}/action`,
        {
          method: "POST",
          headers: await authHeaders(ADMIN),
          body: JSON.stringify({ action: "mark_paid", utr_or_ref: "UTR99887766" }),
        }
      ),
      { params: Promise.resolve({ id: withdrawal.id }) }
    );
    expect(paidRes.status).toBe(200);
    expect(db.wallet_accounts.get(DRIVER.id)?.held_balance_paise).toBe(0);
    expect(db.wallet_accounts.get(DRIVER.id)?.cached_balance_paise).toBe(12000);

    // Second request -> admin reject releases HOLD
    const req2 = await createWithdrawal(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "POST",
        headers: await authHeaders(DRIVER),
        body: JSON.stringify({
          role_context: "driver",
          request_type: "driver_payout",
          amount_paise: 5000,
          payout_method: "upi",
          upi_id: "pilot@okaxis",
        }),
      })
    );
    const w2 = ((await req2.json()) as { withdrawal: { id: string } }).withdrawal;
    const rejRes = await adminWithdrawalAction(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/withdrawals/${w2.id}/action`,
        {
          method: "POST",
          headers: await authHeaders(ADMIN),
          body: JSON.stringify({ action: "reject", admin_note: "UPI ID bounced" }),
        }
      ),
      { params: Promise.resolve({ id: w2.id }) }
    );
    expect(rejRes.status).toBe(200);
    expect(db.wallet_accounts.get(DRIVER.id)?.held_balance_paise).toBe(0);
    expect(db.wallet_accounts.get(DRIVER.id)?.cached_balance_paise).toBe(12000);
  });

  it("calls PayU cancel_refund_transaction with exact SHA-512 command hash for customer source refund", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 1,
          msg: "Refund Request Queued",
          request_id: "130998877",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    global.fetch = fetchSpy;

    const createRes = await createWithdrawal(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "POST",
        headers: await authHeaders(CUSTOMER),
        body: JSON.stringify({
          role_context: "customer",
          request_type: "order_source_refund",
          amount_paise: 15000,
          source_order_id: CANCELLED_ORDER_ID,
          payout_method: "original_source",
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const { withdrawal } = (await createRes.json()) as { withdrawal: { id: string } };
    expect(db.wallet_accounts.get(CUSTOMER.id)?.cached_balance_paise).toBe(0);
    expect(db.wallet_accounts.get(CUSTOMER.id)?.held_balance_paise).toBe(15000);

    const approveRes = await adminWithdrawalAction(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/withdrawals/${withdrawal.id}/action`,
        {
          method: "POST",
          headers: await authHeaders(ADMIN),
          body: JSON.stringify({ action: "approve_payu_refund" }),
        }
      ),
      { params: Promise.resolve({ id: withdrawal.id }) }
    );
    expect(approveRes.status).toBe(200);
    const approveJson = (await approveRes.json()) as {
      withdrawal: { id: string; status: string; payu_request_id: string | null };
      message?: string;
    };
    expect(approveJson.withdrawal.status).toBe("PROCESSING_PAYU");
    expect(approveJson.withdrawal.payu_request_id).toBe("130998877");
    expect(approveJson.message).toMatch(/5–7 business days/i);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const sentParams = new URLSearchParams(String(fetchSpy.mock.calls[0]?.[1]?.body));
    expect(sentParams.get("command")).toBe("cancel_refund_transaction");
    expect(sentParams.get("var1")).toBe("403993715599887766");
    expect(sentParams.get("var3")).toBe("150.00");
    expect(sentParams.get("hash")).toBe(
      generatePayuCommandHash(
        TEST_KEY,
        "cancel_refund_transaction",
        "403993715599887766",
        TEST_SALT
      )
    );
    expect(sentParams.get("hash")).toBe(
      crypto
        .createHash("sha512")
        .update(`${TEST_KEY}|cancel_refund_transaction|403993715599887766|${TEST_SALT}`, "utf8")
        .digest("hex")
    );
    // Wallet hold stays locked while PayU is still processing!
    expect(db.wallet_accounts.get(CUSTOMER.id)?.held_balance_paise).toBe(15000);

    // Refresh PayU Status -> success confirms PAID, stores bank_arn, captures hold
    const statusSpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 1,
          msg: "1 out of 1 Transactions Fetched Successfully",
          transaction_details: {
            "130998877": {
              "403993715599887766": {
                status: "success",
                bank_arn: "ARN123456789",
                bank_ref_num: "BRN999",
              },
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    global.fetch = statusSpy;

    const refreshRes = await adminWithdrawalAction(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/withdrawals/${withdrawal.id}/action`,
        {
          method: "POST",
          headers: await authHeaders(ADMIN),
          body: JSON.stringify({ action: "refresh_payu_status" }),
        }
      ),
      { params: Promise.resolve({ id: withdrawal.id }) }
    );
    expect(refreshRes.status).toBe(200);
    const refreshJson = (await refreshRes.json()) as {
      withdrawal: { status: string; utr_or_ref: string | null };
    };
    expect(refreshJson.withdrawal.status).toBe("PAID");
    expect(refreshJson.withdrawal.utr_or_ref).toBe("ARN123456789");
    expect(db.wallet_accounts.get(CUSTOMER.id)?.held_balance_paise).toBe(0);
    const statusParams = new URLSearchParams(String(statusSpy.mock.calls[0]?.[1]?.body));
    expect(statusParams.get("command")).toBe("check_action_status");
    expect(statusParams.get("var1")).toBe("130998877");
    expect(statusParams.get("hash")).toBe(
      generatePayuCommandHash(TEST_KEY, "check_action_status", "130998877", TEST_SALT)
    );

    // Direct helper check for error handling
    global.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: 0, msg: "Refund declined" }), {
        status: 200,
      })
    );
    const failRefund = await initiatePayuRefund({
      mihpayid: "403993715599887766",
      refundToken: "tok_001",
      amountPaise: 5000,
    });
    expect(failRefund.ok).toBe(false);
  });

  it("marks PROCESSING_PAYU as FAILED on PayU failure and reconciles refund webhooks via check_action_status", async () => {
    // Seed a refund request currently PROCESSING_PAYU
    const wdFailId = "99999999-9999-4999-8999-999999990001";
    db.wallet_accounts.get(CUSTOMER.id)!.cached_balance_paise = 0;
    db.wallet_accounts.get(CUSTOMER.id)!.held_balance_paise = 15000;
    db.withdrawal_requests.set(wdFailId, {
      id: wdFailId,
      user_id: CUSTOMER.id,
      role_context: "customer",
      request_type: "order_source_refund",
      amount_paise: 15000,
      source_order_id: CANCELLED_ORDER_ID,
      payout_method: "original_source",
      status: "PROCESSING_PAYU",
      payu_request_id: "130998899",
      utr_or_ref: "130998899",
      idempotency_key: `wd_${wdFailId}`,
    });

    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 1,
          transaction_details: {
            "130998899": { status: "failure", msg: "Bank declined reversal" },
          },
        }),
        { status: 200 }
      )
    );
    const failRes = await adminWithdrawalAction(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/withdrawals/${wdFailId}/action`,
        {
          method: "POST",
          headers: await authHeaders(ADMIN),
          body: JSON.stringify({ action: "refresh_payu_status" }),
        }
      ),
      { params: Promise.resolve({ id: wdFailId }) }
    );
    expect(failRes.status).toBe(200);
    expect(db.withdrawal_requests.get(wdFailId)?.status).toBe("FAILED");
    // Hold remains safely locked until admin retries or rejects
    expect(db.wallet_accounts.get(CUSTOMER.id)?.held_balance_paise).toBe(15000);

    // Now simulate refund webhook verifying success server-to-server via check_action_status
    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 1,
          transaction_details: {
            "130998899": { status: "success", UTR_no: "UTR777888999" },
          },
        }),
        { status: 200 }
      )
    );
    const whRes = await payuWebhook(
      new Request("https://food-direct-rosy.vercel.app/api/webhooks/payu", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          action: "refund",
          request_id: "130998899",
          status: "success",
        }).toString(),
      })
    );
    expect(whRes.status).toBe(200);
    expect(db.withdrawal_requests.get(wdFailId)?.status).toBe("PAID");
    expect(db.withdrawal_requests.get(wdFailId)?.utr_or_ref).toBe("UTR777888999");
    expect(db.wallet_accounts.get(CUSTOMER.id)?.held_balance_paise).toBe(0);
  });

  it("never double-debits when hold_already_captured is true and resolves stepper/ledger states accurately", async () => {
    const wdCapturedId = "99999999-9999-4999-8999-999999990002";
    db.wallet_accounts.get(CUSTOMER.id)!.cached_balance_paise = 0;
    db.wallet_accounts.get(CUSTOMER.id)!.held_balance_paise = 0;
    const ledgerCountBefore = db.wallet_ledger.size;
    db.withdrawal_requests.set(wdCapturedId, {
      id: wdCapturedId,
      user_id: CUSTOMER.id,
      role_context: "customer",
      request_type: "order_source_refund",
      amount_paise: 6195,
      source_order_id: CANCELLED_ORDER_ID,
      payout_method: "original_source",
      status: "PROCESSING_PAYU",
      payu_request_id: "24285949262",
      utr_or_ref: "24285949262",
      hold_already_captured: true,
      idempotency_key: `wd_${wdCapturedId}`,
    });

    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 1,
          transaction_details: {
            "24285949262": { status: "success", bank_arn: "ARN24285949262" },
          },
        }),
        { status: 200 }
      )
    );

    const res = await adminWithdrawalAction(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/withdrawals/${wdCapturedId}/action`,
        {
          method: "POST",
          headers: await authHeaders(ADMIN),
          body: JSON.stringify({ action: "refresh_payu_status" }),
        }
      ),
      { params: Promise.resolve({ id: wdCapturedId }) }
    );
    expect(res.status).toBe(200);
    expect(db.withdrawal_requests.get(wdCapturedId)?.status).toBe("PAID");
    expect(db.withdrawal_requests.get(wdCapturedId)?.utr_or_ref).toBe("ARN24285949262");
    expect(db.wallet_accounts.get(CUSTOMER.id)?.cached_balance_paise).toBe(0);
    expect(db.wallet_accounts.get(CUSTOMER.id)?.held_balance_paise).toBe(0);
    expect(db.wallet_ledger.size).toBe(ledgerCountBefore);

    // Stepper state coverage
    expect(resolveRefundStepperState({ status: "PENDING" }).activeStep).toBe(3);
    expect(resolveRefundStepperState({ status: "PROCESSING_PAYU", payuRequestId: "24285949262" }).steps[2]?.state).toBe("active");
    expect(resolveRefundStepperState({ status: "PAID", utrOrRef: "ARN1" }).activeStep).toBe(4);
    expect(resolveRefundStepperState({ status: "PAID", utrOrRef: "ARN1" }).steps[3]?.state).toBe("done");
    expect(resolveRefundStepperState({ status: "FAILED" }).branch).toBe("failed");
    expect(resolveRefundStepperState({ status: "CANCELLED" }).branch).toBe("cancelled");
    expect(resolveRefundStepperState({ status: "REJECTED" }).branch).toBe("cancelled");

    // Ledger presentation coverage
    const procPres = formatLedgerEntryPresentation({
      entryType: "DEBIT",
      note: "PayU source refund completed (24285949262)",
      idempotencyKey: `wd_debit_${wdCapturedId}`,
      withdrawalStatus: "PROCESSING_PAYU",
      payuRequestId: "24285949262",
    });
    expect(procPres.label).toBe("Sent to PayU");
    expect(procPres.displayNote).toBe("PayU source refund initiated (Ref: 24285949262)");

    const paidPres = formatLedgerEntryPresentation({
      entryType: "DEBIT",
      note: "PayU source refund confirmed (ARN24285949262)",
      idempotencyKey: `wd_debit_${wdCapturedId}`,
      withdrawalStatus: "PAID",
      payuRequestId: "24285949262",
    });
    expect(paidPres.label).toBe("Refunded");
  });

  it("blocks unpaid/pre-pay cancelled orders from source refund eligibility and updates stepper wording when PayU ID is missing", async () => {
    const unpaidPrePayOrderId = "f1111111-1111-4111-8111-111111110002";
    const walletOnlyOrderId = "f1111111-1111-4111-8111-111111110003";

    db.orders.set(unpaidPrePayOrderId, {
      id: unpaidPrePayOrderId,
      order_code: "FD-PREPAY",
      customer_id: CUSTOMER.id,
      status: "CANCELLED_FREE",
      cancel_stage: "CUSTOMER_STAGE_1_PRE_PAY",
      upi_paid_paise: 6195,
      pg_payment_id: null,
    });
    db.orders.set(walletOnlyOrderId, {
      id: walletOnlyOrderId,
      order_code: "FD-WALLET",
      customer_id: CUSTOMER.id,
      status: "CANCELLED_FREE",
      cancel_stage: "CUSTOMER_STAGE_1_FREE",
      upi_paid_paise: 0,
      pg_payment_id: null,
    });

    const prePayRes = await createWithdrawal(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "POST",
        headers: await authHeaders(CUSTOMER),
        body: JSON.stringify({
          role_context: "customer",
          request_type: "order_source_refund",
          amount_paise: 6195,
          source_order_id: unpaidPrePayOrderId,
          payout_method: "original_source",
        }),
      })
    );
    expect(prePayRes.status).toBe(400);
    const prePayJson = (await prePayRes.json()) as { code?: string };
    expect(prePayJson.code).toBe("ORDER_NOT_PAID_ONLINE");

    const walletOnlyRes = await createWithdrawal(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "POST",
        headers: await authHeaders(CUSTOMER),
        body: JSON.stringify({
          role_context: "customer",
          request_type: "order_source_refund",
          amount_paise: 6195,
          source_order_id: walletOnlyOrderId,
          payout_method: "original_source",
        }),
      })
    );
    expect(walletOnlyRes.status).toBe(400);
    const walletOnlyJson = (await walletOnlyRes.json()) as { code?: string };
    expect(walletOnlyJson.code).toBe("ORDER_NOT_PAID_ONLINE");

    const getRes = await listWithdrawals(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "GET",
        headers: await authHeaders(CUSTOMER),
      })
    );
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as {
      eligible_refund_orders: Array<{ order_id: string; order_code: string }>;
    };
    const eligibleIds = getJson.eligible_refund_orders.map((o) => o.order_id);
    expect(eligibleIds).toContain(CANCELLED_ORDER_ID);
    expect(eligibleIds).not.toContain(unpaidPrePayOrderId);
    expect(eligibleIds).not.toContain(walletOnlyOrderId);

    const noPayuStepper = resolveRefundStepperState({
      status: "PENDING",
      creditIssuedAt: null,
      hasPayuPaymentId: false,
    });
    expect(noPayuStepper.steps[0]?.subtitle).toMatch(
      /no cancellation credit ledger entry/i
    );
    expect(noPayuStepper.steps[2]?.subtitle).not.toMatch(
      /initiating refund with PayU/i
    );
    expect(noPayuStepper.steps[2]?.subtitle).toMatch(/manual admin review/i);
  });

  it("allows 2 concurrent source refunds across different orders, blocks duplicate per order (409) & over-cap (400), isolates holds on settle/reject/partial UTR, and labels wallet-only orders ineligible", async () => {
    const orderA = "f1111111-1111-4111-8111-111111110011";
    const orderB = "f1111111-1111-4111-8111-111111110012";
    const walletOnlyOrder = "f1111111-1111-4111-8111-111111110013";

    db.wallet_accounts.get(CUSTOMER.id)!.cached_balance_paise = 11550;
    db.wallet_accounts.get(CUSTOMER.id)!.held_balance_paise = 0;

    db.orders.set(orderA, {
      id: orderA,
      order_code: "FD-ORDA01",
      customer_id: CUSTOMER.id,
      status: "CANCELLED_FREE",
      cancel_stage: "CUSTOMER_STAGE_1_FREE",
      total_paise: 5775,
      wallet_used_paise: 0,
      upi_paid_paise: 5775,
      pg_payment_id: "403993715500000001",
    });
    db.orders.set(orderB, {
      id: orderB,
      order_code: "FD-ORDB02",
      customer_id: CUSTOMER.id,
      status: "CANCELLED_FREE",
      cancel_stage: "CUSTOMER_STAGE_1_FREE",
      total_paise: 5775,
      wallet_used_paise: 0,
      upi_paid_paise: 5775,
      pg_payment_id: "403993715500000002",
    });
    db.orders.set(walletOnlyOrder, {
      id: walletOnlyOrder,
      order_code: "FD-WLTONLY",
      customer_id: CUSTOMER.id,
      status: "CANCELLED_FREE",
      cancel_stage: "CUSTOMER_STAGE_1_FREE",
      total_paise: 6195,
      wallet_used_paise: 6195,
      upi_paid_paise: 0,
      pg_payment_id: null,
    });

    // (a) Create 2 concurrent source refunds on Order A and Order B (5775 + 5775 = 11550 held)
    const resA = await createWithdrawal(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "POST",
        headers: await authHeaders(CUSTOMER),
        body: JSON.stringify({
          role_context: "customer",
          request_type: "order_source_refund",
          amount_paise: 5775,
          source_order_id: orderA,
          payout_method: "original_source",
        }),
      })
    );
    expect(resA.status).toBe(201);
    const wdA = ((await resA.json()) as { withdrawal: { id: string } }).withdrawal;

    const resB = await createWithdrawal(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "POST",
        headers: await authHeaders(CUSTOMER),
        body: JSON.stringify({
          role_context: "customer",
          request_type: "order_source_refund",
          amount_paise: 5775,
          source_order_id: orderB,
          payout_method: "original_source",
        }),
      })
    );
    expect(resB.status).toBe(201);
    const wdB = ((await resB.json()) as { withdrawal: { id: string } }).withdrawal;

    expect(db.wallet_accounts.get(CUSTOMER.id)?.cached_balance_paise).toBe(0);
    expect(db.wallet_accounts.get(CUSTOMER.id)?.held_balance_paise).toBe(11550);

    // (b) Duplicate active refund on the SAME order (Order A) is blocked with 409
    const dupA = await createWithdrawal(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "POST",
        headers: await authHeaders(CUSTOMER),
        body: JSON.stringify({
          role_context: "customer",
          request_type: "order_source_refund",
          amount_paise: 100,
          source_order_id: orderA,
          payout_method: "original_source",
        }),
      })
    );
    expect(dupA.status).toBe(409);
    const dupAJson = (await dupA.json()) as { code?: string };
    expect(dupAJson.code).toBe("ACTIVE_ORDER_REFUND_EXISTS");

    // (d) Wallet-only order is rejected (400 ORDER_NOT_PAID_ONLINE) and labelled ineligible in GET
    const walletRes = await createWithdrawal(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "POST",
        headers: await authHeaders(CUSTOMER),
        body: JSON.stringify({
          role_context: "customer",
          request_type: "order_source_refund",
          amount_paise: 100,
          source_order_id: walletOnlyOrder,
          payout_method: "original_source",
        }),
      })
    );
    expect(walletRes.status).toBe(400);
    const getRes = await listWithdrawals(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "GET",
        headers: await authHeaders(CUSTOMER),
      })
    );
    const getJson = (await getRes.json()) as {
      cancelled_orders_refund_options: Array<{
        order_id: string;
        eligible: boolean;
        ineligible_reason: string | null;
        active_withdrawal_id: string | null;
      }>;
    };
    const walletOpt = getJson.cancelled_orders_refund_options.find(
      (o) => o.order_id === walletOnlyOrder
    );
    expect(walletOpt?.eligible).toBe(false);
    expect(walletOpt?.ineligible_reason).toMatch(/Paid with Refund Credits/i);
    const optA = getJson.cancelled_orders_refund_options.find(
      (o) => o.order_id === orderA
    );
    expect(optA?.active_withdrawal_id).toBe(wdA.id);

    // (c1) Reject Order A -> ONLY Order A's 5775 hold released; Order B's 5775 hold stays intact!
    const rejA = await adminWithdrawalAction(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/withdrawals/${wdA.id}/action`,
        {
          method: "POST",
          headers: await authHeaders(ADMIN),
          body: JSON.stringify({
            action: "reject",
            admin_note: "Customer requested to keep Order A credits",
          }),
        }
      ),
      { params: Promise.resolve({ id: wdA.id }) }
    );
    expect(rejA.status).toBe(200);
    expect(db.wallet_accounts.get(CUSTOMER.id)?.cached_balance_paise).toBe(5775);
    expect(db.wallet_accounts.get(CUSTOMER.id)?.held_balance_paise).toBe(5775);

    // (c2) Settle Order B partially via manual UTR (3000 paid, 2775 remainder released)
    const partialB = await adminWithdrawalAction(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/withdrawals/${wdB.id}/action`,
        {
          method: "POST",
          headers: await authHeaders(ADMIN),
          body: JSON.stringify({
            action: "mark_paid",
            utr_or_ref: "UTRPARTIAL01",
            amount_paise: 3000,
          }),
        }
      ),
      { params: Promise.resolve({ id: wdB.id }) }
    );
    expect(partialB.status).toBe(200);
    expect(db.withdrawal_requests.get(wdB.id)?.amount_paise).toBe(3000);
    expect(db.wallet_accounts.get(CUSTOMER.id)?.held_balance_paise).toBe(0);
    expect(db.wallet_accounts.get(CUSTOMER.id)?.cached_balance_paise).toBe(8550);

    // Now requesting > remaining refundable (5775 - 3000 = 2775) on Order B returns 400 AMOUNT_EXCEEDS_ORDER_PAID
    const overCapB = await createWithdrawal(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "POST",
        headers: await authHeaders(CUSTOMER),
        body: JSON.stringify({
          role_context: "customer",
          request_type: "order_source_refund",
          amount_paise: 3000,
          source_order_id: orderB,
          payout_method: "original_source",
        }),
      })
    );
    expect(overCapB.status).toBe(400);
    const overCapJson = (await overCapB.json()) as { code?: string };
    expect(overCapJson.code).toBe("AMOUNT_EXCEEDS_ORDER_PAID");

    // Requesting the exact remaining 2775 paise succeeds (201) because amount_paise was updated to 3000
    const remCapB = await createWithdrawal(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "POST",
        headers: await authHeaders(CUSTOMER),
        body: JSON.stringify({
          role_context: "customer",
          request_type: "order_source_refund",
          amount_paise: 2775,
          source_order_id: orderB,
          payout_method: "original_source",
        }),
      })
    );
    expect(remCapB.status).toBe(201);
  });

  it("distinguishes manual mark_paid stepper copy and badge labels from PayU-confirmed refunds", () => {
    expect(
      isManualPaidSourceRefund({
        status: "PAID",
        requestType: "order_source_refund",
        payuRequestId: null,
      })
    ).toBe(true);
    expect(
      formatWithdrawalStatusLabel("PAID", "order_source_refund", {
        payuRequestId: null,
      })
    ).toBe("Marked Paid (Manual)");

    expect(
      isManualPaidSourceRefund({
        status: "PAID",
        requestType: "order_source_refund",
        payuRequestId: "24285949262",
      })
    ).toBe(false);
    expect(
      formatWithdrawalStatusLabel("PAID", "order_source_refund", {
        payuRequestId: "24285949262",
      })
    ).toBe("Refunded");

    const manualPaid = resolveRefundStepperState({
      status: "PAID",
      payuRequestId: null,
      utrOrRef: "855038512011",
    });
    expect(manualPaid.steps[2]?.title).toBe("Recorded manually by Admin");
    expect(manualPaid.steps[2]?.subtitle).not.toMatch(/confirmed by PayU/i);
    expect(manualPaid.steps[3]?.subtitle).toBe(
      "Marked settled (Manual Ref: 855038512011) — verify bank/PayU dashboard if needed."
    );
    expect(manualPaid.steps[3]?.badgeRefLabel).toBe("Manual Ref / UTR");

    const payuConfirmed = resolveRefundStepperState({
      status: "PAID",
      payuRequestId: "24285949262",
      utrOrRef: "ARN24285949262",
    });
    expect(payuConfirmed.steps[2]?.subtitle).toBe(
      "Processed and confirmed by PayU."
    );
    expect(payuConfirmed.steps[3]?.subtitle).toBe(
      "Confirmed refunded to your original payment source."
    );
    expect(payuConfirmed.steps[3]?.badgeRefLabel).toBe("Bank ARN / RRN / UTR");
  });

  it("masks bank account numbers in admin list API and reveals full details only via admin payout-details endpoint", async () => {
    const createRes = await createWithdrawal(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "POST",
        headers: await authHeaders(DRIVER),
        body: JSON.stringify({
          role_context: "driver",
          request_type: "driver_payout",
          amount_paise: 10000,
          payout_method: "bank_transfer",
          account_holder_name: "Pilot Rider",
          bank_account_number: "98765432101234",
          ifsc_code: "HDFC0001234",
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { withdrawal: { id: string } };
    const wdId = created.withdrawal.id;

    // Admin list MUST NOT include raw bank_account_number anywhere
    const listRes = await adminListWithdrawals(
      new Request("https://food-direct-rosy.vercel.app/api/admin/withdrawals", {
        headers: await authHeaders(ADMIN),
      })
    );
    expect(listRes.status).toBe(200);
    const rawListText = await listRes.text();
    expect(rawListText).not.toContain("98765432101234");
    const listJson = JSON.parse(rawListText) as {
      withdrawals: Array<{
        id: string;
        bank_account_masked: string | null;
        has_bank_details?: boolean;
      }>;
    };
    const item = listJson.withdrawals.find((w) => w.id === wdId);
    expect(item?.bank_account_masked).toBe("••••1234");
    expect(item?.has_bank_details).toBe(true);

    // Non-admins blocked from reveal endpoint
    const driverRevealRes = await adminRevealPayoutDetails(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/withdrawals/${wdId}/payout-details`,
        { headers: await authHeaders(DRIVER) }
      ),
      { params: Promise.resolve({ id: wdId }) }
    );
    expect(driverRevealRes.status).toBe(403);

    const customerRevealRes = await adminRevealPayoutDetails(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/withdrawals/${wdId}/payout-details`,
        { headers: await authHeaders(CUSTOMER) }
      ),
      { params: Promise.resolve({ id: wdId }) }
    );
    expect(customerRevealRes.status).toBe(403);

    // Authorized admin receives full bank details with no-store
    const adminRevealRes = await adminRevealPayoutDetails(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/withdrawals/${wdId}/payout-details`,
        { headers: await authHeaders(ADMIN) }
      ),
      { params: Promise.resolve({ id: wdId }) }
    );
    expect(adminRevealRes.status).toBe(200);
    expect(adminRevealRes.headers.get("cache-control")).toContain("no-store");
    const revealJson = (await adminRevealRes.json()) as {
      payout_details: {
        bank_account_number: string;
        bank_account_masked: string;
        ifsc_code: string;
        account_holder_name: string;
      };
    };
    expect(revealJson.payout_details.bank_account_number).toBe("98765432101234");
    expect(revealJson.payout_details.bank_account_masked).toBe("••••1234");
    expect(revealJson.payout_details.ifsc_code).toBe("HDFC0001234");
    expect(revealJson.payout_details.account_holder_name).toBe("Pilot Rider");
  });

  it("rejects invalid bank account numbers and IFSC codes on POST /api/wallet/withdrawals", async () => {
    const badAcctRes = await createWithdrawal(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "POST",
        headers: await authHeaders(DRIVER),
        body: JSON.stringify({
          role_context: "driver",
          request_type: "driver_payout",
          amount_paise: 10000,
          payout_method: "bank_transfer",
          account_holder_name: "Pilot Rider",
          bank_account_number: "1234AB",
          ifsc_code: "HDFC0001234",
        }),
      })
    );
    expect(badAcctRes.status).toBe(400);

    const badIfscRes = await createWithdrawal(
      new Request("https://food-direct-rosy.vercel.app/api/wallet/withdrawals", {
        method: "POST",
        headers: await authHeaders(DRIVER),
        body: JSON.stringify({
          role_context: "driver",
          request_type: "driver_payout",
          amount_paise: 10000,
          payout_method: "bank_transfer",
          account_holder_name: "Pilot Rider",
          bank_account_number: "12345678901234",
          ifsc_code: "INVALID",
        }),
      })
    );
    expect(badIfscRes.status).toBe(400);
  });
});
