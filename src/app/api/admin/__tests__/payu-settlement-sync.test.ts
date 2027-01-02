import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GET as getSyncPayu,
  POST as postSyncPayu,
} from "@/app/api/admin/settlements/sync-payu/route";
import { GET as listSettlements } from "@/app/api/admin/settlements/route";
import { POST as settleSplit } from "@/app/api/admin/settlements/[id]/settle/route";
import { POST as postPayuSettlementWebhook } from "@/app/api/webhooks/payu/settlement/route";
import { POST as postPayuMainWebhook } from "@/app/api/webhooks/payu/route";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";
import { runPayuSettlementSync } from "@/lib/payments/payu-settlement-sync";
import { resetRateLimitStore } from "@/lib/rate-limit";

const ADMIN = DEV_SEED_USERS.admin;
const CUSTOMER = DEV_SEED_USERS.customer;
const OWNER_ID = DEV_SEED_USERS.merchant.id;

const REST_MANUAL = "b1111111-1111-4111-8111-111111111101";
const REST_SPLIT = "b1111111-1111-4111-8111-111111111102";

const ORDER_MANUAL = "c1111111-1111-4111-8111-111111110001";
const ORDER_SPLIT = "c1111111-1111-4111-8111-111111110002";

const SPLIT_MANUAL = "d1111111-1111-4111-8111-111111110001";
const SPLIT_SPLIT = "d1111111-1111-4111-8111-111111110002";

const WEBHOOK_SECRET = "synthetic-settlement-webhook-secret-xyz";
const CRON_SECRET = "synthetic-cron-secret-for-sync-tests-123";

interface Row extends Record<string, unknown> {
  id: string;
}

