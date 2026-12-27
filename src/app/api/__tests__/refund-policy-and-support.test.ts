import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";
import { computeCancelPolicy } from "@/lib/orders/cancel-policy";
import { checkAndReassignStaleDriver } from "@/lib/orders/delay-protection";
import { evaluateOrderingHours } from "@/lib/orders/ordering-hours";
import { evaluatePostDeliveryClaimEligibility } from "@/lib/orders/refund-policy";
import { resetRateLimitStore } from "@/lib/rate-limit";

const CUSTOMER = DEV_SEED_USERS.customer;
const DRIVER = DEV_SEED_USERS.driver;
const ADMIN = DEV_SEED_USERS.admin;
const ORDER_ID = "a2222222-2222-4222-8222-222222220001";
const REST_ID = "a1111111-1111-4111-8111-111111111101";

const TINY_JPEG_DATA_URL =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

interface Row extends Record<string, unknown> {
  id: string;
}

const db = {
  users: new Map<string, Row>(),
  restaurants: new Map<string, Row>(),
  orders: new Map<string, Row>(),
  driver_profiles: new Map<string, Row>(),
  refund_tickets: new Map<string, Row>(),
  support_tickets: new Map<string, Row>(),
  wallet_accounts: new Map<string, Row>(),
  wallet_ledger: new Map<string, Row>(),
  platform_settings: new Map<string, Row>(),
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
  db.driver_profiles.clear();
  db.refund_tickets.clear();
  db.support_tickets.clear();
  db.wallet_accounts.clear();
  db.wallet_ledger.clear();
  db.platform_settings.clear();
  db.seq = 0;

  for (const u of [CUSTOMER, DRIVER, ADMIN]) {
    db.users.set(u.id, { ...u });
  }
  db.restaurants.set(REST_ID, {
    id: REST_ID,
    name: "Test Kitchen",
    lat: 16.4978,
    lng: 80.6565,
  });
  db.driver_profiles.set(DRIVER.id, {
    id: DRIVER.id,
    user_id: DRIVER.id,
    current_lat: 16.52,
    current_lng: 80.68,
    location_updated_at: new Date(Date.now() - 20 * 60_000).toISOString(),
  });
  db.platform_settings.set("global", {
    id: "global",
    support_open_time: "07:00",
    support_close_time: "23:00",
    checkout_cutoff_mins_before_close: 30,
    timezone: "Asia/Kolkata",
    ordering_paused_override: false,
  });
}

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
          note: args.p_note ?? null,
          idempotency_key: key,
        };
        db.wallet_ledger.set(led.id, led);
        return { data: led, error: null };
      }
      return { data: null, error: null };
    },
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let updatePatch: Record<string, unknown> | null = null;
      let insertPayload: Record<string, unknown> | null = null;

      const getMap = (): Map<string, Row> => {
        if (table === "users") return db.users;
        if (table === "restaurants") return db.restaurants;
        if (table === "orders") return db.orders;
        if (table === "driver_profiles") return db.driver_profiles;
        if (table === "refund_tickets") return db.refund_tickets;
        if (table === "support_tickets") return db.support_tickets;
        if (table === "wallet_accounts") return db.wallet_accounts;
        if (table === "wallet_ledger") return db.wallet_ledger;
        if (table === "platform_settings") return db.platform_settings;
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
        lt(col: string, val: unknown) {
          filters.push((r) => {
            const cell = r[col];
            if (cell === null || cell === undefined) return false;
            return String(cell) < String(val);
          });
          return builder;
        },
        order: () => builder,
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

async function authHeader(user: typeof CUSTOMER | typeof ADMIN) {
  const token = await signDevSessionToken({
    id: user.id,
    phone: user.phone,
    full_name: user.full_name,
    role: user.role,
    is_active: true,
  });
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

describe("Automated Refund Policy Engine, Support Triage & Ordering-Hours Guardrail", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("DEV_AUTH_SECRET", "unit-test-dev-secret-1234567890");
    vi.stubEnv("PAYMENT_MODE", "mock");
    resetRateLimitStore();
    resetDb();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("Cancellation policy: 60s free window, exact post-acceptance fee, and 90m delay protection", () => {
    const now = Date.now();

    // Within 60 seconds -> 100% free even if CONFIRMED (no driver)
    const grace = computeCancelPolicy(
      {
        status: "CONFIRMED",
        driver_id: null,
        food_subtotal_paise: 10000,
        delivery_fee_paise: 2500,
        wallet_used_paise: 0,
        total_paise: 12500,
        created_at: new Date(now - 30_000).toISOString(),
        accepted_at: new Date(now - 10_000).toISOString(),
      },
      now
    );
    expect(grace.stage).toBe("STAGE_1_FREE");
    expect(grace.cancellation_fee_paise).toBe(0);
    expect(grace.estimated_refund_paise).toBe(12500);

    // After 60 seconds & driver assigned -> 100% fee
    const postAccept = computeCancelPolicy(
      {
        status: "DRIVER_ASSIGNED",
        driver_id: DRIVER.id,
        food_subtotal_paise: 10000,
        delivery_fee_paise: 2500,
        wallet_used_paise: 0,
        total_paise: 12500,
        created_at: new Date(now - 5 * 60_000).toISOString(),
      },
      now
    );
    expect(postAccept.stage).toBe("STAGE_2_PENALTY");
    expect(postAccept.cancellation_fee_paise).toBe(12500);
    expect(postAccept.estimated_refund_paise).toBe(0);

    // Past 90 minutes -> 100% penalty-free unlock
    const delayed = computeCancelPolicy(
      {
        status: "OUT_FOR_DELIVERY",
        driver_id: DRIVER.id,
        food_subtotal_paise: 10000,
        delivery_fee_paise: 2500,
        wallet_used_paise: 0,
        total_paise: 12500,
        created_at: new Date(now - 95 * 60_000).toISOString(),
      },
      now
    );
    expect(delayed.can_cancel).toBe(true);
    expect(delayed.delay_90m_unlocked).toBe(true);
    expect(delayed.cancellation_fee_paise).toBe(0);
    expect(delayed.estimated_refund_paise).toBe(12500);
  });

  it("Post-delivery claim rules: blocks missing/wrong/spillage after ALL_ITEMS_CONFIRMED or GATE_DROP_WAIVED, allows quality <=2h", () => {
    const now = Date.now();

    for (const mode of ["ALL_ITEMS_CONFIRMED", "GATE_DROP_WAIVED"] as const) {
      for (const issue of ["MISSING_ITEM", "WRONG_ITEM", "SPILLAGE"] as const) {
        const res = evaluatePostDeliveryClaimEligibility(
          {
            status: "DELIVERED",
            handover_mode: mode,
            otp_verified_at: new Date(now - 10 * 60_000).toISOString(),
            delivered_at: new Date(now - 10 * 60_000).toISOString(),
          },
          issue,
          now
        );
        expect(res.allowed).toBe(false);
      }

      // Quality claim within 2 hours allowed (photo required)
      const qOk = evaluatePostDeliveryClaimEligibility(
        {
          status: "DELIVERED",
          handover_mode: mode,
          otp_verified_at: new Date(now - 30 * 60_000).toISOString(),
          delivered_at: new Date(now - 30 * 60_000).toISOString(),
        },
        "FOOD_QUALITY",
        now
      );
      expect(qOk.allowed).toBe(true);
      expect(qOk.requires_photo).toBe(true);

      // Quality claim after 2 hours blocked
      const qLate = evaluatePostDeliveryClaimEligibility(
        {
          status: "DELIVERED",
          handover_mode: mode,
          otp_verified_at: new Date(now - 150 * 60_000).toISOString(),
          delivered_at: new Date(now - 150 * 60_000).toISOString(),
        },
        "FOOD_QUALITY",
        now
      );
      expect(qLate.allowed).toBe(false);
    }

    // Delivered without OTP and without GATE_DROP_WAIVED -> P1 auto-approve 100%
    const unverified = evaluatePostDeliveryClaimEligibility(
      {
        status: "DELIVERED",
        handover_mode: null,
        otp_verified_at: null,
        delivered_at: new Date(now - 5 * 60_000).toISOString(),
      },
      "MISSING_ITEM",
      now
    );
    expect(unverified.allowed).toBe(true);
    expect(unverified.priority).toBe(1);
    expect(unverified.auto_approve_full_refund).toBe(true);
  });

  it("15-min no-movement driver auto-reassignment resets order to CONFIRMED", async () => {
    db.orders.set(ORDER_ID, {
      id: ORDER_ID,
      order_code: "FD-STALE1",
      customer_id: CUSTOMER.id,
      restaurant_id: REST_ID,
      driver_id: DRIVER.id,
      status: "DRIVER_ASSIGNED",
      driver_assigned_at: new Date(Date.now() - 20 * 60_000).toISOString(),
      updated_at: new Date(Date.now() - 20 * 60_000).toISOString(),
    });

    const { createAdminClient } = await import("@/lib/supabase/admin");
    const res = await checkAndReassignStaleDriver(createAdminClient());
    expect(res.reassigned_order_ids).toContain(ORDER_ID);
    expect(db.orders.get(ORDER_ID)?.status).toBe("CONFIRMED");
    expect(db.orders.get(ORDER_ID)?.driver_id).toBeNull();
  });

  it("Ordering-hours guardrail pauses checkouts 30 minutes before support close (IST)", () => {
    const settings = {
      support_open_time: "07:00",
      support_close_time: "23:00",
      checkout_cutoff_mins_before_close: 30,
      timezone: "Asia/Kolkata",
      ordering_paused_override: false,
    };

    // 22:29 IST (16:59 UTC) -> OPEN
    const openMs = Date.UTC(2026, 11, 27, 16, 59, 0);
    expect(evaluateOrderingHours(settings, openMs).ordering_open).toBe(true);

    // 22:30 IST (17:00 UTC) -> PAUSED (30 mins before 23:00 close)
    const closedMs = Date.UTC(2026, 11, 27, 17, 0, 0);
    const closed = evaluateOrderingHours(settings, closedMs);
    expect(closed.ordering_open).toBe(false);
    expect(closed.last_checkout_time).toBe("22:30");
  });

  it("Triage API enforces photo + handover lock, destination choice (WALLET & RRN), and admin resolve", async () => {
    db.orders.set(ORDER_ID, {
      id: ORDER_ID,
      order_code: "FD-SUP001",
      customer_id: CUSTOMER.id,
      restaurant_id: REST_ID,
      driver_id: DRIVER.id,
      status: "DELIVERED",
      handover_mode: "ALL_ITEMS_CONFIRMED",
      otp_verified_at: new Date().toISOString(),
      delivered_at: new Date().toISOString(),
      delivery_lat: 16.5018,
      delivery_lng: 80.6485,
      total_paise: 15000,
    });

    const { POST: triage } = await import("@/app/api/support/triage/route");
    const { POST: selectDest } = await import(
      "@/app/api/refunds/[ticketId]/select-destination/route"
    );
    const { POST: adminResolve } = await import(
      "@/app/api/admin/refunds/[ticketId]/resolve/route"
    );

    // Missing item blocked after ALL_ITEMS_CONFIRMED
    const blockedRes = await triage(
      new Request("http://localhost/api/support/triage", {
        method: "POST",
        headers: await authHeader(CUSTOMER),
        body: JSON.stringify({
          order_id: ORDER_ID,
          category: "MISSING_WRONG_ITEM",
          issue_subtype: "MISSING_ITEM",
        }),
      })
    );
    expect(blockedRes.status).toBe(409);

    // Quality claim without photo rejected
    const noPhotoRes = await triage(
      new Request("http://localhost/api/support/triage", {
        method: "POST",
        headers: await authHeader(CUSTOMER),
        body: JSON.stringify({
          order_id: ORDER_ID,
          category: "FOOD_QUALITY",
          issue_subtype: "FOOD_QUALITY",
        }),
      })
    );
    expect(noPhotoRes.status).toBe(400);

    // Quality claim WITH photo succeeds
    const okClaimRes = await triage(
      new Request("http://localhost/api/support/triage", {
        method: "POST",
        headers: await authHeader(CUSTOMER),
        body: JSON.stringify({
          order_id: ORDER_ID,
          category: "FOOD_QUALITY",
          issue_subtype: "FOOD_QUALITY",
          claim_photo_data_url: TINY_JPEG_DATA_URL,
          notes: "Food arrived stale",
        }),
      })
    );
    expect(okClaimRes.status).toBe(200);
    const ticketId = (await okClaimRes.json()).refund_ticket.id as string;

    // Admin assigns fault & approves refund amount
    const approveRes = await adminResolve(
      new Request(`http://localhost/api/admin/refunds/${ticketId}/resolve`, {
        method: "POST",
        headers: await authHeader(ADMIN),
        body: JSON.stringify({
          action: "APPROVE",
          fault_party: "RESTAURANT",
          refund_amount_paise: 10000,
        }),
      }),
      { params: Promise.resolve({ ticketId }) }
    );
    expect(approveRes.status).toBe(200);

    // Customer selects ORIGINAL_SOURCE in mock mode -> NEVER generates a fake RRN; stays APPROVED
    const sourceRes = await selectDest(
      new Request(`http://localhost/api/refunds/${ticketId}/select-destination`, {
        method: "POST",
        headers: await authHeader(CUSTOMER),
        body: JSON.stringify({ destination: "ORIGINAL_SOURCE" }),
      }),
      { params: Promise.resolve({ ticketId }) }
    );
    expect(sourceRes.status).toBe(200);
    const sourceTicket = (await sourceRes.json()).refund_ticket;
    expect(sourceTicket.status).toBe("APPROVED");
    expect(sourceTicket.destination).toBe("ORIGINAL_SOURCE");
    expect(sourceTicket.rrn_number).toBeNull();

    // Admin REFUND_SOURCE WITHOUT RRN returns 400 RRN_REQUIRED
    const missingRrnRes = await adminResolve(
      new Request(`http://localhost/api/admin/refunds/${ticketId}/resolve`, {
        method: "POST",
        headers: await authHeader(ADMIN),
        body: JSON.stringify({
          action: "REFUND_SOURCE",
          fault_party: "RESTAURANT",
        }),
      }),
      { params: Promise.resolve({ ticketId }) }
    );
    expect(missingRrnRes.status).toBe(400);
    expect((await missingRrnRes.json()).code).toBe("RRN_REQUIRED");

    // Admin REFUND_SOURCE WITH real RRN marks INITIATED
    const withRrnRes = await adminResolve(
      new Request(`http://localhost/api/admin/refunds/${ticketId}/resolve`, {
        method: "POST",
        headers: await authHeader(ADMIN),
        body: JSON.stringify({
          action: "REFUND_SOURCE",
          fault_party: "RESTAURANT",
          rrn_number: "636123456789",
        }),
      }),
      { params: Promise.resolve({ ticketId }) }
    );
    expect(withRrnRes.status).toBe(200);
    const initiatedTicket = (await withRrnRes.json()).refund_ticket;
    expect(initiatedTicket.status).toBe("INITIATED");
    expect(initiatedTicket.rrn_number).toBe("636123456789");

    // Admin can also trigger instant wallet refund directly on another ticket
    const walletTicketId = nextUuid();
    db.refund_tickets.set(walletTicketId, {
      id: walletTicketId,
      order_id: ORDER_ID,
      customer_id: CUSTOMER.id,
      issue_type: "FOOD_QUALITY",
      refund_amount_paise: 5000,
      destination: "WALLET",
      status: "APPROVED",
      rrn_number: null,
      fault_party: null,
      priority: 2,
    });
    const wRes = await adminResolve(
      new Request(`http://localhost/api/admin/refunds/${walletTicketId}/resolve`, {
        method: "POST",
        headers: await authHeader(ADMIN),
        body: JSON.stringify({
          action: "REFUND_WALLET",
          fault_party: "RESTAURANT",
        }),
      }),
      { params: Promise.resolve({ ticketId: walletTicketId }) }
    );
    expect(wRes.status).toBe(200);
    expect((await wRes.json()).refund_ticket.status).toBe("CREDITED");
    expect(db.wallet_accounts.get(CUSTOMER.id)?.cached_balance_paise).toBe(5000);
  });

  it("SLA Monitor cron route requires CRON_SECRET and flags 90+ minute active delays", async () => {
    vi.stubEnv("CRON_SECRET", "test-cron-secret-value-9999");

    db.orders.set(ORDER_ID, {
      id: ORDER_ID,
      order_code: "FD-DELAY90",
      customer_id: CUSTOMER.id,
      restaurant_id: REST_ID,
      driver_id: DRIVER.id,
      status: "OUT_FOR_DELIVERY",
      created_at: new Date(Date.now() - 100 * 60_000).toISOString(),
      updated_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    });

    const { GET: slaCron } = await import(
      "@/app/api/cron/order-sla-monitor/route"
    );

    // Reject unauthenticated call
    const unauth = await slaCron(
      new Request("http://localhost/api/cron/order-sla-monitor")
    );
    expect(unauth.status).toBe(401);

    // Allow with valid CRON_SECRET header
    const authed = await slaCron(
      new Request("http://localhost/api/cron/order-sla-monitor", {
        headers: { "x-cron-secret": "test-cron-secret-value-9999" },
      })
    );
    expect(authed.status).toBe(200);
    const json = await authed.json();
    expect(json.ok).toBe(true);
    expect(json.delayed_90m_order_ids).toContain(ORDER_ID);
    const p1Ticket = [...db.support_tickets.values()].find(
      (t) => t.order_id === ORDER_ID && t.priority === 1 && t.category === "LIVE_DELAY"
    );
    expect(p1Ticket).toBeDefined();
  });
});
