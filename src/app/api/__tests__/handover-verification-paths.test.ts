import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";
import { generateSignedQrPayload } from "@/lib/qr";
import { resetRateLimitStore } from "@/lib/rate-limit";

const CUSTOMER = DEV_SEED_USERS.customer;
const DRIVER = DEV_SEED_USERS.driver;
const ADMIN = DEV_SEED_USERS.admin;

const REST_ID = "a1111111-1111-4111-8111-111111111101";
const ORDER_ID = "e1111111-1111-4111-8111-111111110001";
const ITEM_1_ID = "f1111111-1111-4111-8111-111111110001";
const ITEM_2_ID = "f1111111-1111-4111-8111-111111110002";

const REST_LAT = 16.4978;
const REST_LNG = 80.6565;
const DROP_LAT = 16.5018;
const DROP_LNG = 80.6485;

// Tiny valid 1x1 JPEG data URL
const TINY_JPEG_DATA_URL =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

const mockHttpSend = vi.fn().mockResolvedValue({ success: true });
const mockChannel = vi.fn(() => ({ httpSend: mockHttpSend }));
const mockRemoveChannel = vi.fn().mockResolvedValue("ok");
const disburseMock = vi.fn().mockResolvedValue({
  ok: true,
  pg_transfer_ref: "MOCK_UTR_VERIFY01",
  status: "SUCCESS",
});

vi.mock("@/lib/payments/payouts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/payments/payouts")>();
  return {
    ...actual,
    disburseInstantPayout: (
      ...args: Parameters<typeof actual.disburseInstantPayout>
    ) => disburseMock(...args),
  };
});

interface Row extends Record<string, unknown> {
  id: string;
}

const db = {
  users: new Map<string, Row>(),
  restaurants: new Map<string, Row>(),
  orders: new Map<string, Row>(),
  order_items: new Map<string, Row>(),
  order_delivery_otps: new Map<string, Row>(),
  driver_profiles: new Map<string, Row>(),
  payout_transfers: new Map<string, Row>(),
  wallet_accounts: new Map<string, Row>(),
  wallet_ledger: new Map<string, Row>(),
  refund_tickets: new Map<string, Row>(),
  support_tickets: new Map<string, Row>(),
  user_push_tokens: new Map<string, Row>(),
  seq: 0,
};

let activeQr = "";

function nextUuid(): string {
  db.seq += 1;
  return `77777777-7777-4777-8777-${String(db.seq).padStart(12, "0")}`;
}

