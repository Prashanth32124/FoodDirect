import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as verifyPaymentPost } from "@/app/api/orders/[id]/verify-payment/route";
import { POST as payuCallbackPost } from "@/app/api/payments/payu/callback/route";
import { POST as payuWebhookPost } from "@/app/api/webhooks/payu/route";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";
import {
  buildPayuCheckoutParams,
  buildPayuTxnId,
  generatePayuRequestHash,
  generatePayuResponseHash,
  getPayuEndpoints,
  getPayuMode,
  verifyPayuResponseHash,
  verifyPayuTransaction,
} from "@/lib/payments/payu";
import {
  createEscrowCheckoutSession,
  getPaymentProvider,
  initiateGatewayRefund,
  PaymentGatewayConfigError,
} from "@/lib/payments/provider";

const TEST_KEY = "TESTMERCHKEY";
const TEST_SALT = "TESTMERCHSALT123456";
const ORDER_ID = "e1111111-1111-4111-8111-111111110001";
const CUSTOMER_ID = "c1111111-1111-4111-8111-111111110001";
const TXN_ID = "FDTEST01e11111111111";

interface Row extends Record<string, unknown> {
  id: string;
}

const db = {
  orders: new Map<string, Row>(),
  wallet_topup_orders: new Map<string, Row>(),
  wallet_accounts: new Map<string, Row>(),
  wallet_ledger: new Map<string, Row>(),
  seq: 0,
};

function nextUuid(): string {
  db.seq += 1;
  return `88888888-8888-4888-8888-${String(db.seq).padStart(12, "0")}`;
}

function resetDb() {
  db.orders.clear();
  db.wallet_topup_orders.clear();
  db.wallet_accounts.clear();
  db.wallet_ledger.clear();
  db.seq = 0;

  db.orders.set(ORDER_ID, {
    id: ORDER_ID,
    order_code: "FD-TEST01",
    customer_id: CUSTOMER_ID,
    status: "CREATED",
    wallet_used_paise: 5000,
    upi_paid_paise: 19550,
    total_paise: 24550,
    cancel_stage: null,
    pg_payment_session_id: TXN_ID,
    pg_payment_id: null,
  });

  db.wallet_accounts.set(CUSTOMER_ID, {
    id: `w-${CUSTOMER_ID}`,
    user_id: CUSTOMER_ID,
    cached_balance_paise: 10000,
    held_balance_paise: 5000,
  });
}

vi.mock("@/lib/notifications", () => ({
  dispatchMerchantNewOrderAlert: vi.fn().mockResolvedValue(undefined),
}));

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

      const w = db.wallet_accounts.get(userId) ?? {
        id: `w-${userId}`,
        user_id: userId,
        cached_balance_paise: 0,
        held_balance_paise: 0,
      };

      if (fn === "capture_wallet_hold_atomic") {
        w.held_balance_paise = Math.max(
          0,
          Number(w.held_balance_paise ?? 0) - amount
        );
        w.cached_balance_paise = Math.max(
          0,
          Number(w.cached_balance_paise ?? 0) - amount
        );
      } else if (fn === "release_wallet_hold_atomic") {
        w.held_balance_paise = Math.max(
          0,
          Number(w.held_balance_paise ?? 0) - amount
        );
      } else if (fn === "credit_wallet_atomic") {
        w.cached_balance_paise = Number(w.cached_balance_paise ?? 0) + amount;
      }

      db.wallet_accounts.set(userId, w);
      const led: Row = {
        id: nextUuid(),
        wallet_id: w.id,
        order_id: args.p_order_id ?? null,
        entry_type: args.p_entry_type ?? fn,
        amount_paise: amount,
        balance_after_paise: w.cached_balance_paise,
        idempotency_key: key,
      };
      db.wallet_ledger.set(led.id, led);
      return { data: led, error: null };
    },
    from(table: "orders" | "wallet_topup_orders") {
      const targetMap = db[table];
      const filters: Array<(row: Row) => boolean> = [];
      let updatePatch: Record<string, unknown> | null = null;

      const applyFilters = () =>
        [...targetMap.values()].filter((row) => filters.every((f) => f(row)));

      const query = {
        select() {
          return query;
        },
        eq(col: string, val: unknown) {
          filters.push((row) => row[col] === val);
          return query;
        },
        update(patch: Record<string, unknown>) {
          updatePatch = patch;
          return query;
        },
        async maybeSingle() {
          const matches = applyFilters();
          if (matches.length === 0) return { data: null, error: null };
          const row = matches[0];
          if (updatePatch) {
            Object.assign(row, updatePatch);
          }
          return { data: { ...row }, error: null };
        },
      };
      return query;
    },
  }),
}));