const db = {
  users: new Map<string, Row>(),
  restaurants: new Map<string, Row>(),
  orders: new Map<string, Row>(),
  order_settlement_splits: new Map<string, Row>(),
  payu_gateway_settlements: new Map<string, Row>(),
  payu_settlement_sync_runs: new Map<string, Row>(),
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
  db.order_settlement_splits.clear();
  db.payu_gateway_settlements.clear();
  db.payu_settlement_sync_runs.clear();
  db.seq = 0;

  db.users.set(ADMIN.id, { ...ADMIN });
  db.users.set(CUSTOMER.id, { ...CUSTOMER });
  db.users.set(OWNER_ID, { ...DEV_SEED_USERS.merchant });

  db.restaurants.set(REST_MANUAL, {
    id: REST_MANUAL,
    owner_user_id: OWNER_ID,
    name: "Naresh Pani Puri",
    area: "Benz Circle",
    settlement_mode: "ledger_manual",
    payu_child_merchant_key: null,
    payout_upi_id: "naresh@ybl",
    payout_bank_last4: null,
    payout_ifsc: null,
    payout_account_holder: "Naresh",
  });

  db.restaurants.set(REST_SPLIT, {
    id: REST_SPLIT,
    owner_user_id: OWNER_ID,
    name: "Vijayawada Split Kitchen",
    area: "Labbipet",
    settlement_mode: "payu_split",
    payu_child_merchant_key: "CHILD_SPLIT_01",
    payout_upi_id: null,
    payout_bank_last4: "9876",
    payout_ifsc: "HDFC0000123",
    payout_account_holder: "Split Kitchens",
  });

  db.orders.set(ORDER_MANUAL, {
    id: ORDER_MANUAL,
    order_code: "FD-2V6Y8A",
    restaurant_id: REST_MANUAL,
    status: "DELIVERED",
    pg_payment_id: "32634312755",
    pg_payment_session_id: "FD2V6Y8A1c1b1d51d96f",
  });

  db.orders.set(ORDER_SPLIT, {
    id: ORDER_SPLIT,
    order_code: "FD-SPLIT09",
    restaurant_id: REST_SPLIT,
    status: "QR_SCANNED_PAID",
    pg_payment_id: "44556677889",
    pg_payment_session_id: "FDSPLIT09session0001",
  });

  db.order_settlement_splits.set(SPLIT_MANUAL, {
    id: SPLIT_MANUAL,
    order_id: ORDER_MANUAL,
    restaurant_id: REST_MANUAL,
    gross_total_paise: 9056,
    restaurant_amount_paise: 6000,
    driver_delivery_paise: 2500,
    driver_tip_paise: 0,
    platform_fee_paise: 556,
    restaurant_status: "RELEASED_ON_QR_SCAN",
    driver_status: "CREDITED_TO_WALLET",
    payu_split_ref: null,
    settled_at: null,
    settlement_utr: null,
    gateway_payment_id: "32634312755",
    gateway_settlement_id: null,
    gateway_settlement_utr: null,
    gateway_settlement_status: "PENDING",
    gateway_settled_at: null,
    gateway_synced_at: null,
    gateway_sync_source: null,
    outgoing_utr_source: null,
    outgoing_utr_matches_customer_ref: false,
    updated_at: "2027-01-01T15:00:00.000Z",
  });

  db.order_settlement_splits.set(SPLIT_SPLIT, {
    id: SPLIT_SPLIT,
    order_id: ORDER_SPLIT,
    restaurant_id: REST_SPLIT,
    gross_total_paise: 20000,
    restaurant_amount_paise: 15000,
    driver_delivery_paise: 3000,
    driver_tip_paise: 0,
    platform_fee_paise: 2000,
    restaurant_status: "PAYU_RELEASE_REQUESTED",
    driver_status: "HELD_PENDING_DELIVERY",
    payu_split_ref: "FD-SPLIT09_REST",
    settled_at: null,
    settlement_utr: null,
    gateway_payment_id: "44556677889",
    gateway_settlement_id: null,
    gateway_settlement_utr: "HDFCGATEWAY999",
    gateway_settlement_status: "SETTLED",
    gateway_settled_at: "2027-01-01T12:00:00.000Z",
    gateway_synced_at: "2027-01-01T12:05:00.000Z",
    gateway_sync_source: "CRON",
    outgoing_utr_source: null,
    outgoing_utr_matches_customer_ref: false,
    updated_at: "2027-01-01T15:05:00.000Z",
  });
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(table: keyof typeof db) {
      const targetMap = db[table] as Map<string, Row>;
      const filters: Array<(row: Row) => boolean> = [];
      let mode: "select" | "insert" | "update" | "upsert" = "select";
      let payload: Record<string, unknown> | null = null;
      let conflictKey = "id";
      let orderCol: string | null = null;
      let orderAsc = true;
      let maxLimit: number | null = null;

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
        let matched = [...targetMap.values()].filter((row) =>
          filters.every((f) => f(row))
        );
        if (orderCol) {
          matched = matched.sort((a, b) => {
            const av = String(a[orderCol!] ?? "");
            const bv = String(b[orderCol!] ?? "");
            return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
          });
        }
        if (mode === "update" && payload) {
          return matched.map((r) => {
            Object.assign(r, payload);
            return { ...r };
          });
        }
        if (maxLimit !== null) {
          matched = matched.slice(0, maxLimit);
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
        order(col: string, opts?: { ascending?: boolean }) {
          orderCol = col;
          orderAsc = opts?.ascending !== false;
          return query;
        },
        limit(n: number) {
          maxLimit = n;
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

function hmacSig(body: string, secret: string = WEBHOOK_SECRET): string {
  return crypto.createHmac("sha256", secret).update(body, "utf8").digest("hex");
}

describe("Automated PayU settlement/UTR sync, webhook & ref separation", () => {
  beforeEach(() => {
    resetDb();
    resetRateLimitStore();
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("DEV_AUTH_SECRET", "payu-sync-test-dev-secret-1234567890");
    vi.stubEnv("PAYMENT_MODE", "live");
    vi.stubEnv("PAYU_MODE", "live");
    vi.stubEnv("PAYU_MERCHANT_KEY", "SYNTH_KEY");
    vi.stubEnv("PAYU_MERCHANT_SALT", "SYNTH_SALT");
    vi.stubEnv("PAYU_CHILD_MIDS", '{"CHILD_SPLIT_01":"99887766"}');
    vi.stubEnv("PAYU_SETTLEMENT_WEBHOOK_SECRET", WEBHOOK_SECRET);
    vi.stubEnv("CRON_SECRET", CRON_SECRET);
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("enforces CRON_SECRET / admin auth on sync-payu GET and POST", async () => {
    const unauth = await postSyncPayu(
      new Request("https://food-direct-rosy.vercel.app/api/admin/settlements/sync-payu", {
        method: "POST",
      })
    );
    expect(unauth.status).toBe(401);

    const cust = await postSyncPayu(
      new Request("https://food-direct-rosy.vercel.app/api/admin/settlements/sync-payu", {
        method: "POST",
        headers: await authHeaders(CUSTOMER),
      })
    );
    expect(cust.status).toBe(403);

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({
        status: 1,
        msg: "ok",
        Txn_details: [],
      })
    );

    const cronRes = await getSyncPayu(
      new Request(
        "https://food-direct-rosy.vercel.app/api/admin/settlements/sync-payu?date_ist=2027-01-01",
        {
          headers: { "x-cron-secret": CRON_SECRET },
        }
      )
    );
    expect(cronRes.status).toBe(200);
    const cronJson = (await cronRes.json()) as { status: string };
    expect(cronJson.status).toBe("OK");
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Admin GET without run=1 returns latest summary without calling PayU
    const summaryRes = await getSyncPayu(
      new Request("https://food-direct-rosy.vercel.app/api/admin/settlements/sync-payu", {
        headers: await authHeaders(ADMIN),
      })
    );
    expect(summaryRes.status).toBe(200);
    const summaryJson = (await summaryRes.json()) as {
      last_run: { trigger_source: string; status: string } | null;
      api_configured: boolean;
    };
    expect(summaryJson.api_configured).toBe(true);
    expect(summaryJson.last_run?.trigger_source).toBe("CRON");
    expect(summaryJson.last_run?.status).toBe("OK");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("separates inbound gateway UTRs from outgoing merchant split UTRs idempotently and strips bank account numbers", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        status: 1,
        Txn_details: [
          {
            // Inbound gateway settlement for ledger_manual FD-2V6Y8A
            mihpayid: "32634312755",
            txnid: "FD2V6Y8A1c1b1d51d96f",
            settlement_id: "STLM_IN_001",
            utr_number: "HDFCH01512831554",
            merchant_mid: "13893733",
            settlement_amount: "90.56",
            settlement_status: "settled",
            settlement_date: "2027-01-01 18:00:00",
            bank_account_number: "501000999888777",
          },
          {
            // Outgoing child-MID split settlement for payu_split FD-SPLIT09
            mihpayid: "44556677889",
            txnid: "FDSPLIT09session0001",
            settlement_id: "STLM_OUT_002",
            utr_number: "HDFCOUTSPLIT222",
            merchant_mid: "99887766",
            settlement_amount: "150.00",
            settlement_status: "settled",
            settlement_date: "2027-01-01 19:00:00",
            bank_account_number: "999888777666555",
          },
        ],
      })
    );

    const first = await runPayuSettlementSync({
      triggerSource: "ADMIN",
      dateIst: "2027-01-01",
      triggeredBy: ADMIN.id,
      retryDelayMs: 0,
    });
    expect(first.status).toBe("OK");
    expect(first.fetched_count).toBe(2);
    expect(first.matched_orders_count).toBe(2);
    expect(first.gateway_utrs_recorded).toBe(1);
    expect(first.merchant_utrs_recorded).toBe(1);

    // ledger_manual row gets ONLY gateway_* fields; outgoing settlement_utr stays null
    const manualSplit = db.order_settlement_splits.get(SPLIT_MANUAL)!;
    expect(manualSplit.restaurant_status).toBe("RELEASED_ON_QR_SCAN");
    expect(manualSplit.settlement_utr).toBeNull();
    expect(manualSplit.settled_at).toBeNull();
    expect(manualSplit.gateway_settlement_utr).toBe("HDFCH01512831554");
    expect(manualSplit.gateway_settlement_status).toBe("SETTLED");
    expect(manualSplit.gateway_sync_source).toBe("ADMIN");

    // payu_split row with matching childMid + payu_split_ref + distinct UTR settles automatically
    const splitRow = db.order_settlement_splits.get(SPLIT_SPLIT)!;
    expect(splitRow.restaurant_status).toBe("SETTLED");
    expect(splitRow.settlement_utr).toBe("HDFCOUTSPLIT222");
    expect(splitRow.outgoing_utr_source).toBe("PAYU_SPLIT_SYNC");
    expect(splitRow.outgoing_utr_matches_customer_ref).toBe(false);

    // No raw bank account numbers persisted anywhere
    const serialized = JSON.stringify([...db.payu_gateway_settlements.values()]);
    expect(serialized).not.toContain("501000999888777");
    expect(serialized).not.toContain("999888777666555");
    expect(db.payu_gateway_settlements.size).toBe(2);

    // Re-running same sync is strictly idempotent
    const second = await runPayuSettlementSync({
      triggerSource: "CRON",
      dateIst: "2027-01-01",
      retryDelayMs: 0,
    });
    expect(second.gateway_utrs_recorded).toBe(0);
    expect(second.merchant_utrs_recorded).toBe(0);
    expect(db.payu_gateway_settlements.size).toBe(2);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("retries transient HTTP 503 and succeeds without breaking state", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("temporary error", { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({
          status: 1,
          Txn_details: [
            {
              mihpayid: "32634312755",
              settlement_id: "STLM_RETRY_1",
              utr: "RETRYUTR123456",
              settlement_amount: "90.56",
              settlement_status: "settled",
            },
          ],
        })
      );

    const res = await runPayuSettlementSync({
      triggerSource: "CRON",
      dateIst: "2027-01-01",
      maxRetries: 2,
      retryDelayMs: 0,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(res.status).toBe("OK");
    expect(res.gateway_utrs_recorded).toBe(1);
    expect(db.order_settlement_splits.get(SPLIT_MANUAL)?.gateway_settlement_utr).toBe(
      "RETRYUTR123456"
    );
  });

  it("treats HTTP 403 as API_UNAVAILABLE without retrying and keeps ledger_manual intact", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("Forbidden", { status: 403 }));

    const res = await runPayuSettlementSync({
      triggerSource: "ADMIN",
      dateIst: "2027-01-01",
      triggeredBy: ADMIN.id,
      maxRetries: 2,
      retryDelayMs: 0,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(res.ok).toBe(true);
    expect(res.status).toBe("API_UNAVAILABLE");
    expect(res.http_status).toBe(403);
    expect(res.message.toLowerCase()).toContain("manual ledger");

    const manualSplit = db.order_settlement_splits.get(SPLIT_MANUAL)!;
    expect(manualSplit.restaurant_status).toBe("RELEASED_ON_QR_SCAN");
    expect(manualSplit.settlement_utr).toBeNull();
    expect(db.payu_settlement_sync_runs.size).toBe(1);
  });

  it("verifies webhook signatures on /api/webhooks/payu/settlement and main /api/webhooks/payu", async () => {
    const payload = JSON.stringify({
      event: "settlement.completed",
      mihpayid: "44556677889",
      settlement_id: "STLM_WH_99",
      utr_number: "HDFCWHUTRSPLIT99",
      merchant_mid: "99887766",
      settlement_amount: "150.00",
      settlement_status: "settled",
    });

    // Reject missing/invalid signature
    const badRes = await postPayuSettlementWebhook(
      new Request("https://food-direct-rosy.vercel.app/api/webhooks/payu/settlement", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-payu-settlement-signature": "deadbeef",
        },
        body: payload,
      })
    );
    expect(badRes.status).toBe(401);

    // Reject invalid signature on main PayU webhook too
    const badMain = await postPayuMainWebhook(
      new Request("https://food-direct-rosy.vercel.app/api/webhooks/payu", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
      })
    );
    expect(badMain.status).toBe(401);

    // Accept valid HMAC-SHA256 signature on dedicated endpoint
    const goodRes = await postPayuSettlementWebhook(
      new Request("https://food-direct-rosy.vercel.app/api/webhooks/payu/settlement", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-payu-settlement-signature": hmacSig(payload),
        },
        body: payload,
      })
    );
    expect(goodRes.status).toBe(200);
    const goodJson = (await goodRes.json()) as {
      merchant_utrs_recorded: number;
    };
    expect(goodJson.merchant_utrs_recorded).toBe(1);
    const splitRow = db.order_settlement_splits.get(SPLIT_SPLIT)!;
    expect(splitRow.restaurant_status).toBe("SETTLED");
    expect(splitRow.outgoing_utr_source).toBe("PAYU_SPLIT_WEBHOOK");
    expect(splitRow.settlement_utr).toBe("HDFCWHUTRSPLIT99");

    // Accept valid shared secret header on main webhook for inbound record
    const inboundPayload = JSON.stringify({
      event: "settlement.completed",
      mihpayid: "32634312755",
      settlement_id: "STLM_WH_IN_1",
      utr_number: "HDFCWHINBOUND11",
      merchant_mid: "13893733",
      settlement_amount: "90.56",
      settlement_status: "settled",
    });
    const mainRes = await postPayuMainWebhook(
      new Request("https://food-direct-rosy.vercel.app/api/webhooks/payu", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-payu-settlement-secret": WEBHOOK_SECRET,
        },
        body: inboundPayload,
      })
    );
    expect(mainRes.status).toBe(200);
    expect(db.order_settlement_splits.get(SPLIT_MANUAL)?.gateway_settlement_utr).toBe(
      "HDFCWHINBOUND11"
    );
    expect(db.order_settlement_splits.get(SPLIT_MANUAL)?.settlement_utr).toBeNull();
  });

  it("rejects manual settle when UTR matches customer PayU ID or inbound gateway UTR, and exposes payu_sync in GET /api/admin/settlements", async () => {
    // Seed inbound gateway UTR on manual split
    db.order_settlement_splits.get(SPLIT_MANUAL)!.gateway_settlement_utr =
      "HDFCH01512831554";

    const rejectCustRef = await settleSplit(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/settlements/${SPLIT_MANUAL}/settle`,
        {
          method: "POST",
          headers: await authHeaders(ADMIN),
          body: JSON.stringify({ settlement_utr: "32634312755" }),
        }
      ),
      { params: Promise.resolve({ id: SPLIT_MANUAL }) }
    );
    expect(rejectCustRef.status).toBe(400);
    expect(((await rejectCustRef.json()) as { code: string }).code).toBe(
      "UTR_MATCHES_CUSTOMER_OR_GATEWAY_REF"
    );

    const rejectGatewayUtr = await settleSplit(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/settlements/${SPLIT_MANUAL}/settle`,
        {
          method: "POST",
          headers: await authHeaders(ADMIN),
          body: JSON.stringify({ settlement_utr: "HDFCH01512831554" }),
        }
      ),
      { params: Promise.resolve({ id: SPLIT_MANUAL }) }
    );
    expect(rejectGatewayUtr.status).toBe(400);
    expect(((await rejectGatewayUtr.json()) as { code: string }).code).toBe(
      "UTR_MATCHES_CUSTOMER_OR_GATEWAY_REF"
    );

    // Distinct outgoing UTR succeeds with MANUAL_ADMIN provenance
    const okRes = await settleSplit(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/settlements/${SPLIT_MANUAL}/settle`,
        {
          method: "POST",
          headers: await authHeaders(ADMIN),
          body: JSON.stringify({ settlement_utr: "OUTGOINGPAYOUT999" }),
        }
      ),
      { params: Promise.resolve({ id: SPLIT_MANUAL }) }
    );
    expect(okRes.status).toBe(200);
    const updated = (
      (await okRes.json()) as {
        settlement: {
          outgoing_utr_source: string;
          outgoing_utr_matches_customer_ref: boolean;
          settlement_utr: string;
        };
      }
    ).settlement;
    expect(updated.settlement_utr).toBe("OUTGOINGPAYOUT999");
    expect(updated.outgoing_utr_source).toBe("MANUAL_ADMIN");
    expect(updated.outgoing_utr_matches_customer_ref).toBe(false);

    // GET /api/admin/settlements includes payu_sync + customer_payu_payment_id
    const listRes = await listSettlements(
      new Request("https://food-direct-rosy.vercel.app/api/admin/settlements", {
        headers: await authHeaders(ADMIN),
      })
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      payu_sync: { api_configured: boolean; flagged_customer_ref_count: number };
      settlements: Array<{ order_code: string; customer_payu_payment_id: string | null }>;
    };
    expect(listJson.payu_sync.api_configured).toBe(true);
    expect(
      listJson.settlements.find((s) => s.order_code === "FD-2V6Y8A")
        ?.customer_payu_payment_id
    ).toBe("32634312755");
  });

  it("maps real PayU get_settlement_details Txn_details fields (mer_utr, mer_net_amount, requestid, requestdate, requestaction)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({
        status: 1,
        Txn_details: [
          {
            payuid: "32634312755",
            txnid: "FD2V6Y8A1c1b1d51d96f",
            txndate: "2027-01-01 14:00:00",
            mode: "UPI",
            amount: "90.56",
            requestid: "900112233",
            requestdate: "2027-01-01 18:30:00",
            requestaction: "capture",
            mer_utr: "HDFCH01512831554",
            mer_service_fee: "0.00000",
            mer_service_tax: "0.00000",
            mer_net_amount: "90.56000",
          },
          {
            payuid: "32613649368",
            txnid: "FD36J7EH800598b9e962",
            txndate: "2027-01-01 10:00:00",
            mode: "UPI",
            amount: "61.95",
            requestid: "900112244",
            requestdate: "2027-01-01 19:00:00",
            requestaction: "refund",
            mer_utr: "HDFCH01512831554",
            mer_service_fee: "0.00000",
            mer_service_tax: "0.00000",
            mer_net_amount: "-61.95000",
          },
        ],
      })
    );

    const res = await runPayuSettlementSync({
      triggerSource: "ADMIN",
      dateIst: "2027-01-01",
      triggeredBy: ADMIN.id,
      retryDelayMs: 0,
    });
    expect(res.status).toBe("OK");
    expect(res.fetched_count).toBe(2);
    expect(res.gateway_utrs_recorded).toBe(1);
    expect(res.merchant_utrs_recorded).toBe(0);

    const manualSplit = db.order_settlement_splits.get(SPLIT_MANUAL)!;
    expect(manualSplit.gateway_settlement_utr).toBe("HDFCH01512831554");
    expect(manualSplit.gateway_settlement_status).toBe("SETTLED");
    expect(manualSplit.gateway_settlement_id).toBe("900112233");
    // Outgoing restaurant settlement_utr MUST stay untouched for ledger_manual
    expect(manualSplit.settlement_utr).toBeNull();
    expect(manualSplit.restaurant_status).toBe("RELEASED_ON_QR_SCAN");

    const rows = [...db.payu_gateway_settlements.values()];
    const captureRow = rows.find((r) => r.mihpayid === "32634312755")!;
    expect(captureRow.payu_settlement_id).toBe("900112233");
    expect(captureRow.utr_number).toBe("HDFCH01512831554");
    expect(captureRow.amount_paise).toBe(9056);
    expect(captureRow.settlement_status).toBe("SETTLED");
    expect(captureRow.settled_at).toBeTruthy();

    const refundRow = rows.find((r) => r.mihpayid === "32613649368")!;
    expect(refundRow.payu_settlement_id).toBe("900112244");
    expect(refundRow.amount_paise).toBeNull();
    expect(refundRow.settlement_status).not.toBe("SETTLED");
  });
});