function resetDb(orderOverrides: Record<string, unknown> = {}) {
  mockHttpSend.mockClear();
  mockChannel.mockClear();
  disburseMock.mockClear();
  db.users.clear();
  db.restaurants.clear();
  db.orders.clear();
  db.order_items.clear();
  db.order_delivery_otps.clear();
  db.driver_profiles.clear();
  db.payout_transfers.clear();
  db.wallet_accounts.clear();
  db.wallet_ledger.clear();
  db.refund_tickets.clear();
  db.support_tickets.clear();
  db.user_push_tokens.clear();
  db.seq = 0;

  for (const u of [CUSTOMER, DRIVER, ADMIN]) {
    db.users.set(u.id, { ...u });
  }
  activeQr = generateSignedQrPayload(REST_ID);
  db.restaurants.set(REST_ID, {
    id: REST_ID,
    name: "Sri Lakshmi Tiffin Center",
    area: "Benz Circle",
    address: "MG Road, Vijayawada",
    lat: REST_LAT,
    lng: REST_LNG,
    qr_secret_token: activeQr,
    pg_beneficiary_id: "ben_vja_sltc0001",
  });
  db.driver_profiles.set(DRIVER.id, {
    id: DRIVER.id,
    user_id: DRIVER.id,
    is_online: true,
    current_lat: REST_LAT,
    current_lng: REST_LNG,
  });
  db.user_push_tokens.set("tok-c", {
    id: "tok-c",
    user_id: CUSTOMER.id,
    expo_push_token: "ExponentPushToken[cust-handover]",
  });
  db.user_push_tokens.set("tok-d", {
    id: "tok-d",
    user_id: DRIVER.id,
    expo_push_token: "ExponentPushToken[drv-handover]",
  });

  const now = new Date().toISOString();
  db.orders.set(ORDER_ID, {
    id: ORDER_ID,
    order_code: "FD-HND101",
    customer_id: CUSTOMER.id,
    restaurant_id: REST_ID,
    driver_id: DRIVER.id,
    status: "OUT_FOR_DELIVERY",
    delivery_address: "MG Road, Benz Circle",
    delivery_lat: DROP_LAT,
    delivery_lng: DROP_LNG,
    distance_meters: 1000,
    food_base_paise: 20000,
    food_gst_paise: 1000,
    food_subtotal_paise: 21000,
    delivery_base_paise: 3000,
    delivery_gst_paise: 150,
    delivery_fee_paise: 3150,
    platform_fee_paise: 500,
    wallet_used_paise: 0,
    upi_paid_paise: 24650,
    total_paise: 24650,
    qr_scanned_at: now,
    merchant_deadline_at: null,
    merchant_ready_at: now,
    driver_arrived_at: null,
    pickup_bill_photo_url: "https://cdn.example/pickup.jpg",
    pickup_photo_meta: { lat: REST_LAT, lng: REST_LNG, captured_at: now },
    handover_photo_url: null,
    handover_photo_meta: null,
    dispute_open_bag_photo_url: null,
    dispute_open_bag_photo_meta: null,
    all_items_confirmed: false,
    handover_mode: null,
    otp_unlocked_at: null,
    otp_verified_at: null,
    doorstep_dispute_json: null,
    deadlock_escalated_at: null,
    cancel_stage: null,
    delivered_at: null,
    created_at: now,
    updated_at: now,
    ...orderOverrides,
  });

  db.order_items.set(ITEM_1_ID, {
    id: ITEM_1_ID,
    order_id: ORDER_ID,
    menu_item_id: "b1111111-1111-4111-8111-111111111101",
    item_name_snapshot: "Masala Dosa",
    qty: 1,
    unit_base_price_paise: 10000,
    unit_gst_paise: 500,
    unit_price_paise: 10500,
  });
  db.order_items.set(ITEM_2_ID, {
    id: ITEM_2_ID,
    order_id: ORDER_ID,
    menu_item_id: "b1111111-1111-4111-8111-111111111102",
    item_name_snapshot: "Ghee Idli",
    qty: 1,
    unit_base_price_paise: 10000,
    unit_gst_paise: 500,
    unit_price_paise: 10500,
  });

  db.order_delivery_otps.set(ORDER_ID, {
    id: ORDER_ID,
    order_id: ORDER_ID,
    otp_code: "6429",
    otp_type: "DELIVERY",
    failed_attempts: 0,
    locked_until: null,
  });
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    channel: mockChannel,
    removeChannel: mockRemoveChannel,
    async rpc(fn: string, args: Record<string, unknown>) {
      if (fn === "record_delivery_otp_failure") {
        const otpRow = db.order_delivery_otps.get(String(args.p_order_id));
        if (!otpRow) return { data: [], error: { message: "NOT_FOUND" } };
        const nextAttempts = Number(otpRow.failed_attempts ?? 0) + 1;
        otpRow.failed_attempts = nextAttempts;
        return { data: [{ failed_attempts: nextAttempts, locked_until: null }], error: null };
      }
      if (fn === "credit_wallet_atomic") {
        const key = String(args.p_idempotency_key);
        const existing = [...db.wallet_ledger.values()].find(
          (r) => r.idempotency_key === key
        );
        if (existing) return { data: existing, error: null };
        const userId = String(args.p_user_id);
        const amount = Number(args.p_amount_paise);
        const wallet = db.wallet_accounts.get(userId) ?? {
          id: `w-${userId}`,
          user_id: userId,
          cached_balance_paise: 0,
          held_balance_paise: 0,
        };
        wallet.cached_balance_paise =
          Number(wallet.cached_balance_paise ?? 0) + amount;
        db.wallet_accounts.set(userId, wallet);
        const led: Row = {
          id: nextUuid(),
          wallet_id: wallet.id,
          order_id: args.p_order_id ?? null,
          entry_type: args.p_entry_type,
          amount_paise: amount,
          balance_after_paise: wallet.cached_balance_paise,
          note: args.p_note ?? null,
          idempotency_key: key,
          created_at: new Date().toISOString(),
        };
        db.wallet_ledger.set(led.id, led);
        return { data: led, error: null };
      }
      return { data: null, error: { message: `Unhandled RPC ${fn}` } };
    },
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let updatePatch: Record<string, unknown> | null = null;
      let insertPayload: Record<string, unknown> | null = null;

      const getMap = (): Map<string, Row> => {
        if (table === "users") return db.users;
        if (table === "restaurants") return db.restaurants;
        if (table === "orders") return db.orders;
        if (table === "order_items") return db.order_items;
        if (table === "order_delivery_otps") return db.order_delivery_otps;
        if (table === "driver_profiles") return db.driver_profiles;
        if (table === "payout_transfers") return db.payout_transfers;
        if (table === "wallet_accounts") return db.wallet_accounts;
        if (table === "wallet_ledger") return db.wallet_ledger;
        if (table === "refund_tickets") return db.refund_tickets;
        if (table === "support_tickets") return db.support_tickets;
        if (table === "user_push_tokens") return db.user_push_tokens;
        throw new Error(`Unexpected table: ${table}`);
      };

      const execute = (): { rows: Row[]; error: null } => {
        const map = getMap();
        if (insertPayload) {
          const now = new Date().toISOString();
          const row: Row = {
            id: (insertPayload.id as string | undefined) ?? nextUuid(),
            created_at: now,
            updated_at: now,
            ...insertPayload,
          };
          map.set(row.id, row);
          return { rows: [{ ...row }], error: null };
        }
        const matched = [...map.values()].filter((r) => filters.every((f) => f(r)));
        if (updatePatch) {
          const out = matched.map((r) => {
            Object.assign(r, updatePatch, { updated_at: new Date().toISOString() });
            return { ...r };
          });
          return { rows: out, error: null };
        }
        return { rows: matched.map((r) => ({ ...r })), error: null };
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
        is(col: string, val: unknown) {
          filters.push((r) => (r[col] ?? null) === val);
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
          const { rows } = execute();
          return { data: rows[0] ?? null, error: null };
        },
        async single() {
          const { rows } = execute();
          return { data: rows[0] ?? null, error: null };
        },
        then(
          onFulfilled?: (v: { data: Row[]; error: null }) => unknown,
          onRejected?: (e: unknown) => unknown
        ) {
          return Promise.resolve({ data: execute().rows, error: null }).then(
            onFulfilled,
            onRejected
          );
        },
      };
      return builder;
    },
  }),
}));