describe("PayU India Hosted Checkout", () => {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(() => {
    resetDb();
    process.env.PAYMENT_MODE = "live";
    process.env.PAYMENT_GATEWAY = "payu";
    process.env.PAYMENT_PROVIDER = "razorpay";
    process.env.PAYU_MODE = "test";
    process.env.PAYU_MERCHANT_KEY = TEST_KEY;
    process.env.PAYU_MERCHANT_SALT = TEST_SALT;
    process.env.NEXT_PUBLIC_APP_URL = "https://food-direct-rosy.vercel.app";
  });

  afterEach(() => {
    global.fetch = originalFetch;
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
  });

  it("generates exact forward SHA-512 request hash with 11 pipes when udfs are empty", () => {
    const hash = generatePayuRequestHash(
      {
        key: TEST_KEY,
        txnid: "TXN001",
        amount: "195.50",
        productinfo: "Food Direct Order FD-TEST01",
        firstname: "Prashanth",
        email: "user@example.com",
      },
      TEST_SALT
    );

    const expectedStr = `${TEST_KEY}|TXN001|195.50|Food Direct Order FD-TEST01|Prashanth|user@example.com|||||||||||${TEST_SALT}`;
    const expectedHash = crypto
      .createHash("sha512")
      .update(expectedStr, "utf8")
      .digest("hex");

    expect(hash).toBe(expectedHash);
  });

  it("builds checkout params with exact 2-decimal rupees and never leaks salt", () => {
    const params = buildPayuCheckoutParams({
      txnid: buildPayuTxnId("FD-TEST01", ORDER_ID),
      amountPaise: 19550,
      productinfo: "Food Direct Order FD-TEST01",
      firstname: "Prashanth",
      email: "user@example.com",
      phone: "+919876543210",
      baseUrl: "https://food-direct-rosy.vercel.app",
      orderId: ORDER_ID,
      purpose: "order_checkout",
    });

    expect(params.amount).toBe("195.50");
    expect(params.phone).toBe("9876543210");
    expect(params.actionUrl).toBe("https://test.payu.in/_payment");
    expect(params.surl).toBe(
      "https://food-direct-rosy.vercel.app/api/payments/payu/callback?outcome=success"
    );
    expect(params.furl).toBe(
      "https://food-direct-rosy.vercel.app/api/payments/payu/callback?outcome=failure"
    );
    expect(params.udf1).toBe(ORDER_ID);
    expect(params.udf2).toBe("order_checkout");
    expect(JSON.stringify(params)).not.toContain(TEST_SALT);
    expect("salt" in params).toBe(false);
  });

  it("validates reverse SHA-512 hash (standard, additionalCharges, tampered, malformed)", () => {
    const base = {
      key: TEST_KEY,
      txnid: TXN_ID,
      amount: "195.50",
      productinfo: "Food Direct Order FD-TEST01",
      firstname: "Prashanth",
      email: "user@example.com",
      status: "success",
      udf1: ORDER_ID,
      udf2: "order_checkout",
    };

    const validHash = generatePayuResponseHash(base, TEST_SALT);
    expect(verifyPayuResponseHash(base, validHash)).toBe(true);
    expect(verifyPayuResponseHash({ ...base, status: "failure" }, validHash)).toBe(false);
    expect(verifyPayuResponseHash({ ...base, amount: "1.00" }, validHash)).toBe(false);
    expect(verifyPayuResponseHash({ ...base, key: "WRONGKEY" }, validHash)).toBe(false);
    expect(verifyPayuResponseHash(base, "not-a-hex-hash")).toBe(false);
    expect(verifyPayuResponseHash(base, validHash.slice(0, 16))).toBe(false);

    const withCharges = { ...base, additionalCharges: "2.50" };
    const chargesHash = generatePayuResponseHash(withCharges, TEST_SALT);
    expect(verifyPayuResponseHash(withCharges, chargesHash)).toBe(true);
    expect(verifyPayuResponseHash(base, chargesHash)).toBe(false);
  });

  it("switches live vs test URLs via PAYU_MODE and honors PAYMENT_GATEWAY precedence", async () => {
    process.env.PAYU_MODE = "test";
    expect(getPayuMode()).toBe("test");
    expect(getPayuEndpoints()).toEqual({
      mode: "test",
      paymentUrl: "https://test.payu.in/_payment",
      verifyUrl: "https://test.payu.in/merchant/postservice?form=2",
      sdkUrl: "https://jssdk-uat.payu.in/bolt/bolt.min.js",
    });

    process.env.PAYU_MODE = "live";
    expect(getPayuMode()).toBe("live");
    expect(getPayuEndpoints()).toEqual({
      mode: "live",
      paymentUrl: "https://secure.payu.in/_payment",
      verifyUrl: "https://info.payu.in/merchant/postservice?form=2",
      sdkUrl: "https://jssdk.payu.in/bolt/bolt.min.js",
    });

    process.env.PAYMENT_GATEWAY = "payu";
    process.env.PAYMENT_PROVIDER = "razorpay";
    expect(getPaymentProvider()).toBe("payu");

    const session = await createEscrowCheckoutSession({
      orderId: ORDER_ID,
      orderCode: "FD-TEST01",
      amountPaise: 19550,
      customerId: CUSTOMER_ID,
      customerPhone: "+919876543210",
      returnUrl: "https://food-direct-rosy.vercel.app/app?payment_order_id=1",
    });
    expect(session.provider).toBe("payu");
    expect(session.payment_url).toContain("/pay/payu/");

    const refund = await initiateGatewayRefund({
      orderId: ORDER_ID,
      pgPaymentSessionId: TXN_ID,
      amountPaise: 19550,
      idempotencyKey: "refund_payu_test",
      reason: "Test refund",
    });
    expect(refund.ok).toBe(false);
    if (!refund.ok) {
      expect(refund.manual_required).toBe(true);
    }

    delete process.env.PAYMENT_GATEWAY;
    delete process.env.PAYMENT_PROVIDER;
    expect(getPaymentProvider()).toBe("payu");

    // Legacy PAYMENT_PROVIDER=razorpay must NOT activate Razorpay
    process.env.PAYMENT_PROVIDER = "razorpay";
    expect(getPaymentProvider()).toBe("payu");

    // Only explicit PAYMENT_GATEWAY=razorpay selects Razorpay
    process.env.PAYMENT_GATEWAY = "razorpay";
    expect(getPaymentProvider()).toBe("razorpay");

    // PAYU_MODE defaults to live when unset
    delete process.env.PAYU_MODE;
    expect(getPayuMode()).toBe("live");
    expect(getPayuEndpoints()).toEqual({
      mode: "live",
      paymentUrl: "https://secure.payu.in/_payment",
      verifyUrl: "https://info.payu.in/merchant/postservice?form=2",
      sdkUrl: "https://jssdk.payu.in/bolt/bolt.min.js",
    });
  });

  it("throws PaymentGatewayConfigError (500) when PayU credentials are missing instead of falling back to Razorpay", async () => {
    delete process.env.PAYMENT_GATEWAY;
    delete process.env.PAYMENT_PROVIDER;
    delete process.env.PAYU_MERCHANT_KEY;
    delete process.env.PAYU_MERCHANT_SALT;
    process.env.RAZORPAY_KEY_ID = "rzp_test_should_not_use";
    process.env.RAZORPAY_KEY_SECRET = "rzp_secret_should_not_use";

    expect(getPaymentProvider()).toBe("payu");

    let caught: unknown;
    try {
      await createEscrowCheckoutSession({
        orderId: ORDER_ID,
        orderCode: "FD-TEST01",
        amountPaise: 19550,
        customerId: CUSTOMER_ID,
        customerPhone: "+919876543210",
        returnUrl: "https://food-direct-rosy.vercel.app/app?payment_order_id=1",
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(PaymentGatewayConfigError);
    if (caught instanceof PaymentGatewayConfigError) {
      expect(caught.status).toBe(500);
      expect(caught.code).toBe("PAYMENT_GATEWAY_NOT_CONFIGURED");
    }
  });

  it("rejects tampered webhook signature with 401", async () => {
    const body = new URLSearchParams({
      key: TEST_KEY,
      txnid: TXN_ID,
      amount: "195.50",
      productinfo: "Food Direct Order FD-TEST01",
      firstname: "Prashanth",
      email: "user@example.com",
      status: "success",
      udf1: ORDER_ID,
      udf2: "order_checkout",
      hash: "0".repeat(128),
    });

    const req = new Request("https://food-direct-rosy.vercel.app/api/webhooks/payu", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });

    const res = await payuWebhookPost(req);
    expect(res.status).toBe(401);
    expect(db.orders.get(ORDER_ID)?.status).toBe("CREATED");
  });

  it("verifies server-to-server on valid success webhook, marks PAID_ESCROW, and captures held credits", async () => {
    const verifySpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 1,
          transaction_details: {
            [TXN_ID]: {
              txnid: TXN_ID,
              mihpayid: "403993715512345678",
              status: "success",
              amt: "195.50",
              transaction_amount: "195.50",
              bank_ref_num: "UTR123456",
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    global.fetch = verifySpy;

    const hashFields = {
      key: TEST_KEY,
      txnid: TXN_ID,
      amount: "195.50",
      productinfo: "Food Direct Order FD-TEST01",
      firstname: "Prashanth",
      email: "user@example.com",
      status: "success",
      udf1: ORDER_ID,
      udf2: "order_checkout",
    };
    const hash = generatePayuResponseHash(hashFields, TEST_SALT);

    const body = new URLSearchParams({
      ...hashFields,
      mihpayid: "403993715512345678",
      hash,
    });

    const req = new Request("https://food-direct-rosy.vercel.app/api/webhooks/payu", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });

    const res = await payuWebhookPost(req);
    expect(res.status).toBe(200);
    expect(verifySpy).toHaveBeenCalledTimes(1);
    expect(verifySpy.mock.calls[0]?.[0]).toBe(
      "https://test.payu.in/merchant/postservice?form=2"
    );

    const updated = db.orders.get(ORDER_ID);
    expect(updated?.status).toBe("PAID_ESCROW");
    expect(updated?.pg_payment_id).toBe("403993715512345678");

    const wallet = db.wallet_accounts.get(CUSTOMER_ID);
    expect(wallet?.held_balance_paise).toBe(0);
    expect(wallet?.cached_balance_paise).toBe(5000);
  });

  it("releases held Refund Credits on failed furl callback and leaves already-paid orders untouched", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 1,
          transaction_details: {
            [TXN_ID]: {
              txnid: TXN_ID,
              mihpayid: "403993715599999999",
              status: "failure",
              amt: "195.50",
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const hashFields = {
      key: TEST_KEY,
      txnid: TXN_ID,
      amount: "195.50",
      productinfo: "Food Direct Order FD-TEST01",
      firstname: "Prashanth",
      email: "user@example.com",
      status: "failure",
      udf1: ORDER_ID,
      udf2: "order_checkout",
    };
    const hash = generatePayuResponseHash(hashFields, TEST_SALT);

    const form = new FormData();
    for (const [k, v] of Object.entries({ ...hashFields, hash })) {
      form.set(k, v);
    }

    const req = new Request(
      "https://food-direct-rosy.vercel.app/api/payments/payu/callback?outcome=failure",
      { method: "POST", body: form }
    );

    const res = await payuCallbackPost(req);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(
      `https://food-direct-rosy.vercel.app/app?payment_order_id=${ORDER_ID}`
    );

    const failedOrder = db.orders.get(ORDER_ID);
    expect(failedOrder?.status).toBe("CANCELLED_FREE");
    expect(failedOrder?.cancel_stage).toBe("PAYMENT_FAILED");
    expect(db.wallet_accounts.get(CUSTOMER_ID)?.held_balance_paise).toBe(0);
    expect(db.wallet_accounts.get(CUSTOMER_ID)?.cached_balance_paise).toBe(10000);

    // Ensure a late failure callback never cancels an already-paid order
    db.orders.set(ORDER_ID, {
      ...failedOrder!,
      id: ORDER_ID,
      status: "PAID_ESCROW",
      cancel_stage: null,
    });

    const form2 = new FormData();
    for (const [k, v] of Object.entries({ ...hashFields, hash })) {
      form2.set(k, v);
    }
    const req2 = new Request(
      "https://food-direct-rosy.vercel.app/api/payments/payu/callback?outcome=failure",
      { method: "POST", body: form2 }
    );
    await payuCallbackPost(req2);
    expect(db.orders.get(ORDER_ID)?.status).toBe("PAID_ESCROW");
  });

  it("maps verifyPayuTransaction Not Found status to ACTIVE without failing order", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 1,
          transaction_details: {
            [TXN_ID]: { status: "Not Found", txnid: TXN_ID },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const verified = await verifyPayuTransaction(TXN_ID);
    expect(verified.order_status).toBe("ACTIVE");
    expect(verified.order_currency).toBe("INR");
  });

  it("strips leading/trailing whitespace, newlines, and surrounding quotes from PayU env credentials", () => {
    const cleanParams = buildPayuCheckoutParams({
      txnid: TXN_ID,
      amountPaise: 12300,
      productinfo: "Food Direct Order FD-TEST01",
      firstname: "Prashanth",
      email: "user@example.com",
      phone: "9876543210",
      baseUrl: "https://food-direct-rosy.vercel.app",
      orderId: ORDER_ID,
      purpose: "order_checkout",
    });

    process.env.PAYU_MERCHANT_KEY = `  "${TEST_KEY}"\r\n`;
    process.env.PAYU_MERCHANT_SALT = `\n '${TEST_SALT}'  `;

    const dirtyParams = buildPayuCheckoutParams({
      txnid: TXN_ID,
      amountPaise: 12300,
      productinfo: "Food Direct Order FD-TEST01",
      firstname: "Prashanth",
      email: "user@example.com",
      phone: "9876543210",
      baseUrl: "https://food-direct-rosy.vercel.app",
      orderId: ORDER_ID,
      purpose: "order_checkout",
    });

    expect(dirtyParams.key).toBe(TEST_KEY);
    expect(dirtyParams.hash).toBe(cleanParams.hash);
  });

  it("sanitizes pipes and newlines before hashing so posted form fields match hash exactly", () => {
    const params = buildPayuCheckoutParams({
      txnid: TXN_ID,
      amountPaise: 12300,
      productinfo: "Order|FD-TEST01\r\nCombo\nMeal",
      firstname: "Sai|Kumar\nReddy",
      email: "user@example.com",
      phone: "9876543210",
      baseUrl: "https://food-direct-rosy.vercel.app",
      orderId: ORDER_ID,
      purpose: "order_checkout",
    });

    expect(params.productinfo).not.toMatch(/[|\r\n]/);
    expect(params.firstname).not.toMatch(/[|\r\n]/);
    expect(params.amount).toBe("123.00");

    const independentStr = [
      params.key,
      params.txnid,
      params.amount,
      params.productinfo,
      params.firstname,
      params.email,
      params.udf1,
      params.udf2,
      params.udf3,
      params.udf4,
      params.udf5,
      "",
      "",
      "",
      "",
      "",
      TEST_SALT,
    ].join("|");

    expect((independentStr.match(/\|/g) ?? []).length).toBe(16);
    const independentHash = crypto
      .createHash("sha512")
      .update(independentStr, "utf8")
      .digest("hex");
    expect(params.hash).toBe(independentHash);
  });

  it("returns PayU Bolt sdkUrl (live vs test) and payu_bolt payload with zero salt exposure", async () => {
    process.env.PAYMENT_GATEWAY = "payu";
    process.env.PAYU_MODE = "live";
    process.env.PAYU_MERCHANT_KEY = TEST_KEY;
    process.env.PAYU_MERCHANT_SALT = TEST_SALT;

    const liveParams = buildPayuCheckoutParams({
      txnid: TXN_ID,
      amountPaise: 19550,
      productinfo: "Food Direct Order FD-TEST01",
      firstname: "Prashanth",
      email: "user@example.com",
      phone: "9876543210",
      baseUrl: "https://food-direct-rosy.vercel.app",
      orderId: ORDER_ID,
      purpose: "order_checkout",
    });
    expect(liveParams.sdkUrl).toBe("https://jssdk.payu.in/bolt/bolt.min.js");
    expect(JSON.stringify(liveParams)).not.toContain(TEST_SALT);

    const liveSession = await createEscrowCheckoutSession({
      orderId: ORDER_ID,
      orderCode: "FD-TEST01",
      amountPaise: 19550,
      customerId: CUSTOMER_ID,
      customerPhone: "+919876543210",
      customerName: "Prashanth",
      customerEmail: "user@example.com",
      returnUrl: "https://food-direct-rosy.vercel.app/app?payment_order_id=1",
    });
    expect(liveSession.provider).toBe("payu");
    expect(liveSession.payment_url).toContain("/pay/payu/");
    expect(liveSession.payu_bolt?.sdkUrl).toBe(
      "https://jssdk.payu.in/bolt/bolt.min.js"
    );
    expect(liveSession.payu_bolt?.hash).toBe(
      generatePayuRequestHash(
        {
          key: liveSession.payu_bolt!.key,
          txnid: liveSession.payu_bolt!.txnid,
          amount: liveSession.payu_bolt!.amount,
          productinfo: liveSession.payu_bolt!.productinfo,
          firstname: liveSession.payu_bolt!.firstname,
          email: liveSession.payu_bolt!.email,
          udf1: liveSession.payu_bolt!.udf1,
          udf2: liveSession.payu_bolt!.udf2,
          udf3: liveSession.payu_bolt!.udf3,
          udf4: liveSession.payu_bolt!.udf4,
          udf5: liveSession.payu_bolt!.udf5,
        },
        TEST_SALT
      )
    );
    expect(JSON.stringify(liveSession)).not.toContain(TEST_SALT);

    process.env.PAYU_MODE = "test";
    const testParams = buildPayuCheckoutParams({
      txnid: TXN_ID,
      amountPaise: 19550,
      productinfo: "Food Direct Order FD-TEST01",
      firstname: "Prashanth",
      email: "user@example.com",
      phone: "9876543210",
      baseUrl: "https://food-direct-rosy.vercel.app",
      orderId: ORDER_ID,
      purpose: "order_checkout",
    });
    expect(testParams.sdkUrl).toBe("https://jssdk-uat.payu.in/bolt/bolt.min.js");
  });

  it("verify-payment rejects tampered Bolt payu_response.hash (400) and settles valid hash after S2S check", async () => {
    const devCustomer = DEV_SEED_USERS.customer;
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("DEV_AUTH_SECRET", "payu-verify-test-secret-1234567890");
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    db.orders.set(ORDER_ID, {
      ...db.orders.get(ORDER_ID)!,
      id: ORDER_ID,
      customer_id: devCustomer.id,
      status: "CREATED",
    });

    const token = await signDevSessionToken(devCustomer);
    const baseFields = {
      key: TEST_KEY,
      txnid: TXN_ID,
      amount: "195.50",
      productinfo: "Food Direct Order FD-TEST01",
      firstname: "Prashanth",
      email: "user@example.com",
      status: "success",
      udf1: ORDER_ID,
      udf2: "order_checkout",
    };

    // 1. Tampered hash -> 400 INVALID_SIGNATURE (zero DB change)
    const badRes = await verifyPaymentPost(
      new Request(`https://food-direct-rosy.vercel.app/api/orders/${ORDER_ID}/verify-payment`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          payu_response: { ...baseFields, hash: "f".repeat(128) },
        }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(badRes.status).toBe(400);
    const badJson = (await badRes.json()) as { code?: string };
    expect(badJson.code).toBe("INVALID_SIGNATURE");
    expect(db.orders.get(ORDER_ID)?.status).toBe("CREATED");

    // 2. Valid reverse hash + PayU S2S verify_payment confirmation -> 200 PAID_ESCROW
    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 1,
          transaction_details: {
            [TXN_ID]: {
              txnid: TXN_ID,
              mihpayid: "403993715500001234",
              status: "success",
              amt: "195.50",
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    const validHash = generatePayuResponseHash(baseFields, TEST_SALT);
    const okRes = await verifyPaymentPost(
      new Request(`https://food-direct-rosy.vercel.app/api/orders/${ORDER_ID}/verify-payment`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          payu_response: {
            ...baseFields,
            mihpayid: "403993715500001234",
            hash: validHash,
          },
        }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as { paid?: boolean; status?: string };
    expect(okJson.paid).toBe(true);
    expect(okJson.status).toBe("PAID_ESCROW");
    expect(db.orders.get(ORDER_ID)?.pg_payment_id).toBe("403993715500001234");
    vi.unstubAllEnvs();
  });
});