async function authHeader(user: typeof CUSTOMER | typeof DRIVER | typeof ADMIN) {
  const token = await signDevSessionToken({
    id: user.id,
    phone: user.phone,
    full_name: user.full_name,
    role: user.role,
    is_active: true,
    driver_status: user.driver_status,
    merchant_status: user.merchant_status,
    admin_role: user.admin_role,
  });
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

describe("2-Photo Verification & 4 Handover Paths (Strict OTP Security)", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("DEV_AUTH_SECRET", "unit-test-dev-secret-1234567890");
    vi.stubEnv("QR_HMAC_SECRET", "handover-test-secret");
    vi.stubEnv("PAYMENT_MODE", "mock");
    resetRateLimitStore();
    resetDb();
    fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ data: [{ status: "ok" }] }), { status: 200 }));
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
  });

  it("Pickup Photo Gate: keeps status QR_SCANNED_PAID until live-camera pickup photo uploaded, rejects gallery", async () => {
    resetDb({
      status: "DRIVER_AT_RESTAURANT",
      qr_scanned_at: null,
      pickup_bill_photo_url: null,
      pickup_photo_meta: null,
    });

    const { POST: verifyQr } = await import("@/app/api/orders/verify-qr-payout/route");
    const qrRes = await verifyQr(
      new Request("http://localhost/api/orders/verify-qr-payout", {
        method: "POST",
        headers: await authHeader(DRIVER),
        body: JSON.stringify({
          order_id: ORDER_ID,
          qr_string: activeQr,
          driver_lat: REST_LAT,
          driver_lng: REST_LNG,
        }),
      })
    );
    expect(qrRes.status).toBe(200);
    const qrJson = await qrRes.json();
    expect(qrJson.status).toBe("QR_SCANNED_PAID");
    expect(qrJson.requires_pickup_photo).toBe(true);
    expect(db.orders.get(ORDER_ID)?.status).toBe("QR_SCANNED_PAID");

    const { POST: pickupPhoto } = await import(
      "@/app/api/driver/orders/[id]/pickup-photo/route"
    );

    // Reject gallery upload
    const galleryRes = await pickupPhoto(
      new Request(`http://localhost/api/driver/orders/${ORDER_ID}/pickup-photo`, {
        method: "POST",
        headers: await authHeader(DRIVER),
        body: JSON.stringify({
          photo_data_url: TINY_JPEG_DATA_URL,
          lat: REST_LAT,
          lng: REST_LNG,
          capture_source: "GALLERY",
        }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(galleryRes.status).toBe(400);

    // Accept live camera photo -> advances to OUT_FOR_DELIVERY
    const liveRes = await pickupPhoto(
      new Request(`http://localhost/api/driver/orders/${ORDER_ID}/pickup-photo`, {
        method: "POST",
        headers: await authHeader(DRIVER),
        body: JSON.stringify({
          photo_data_url: TINY_JPEG_DATA_URL,
          lat: REST_LAT,
          lng: REST_LNG,
          capture_source: "LIVE_CAMERA",
        }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(liveRes.status).toBe(200);
    const liveJson = await liveRes.json();
    expect(liveJson.advanced_to_out_for_delivery).toBe(true);
    expect(db.orders.get(ORDER_ID)?.status).toBe("OUT_FOR_DELIVERY");
  });

  it("50m geofence & STRICT OTP withholding across GET /api/orders, /api/orders/[id], pushes & broadcasts", async () => {
    const { GET: listOrders } = await import("@/app/api/orders/route");
    const { GET: getOrder } = await import("@/app/api/orders/[id]/route");
    const { POST: uploadHandover } = await import(
      "@/app/api/driver/orders/[id]/handover-photo/route"
    );

    // >50m (~80m away) rejected
    const farRes = await uploadHandover(
      new Request(`http://localhost/api/driver/orders/${ORDER_ID}/handover-photo`, {
        method: "POST",
        headers: await authHeader(DRIVER),
        body: JSON.stringify({
          photo_data_url: TINY_JPEG_DATA_URL,
          lat: DROP_LAT + 0.00072,
          lng: DROP_LNG,
          capture_source: "LIVE_CAMERA",
        }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(farRes.status).toBe(403);
    expect((await farRes.json()).code).toBe("OUTSIDE_DELIVERY_GEOFENCE");

    // <=50m (~22m away) succeeds & triggers arrival push + broadcast WITHOUT OTP
    const nearRes = await uploadHandover(
      new Request(`http://localhost/api/driver/orders/${ORDER_ID}/handover-photo`, {
        method: "POST",
        headers: await authHeader(DRIVER),
        body: JSON.stringify({
          photo_data_url: TINY_JPEG_DATA_URL,
          lat: DROP_LAT + 0.0002,
          lng: DROP_LNG,
          capture_source: "LIVE_CAMERA",
        }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(nearRes.status).toBe(200);
    await new Promise((r) => setTimeout(r, 15));

    // Verify broadcasts NEVER contain OTP
    for (const call of mockHttpSend.mock.calls) {
      expect(JSON.stringify(call[1])).not.toContain("6429");
    }
    // Verify push notifications NEVER contain OTP
    for (const call of fetchSpy.mock.calls) {
      const bodyStr = String(call[1]?.body ?? "");
      expect(bodyStr).not.toContain("6429");
    }

    // Verify GET /api/orders & GET /api/orders/[id] strictly return delivery_otp: null
    const listRes = await listOrders(
      new Request("http://localhost/api/orders", { headers: await authHeader(CUSTOMER) })
    );
    const listJson = await listRes.json();
    expect(listJson.orders[0].delivery_otp).toBeNull();

    const detailRes = await getOrder(
      new Request(`http://localhost/api/orders/${ORDER_ID}`, {
        headers: await authHeader(CUSTOMER),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    const detailJson = await detailRes.json();
    expect(detailJson.order.delivery_otp).toBeNull();
  });

  it("Path 1 (ALL_ITEMS_CONFIRMED): single-tick confirms -> unlocks OTP -> verify-otp marks DELIVERED", async () => {
    resetDb({ handover_photo_url: "https://cdn.example/handover.jpg", driver_arrived_at: new Date().toISOString() });

    const { POST: confirmItems } = await import("@/app/api/orders/[id]/confirm-items/route");
    const { POST: verifyOtp } = await import("@/app/api/orders/[id]/verify-otp/route");
    const { GET: getOrder } = await import("@/app/api/orders/[id]/route");

    // Driver cannot verify before unlock
    const blockedRes = await verifyOtp(
      new Request(`http://localhost/api/orders/${ORDER_ID}/verify-otp`, {
        method: "POST",
        headers: await authHeader(DRIVER),
        body: JSON.stringify({ delivery_otp: "6429" }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(blockedRes.status).toBe(409);
    expect((await blockedRes.json()).code).toBe("OTP_NOT_UNLOCKED");

    // Customer ticks single checkbox -> unlocks OTP
    const confirmRes = await confirmItems(
      new Request(`http://localhost/api/orders/${ORDER_ID}/confirm-items`, {
        method: "POST",
        headers: await authHeader(CUSTOMER),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(confirmRes.status).toBe(200);
    const confirmJson = await confirmRes.json();
    expect(confirmJson.handover_mode).toBe("ALL_ITEMS_CONFIRMED");
    expect(confirmJson.delivery_otp).toBe("6429");

    // Now GET /api/orders/[id] returns OTP
    const detailRes = await getOrder(
      new Request(`http://localhost/api/orders/${ORDER_ID}`, {
        headers: await authHeader(CUSTOMER),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect((await detailRes.json()).order.delivery_otp).toBe("6429");

    // Driver submits OTP -> DELIVERED & driver earning credited
    const doneRes = await verifyOtp(
      new Request(`http://localhost/api/orders/${ORDER_ID}/verify-otp`, {
        method: "POST",
        headers: await authHeader(DRIVER),
        body: JSON.stringify({ delivery_otp: "6429" }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(doneRes.status).toBe(200);
    expect((await doneRes.json()).earned_paise).toBe(3000);
    expect(db.orders.get(ORDER_ID)?.status).toBe("DELIVERED");
    expect(db.wallet_accounts.get(DRIVER.id)?.cached_balance_paise).toBe(3000);
  });

  it("Path 2 (DOORSTEP_ISSUE_OTP): partial issue withholds OTP -> open-bag photo unlocks ISSUE OTP & refund ticket -> full driver payout", async () => {
    resetDb({ handover_photo_url: "https://cdn.example/handover.jpg", driver_arrived_at: new Date().toISOString() });

    const { POST: doorstepIssue } = await import("@/app/api/orders/[id]/doorstep-issue/route");
    const { POST: disputePhoto } = await import("@/app/api/driver/orders/[id]/dispute-photo/route");
    const { POST: verifyOtp } = await import("@/app/api/orders/[id]/verify-otp/route");
    const { GET: getOrder } = await import("@/app/api/orders/[id]/route");

    // Step 1: Customer reports 1 missing item -> OTP STILL WITHHELD
    const issueRes = await doorstepIssue(
      new Request(`http://localhost/api/orders/${ORDER_ID}/doorstep-issue`, {
        method: "POST",
        headers: await authHeader(CUSTOMER),
        body: JSON.stringify({
          action: "PARTIAL_REFUND",
          affected_item_ids: [ITEM_2_ID],
          notes: "Ghee Idli missing",
        }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(issueRes.status).toBe(200);
    expect((await issueRes.json()).delivery_otp).toBeNull();

    const prePhotoDetail = await getOrder(
      new Request(`http://localhost/api/orders/${ORDER_ID}`, {
        headers: await authHeader(CUSTOMER),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect((await prePhotoDetail.json()).order.delivery_otp).toBeNull();

    // Step 2: Driver uploads open-bag Photo 3 -> unlocks ISSUE OTP + auto-creates APPROVED refund ticket
    const photoRes = await disputePhoto(
      new Request(`http://localhost/api/driver/orders/${ORDER_ID}/dispute-photo`, {
        method: "POST",
        headers: await authHeader(DRIVER),
        body: JSON.stringify({
          photo_data_url: TINY_JPEG_DATA_URL,
          lat: DROP_LAT,
          lng: DROP_LNG,
          capture_source: "LIVE_CAMERA",
        }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(photoRes.status).toBe(200);
    const photoJson = await photoRes.json();
    expect(photoJson.otp_type).toBe("ISSUE");
    // 10500 food + round(10500*500/21000)=250 platform fee = 10750 paise
    expect(photoJson.refund_ticket.refund_amount_paise).toBe(10750);
    expect(photoJson.refund_ticket.status).toBe("APPROVED");

    // Customer now sees ISSUE OTP
    const postPhotoDetail = await getOrder(
      new Request(`http://localhost/api/orders/${ORDER_ID}`, {
        headers: await authHeader(CUSTOMER),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    const postJson = await postPhotoDetail.json();
    expect(postJson.order.delivery_otp).toBe("6429");
    expect(postJson.order.otp_type).toBe("ISSUE");

    // Driver enters OTP and closes trip with FULL payout (no deduction at doorstep)
    const doneRes = await verifyOtp(
      new Request(`http://localhost/api/orders/${ORDER_ID}/verify-otp`, {
        method: "POST",
        headers: await authHeader(DRIVER),
        body: JSON.stringify({ delivery_otp: "6429" }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(doneRes.status).toBe(200);
    expect(db.wallet_accounts.get(DRIVER.id)?.cached_balance_paise).toBe(3000);
  });

  it("Path 3 (GATE_DROP_WAIVED): waives OTP and completes using handover photo", async () => {
    resetDb({ handover_photo_url: "https://cdn.example/handover.jpg", driver_arrived_at: new Date().toISOString() });

    const { POST: waiveGateDrop } = await import("@/app/api/orders/[id]/waive-gate-drop/route");
    const { POST: verifyOtp } = await import("@/app/api/orders/[id]/verify-otp/route");

    const waiveRes = await waiveGateDrop(
      new Request(`http://localhost/api/orders/${ORDER_ID}/waive-gate-drop`, {
        method: "POST",
        headers: await authHeader(CUSTOMER),
        body: JSON.stringify({ accepted_waiver: true }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(waiveRes.status).toBe(200);
    expect((await waiveRes.json()).handover_mode).toBe("GATE_DROP_WAIVED");

    const doneRes = await verifyOtp(
      new Request(`http://localhost/api/orders/${ORDER_ID}/verify-otp`, {
        method: "POST",
        headers: await authHeader(DRIVER),
        body: JSON.stringify({ gate_drop_complete: true }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(doneRes.status).toBe(200);
    expect(db.orders.get(ORDER_ID)?.status).toBe("DELIVERED");
    expect(db.orders.get(ORDER_ID)?.handover_mode).toBe("GATE_DROP_WAIVED");
    expect(db.wallet_accounts.get(DRIVER.id)?.cached_balance_paise).toBe(3000);
  });

  it("Path 4 (ADMIN_FORCE_CLOSED): blocks escalation <3m, allows >=3m creating P1 alert, admin force-closes", async () => {
    const { POST: escalate } = await import(
      "@/app/api/driver/orders/[id]/escalate-deadlock/route"
    );
    const { POST: forceClose } = await import(
      "@/app/api/admin/orders/[id]/force-close/route"
    );

    // 1 minute elapsed -> rejected
    resetDb({
      handover_photo_url: "https://cdn.example/handover.jpg",
      driver_arrived_at: new Date(Date.now() - 60_000).toISOString(),
    });
    const tooEarly = await escalate(
      new Request(`http://localhost/api/driver/orders/${ORDER_ID}/escalate-deadlock`, {
        method: "POST",
        headers: await authHeader(DRIVER),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(tooEarly.status).toBe(409);
    expect((await tooEarly.json()).code).toBe("DEADLOCK_TIMER_ACTIVE");

    // 4 minutes elapsed -> creates Priority 1 OTP_DEADLOCK alert
    db.orders.get(ORDER_ID)!.driver_arrived_at = new Date(
      Date.now() - 4 * 60_000
    ).toISOString();
    const okEscalate = await escalate(
      new Request(`http://localhost/api/driver/orders/${ORDER_ID}/escalate-deadlock`, {
        method: "POST",
        headers: await authHeader(DRIVER),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(okEscalate.status).toBe(200);
    const escJson = await okEscalate.json();
    expect(escJson.priority).toBe(1);
    expect(escJson.escalation_desk_phone).toBe("+91 9182961467");

    // Admin force-closes order
    const fcRes = await forceClose(
      new Request(`http://localhost/api/admin/orders/${ORDER_ID}/force-close`, {
        method: "POST",
        headers: await authHeader(ADMIN),
        body: JSON.stringify({ note: "Verified doorstep photo" }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(fcRes.status).toBe(200);
    expect(db.orders.get(ORDER_ID)?.status).toBe("DELIVERED");
    expect(db.orders.get(ORDER_ID)?.handover_mode).toBe("ADMIN_FORCE_CLOSED");
    expect(db.wallet_accounts.get(DRIVER.id)?.cached_balance_paise).toBe(3000);
    const ticket = [...db.support_tickets.values()][0];
    expect(ticket?.status).toBe("FORCE_CLOSED");
  });

  it("GPS accuracy buffer: allows ~75m with 30m accuracy (limit 80m), rejects ~90m even with 100m accuracy (cap 85m)", async () => {
    const { POST: uploadHandover } = await import(
      "@/app/api/driver/orders/[id]/handover-photo/route"
    );

    // ~75m away (0.00067 deg lat), accuracy 30m -> effective limit 80m -> succeeds
    const bufferedOk = await uploadHandover(
      new Request(`http://localhost/api/driver/orders/${ORDER_ID}/handover-photo`, {
        method: "POST",
        headers: await authHeader(DRIVER),
        body: JSON.stringify({
          photo_data_url: TINY_JPEG_DATA_URL,
          lat: DROP_LAT + 0.00067,
          lng: DROP_LNG,
          accuracy_meters: 30,
          capture_source: "LIVE_CAMERA",
        }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(bufferedOk.status).toBe(200);
    const okJson = await bufferedOk.json();
    expect(okJson.handover_photo_meta.effective_limit_meters).toBe(80);
    expect(okJson.handover_photo_meta.accuracy_meters).toBe(30);
    expect(okJson.handover_photo_meta.distance_meters).toBeGreaterThan(50);

    // ~90m away (0.00081 deg lat), accuracy 100m -> capped at 85m -> rejected
    const overCap = await uploadHandover(
      new Request(`http://localhost/api/driver/orders/${ORDER_ID}/handover-photo`, {
        method: "POST",
        headers: await authHeader(DRIVER),
        body: JSON.stringify({
          photo_data_url: TINY_JPEG_DATA_URL,
          lat: DROP_LAT + 0.00081,
          lng: DROP_LNG,
          accuracy_meters: 100,
          capture_source: "LIVE_CAMERA",
        }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(overCap.status).toBe(403);
    const overJson = await overCap.json();
    expect(overJson.code).toBe("OUTSIDE_DELIVERY_GEOFENCE");
    expect(overJson.max_distance_meters).toBe(85);
  });

  it("Private storage helpers: extracts object path and refuses data URL fallback in production", async () => {
    const {
      extractEvidenceObjectPath,
      uploadEvidencePhotoWithSignedUrl,
      EvidencePhotoError,
    } = await import("@/lib/storage/evidence");

    expect(
      extractEvidenceObjectPath(
        "storage://delivery-evidence/ord-1/pickup-bill-123.jpg"
      )
    ).toBe("ord-1/pickup-bill-123.jpg");
    expect(
      extractEvidenceObjectPath(
        "https://xyz.supabase.co/storage/v1/object/public/delivery-evidence/ord-1/handover-456.jpg"
      )
    ).toBe("ord-1/handover-456.jpg");

    // In production without storage client, MUST throw explicit error instead of returning data URL
    vi.stubEnv("NODE_ENV", "production");
    await expect(
      uploadEvidencePhotoWithSignedUrl({
        orderId: ORDER_ID,
        kind: "pickup-bill",
        photoDataUrl: TINY_JPEG_DATA_URL,
      })
    ).rejects.toBeInstanceOf(EvidencePhotoError);
  });
});
