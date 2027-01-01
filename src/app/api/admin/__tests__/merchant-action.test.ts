import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as adminMerchantAction } from "@/app/api/admin/orders/[id]/merchant-action/route";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";

const ORDER_ID = "a9999999-9999-4999-8999-999999990001";
const RESTAURANT_ID = "72acf55f-d043-4977-b3e6-ed686aed6e80";
const OWNER_ID = "d3b5a654-4051-4520-af15-126ed605804d";

const mockCreditWalletAtomic = vi.fn().mockResolvedValue({ id: "led-1" });
const mockCreateOrGetRefundTicket = vi.fn().mockResolvedValue({ id: "rt-1" });
const mockBroadcastOrderEvent = vi.fn().mockResolvedValue(undefined);

vi.mock("@/lib/wallet", () => ({
  creditWalletAtomic: (...args: unknown[]) => mockCreditWalletAtomic(...args),
}));

vi.mock("@/lib/orders/refund-policy", () => ({
  createOrGetRefundTicket: (...args: unknown[]) =>
    mockCreateOrGetRefundTicket(...args),
}));

vi.mock("@/lib/orders/driver-arrival", () => ({
  broadcastOrderEvent: (...args: unknown[]) => mockBroadcastOrderEvent(...args),
}));

interface Row extends Record<string, unknown> {
  id: string;
}

const ordersMap = new Map<string, Row>();
const restaurantsMap = new Map<string, Row>();

function resetDb(orderStatus = "PAID_ESCROW", merchantReadyAt: string | null = null) {
  ordersMap.clear();
  restaurantsMap.clear();
  restaurantsMap.set(RESTAURANT_ID, {
    id: RESTAURANT_ID,
    name: "Naresh Pani Puri",
    owner_user_id: OWNER_ID,
  });
  ordersMap.set(ORDER_ID, {
    id: ORDER_ID,
    order_code: "FD-NP0001",
    customer_id: DEV_SEED_USERS.customer.id,
    restaurant_id: RESTAURANT_ID,
    status: orderStatus,
    total_paise: 12000,
    food_subtotal_paise: 10000,
    merchant_deadline_at: new Date(Date.now() + 5 * 60_000).toISOString(),
    merchant_ready_at: merchantReadyAt,
    cancel_stage: null,
  });
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const target = table === "restaurants" ? restaurantsMap : ordersMap;
      const filters: Array<(row: Row) => boolean> = [];
      let mode: "select" | "update" = "select";
      let payload: Record<string, unknown> | null = null;

      const execute = () => {
        const matched = [...target.values()].filter((r) =>
          filters.every((f) => f(r))
        );
        if (mode === "update" && payload) {
          return matched.map((r) => {
            Object.assign(r, payload);
            return { ...r };
          });
        }
        return matched.map((r) => ({ ...r }));
      };

      const q = {
        select() {
          return q;
        },
        update(data: Record<string, unknown>) {
          mode = "update";
          payload = data;
          return q;
        },
        eq(col: string, val: unknown) {
          filters.push((r) => r[col] === val);
          return q;
        },
        in(col: string, vals: unknown[]) {
          filters.push((r) => vals.includes(r[col]));
          return q;
        },
        async maybeSingle() {
          return { data: execute()[0] ?? null, error: null };
        },
      };
      return q;
    },
  }),
}));

async function authHeaders(user: typeof DEV_SEED_USERS.admin) {
  const token = await signDevSessionToken(user);
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}

describe("POST /api/admin/orders/[id]/merchant-action", () => {
  beforeEach(() => {
    resetDb();
    vi.clearAllMocks();
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("DEV_AUTH_SECRET", "admin-merchant-override-secret-123456");
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("rejects unauthenticated requests with 401", async () => {
    const res = await adminMerchantAction(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/orders/${ORDER_ID}/merchant-action`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "accept" }),
        }
      ),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(res.status).toBe(401);
  });

  it("rejects non-admin roles (customer, driver, merchant) with 403", async () => {
    for (const user of [
      DEV_SEED_USERS.customer,
      DEV_SEED_USERS.driver,
      DEV_SEED_USERS.merchant,
    ]) {
      const res = await adminMerchantAction(
        new Request(
          `https://food-direct-rosy.vercel.app/api/admin/orders/${ORDER_ID}/merchant-action`,
          {
            method: "POST",
            headers: await authHeaders(user),
            body: JSON.stringify({ action: "accept" }),
          }
        ),
        { params: Promise.resolve({ id: ORDER_ID }) }
      );
      expect(res.status).toBe(403);
    }
  });

  it("accepts a PAID_ESCROW order with audit metadata and without altering owner_user_id", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    const res = await adminMerchantAction(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/orders/${ORDER_ID}/merchant-action`,
        {
          method: "POST",
          headers: await authHeaders({
            ...DEV_SEED_USERS.admin,
            admin_role: "SUPER_ADMIN",
          }),
          body: JSON.stringify({ action: "accept", prep_mins: 15 }),
        }
      ),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      order: { status: string };
      audit: {
        acted_by_admin_id: string;
        on_behalf_of_restaurant_id: string;
        action: string;
        prep_mins: number | null;
      };
    };
    expect(json.order.status).toBe("CONFIRMED");
    expect(json.audit).toEqual({
      acted_by_admin_id: DEV_SEED_USERS.admin.id,
      on_behalf_of_restaurant_id: RESTAURANT_ID,
      action: "accept",
      prep_mins: 15,
    });
    expect(restaurantsMap.get(RESTAURANT_ID)?.owner_user_id).toBe(OWNER_ID);
    expect(infoSpy).toHaveBeenCalledWith(
      "[FoodDirect][AdminMerchantOverride]",
      expect.objectContaining({
        acted_by_admin_id: DEV_SEED_USERS.admin.id,
        on_behalf_of_restaurant_id: RESTAURANT_ID,
        action: "accept",
      })
    );
  });

  it("rejects a PAID_ESCROW order and triggers standard wallet refund + refund ticket", async () => {
    const res = await adminMerchantAction(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/orders/${ORDER_ID}/merchant-action`,
        {
          method: "POST",
          headers: await authHeaders({
            ...DEV_SEED_USERS.admin,
            admin_role: "SUPER_ADMIN",
          }),
          body: JSON.stringify({
            action: "reject",
            reject_reason: "Sold out for evening",
          }),
        }
      ),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      order: { status: string; cancel_stage: string };
      refunded_paise: number;
      audit: { action: string; reject_reason: string | null };
    };
    expect(json.order.status).toBe("CANCELLED_FREE");
    expect(json.order.cancel_stage).toBe("MERCHANT_OUT_OF_STOCK");
    expect(json.refunded_paise).toBe(12000);
    expect(json.audit.action).toBe("reject");
    expect(mockCreditWalletAtomic).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: DEV_SEED_USERS.customer.id,
        amountPaise: 12000,
        entryType: "CREDIT",
        idempotencyKey: `refund_free_${ORDER_ID}`,
      })
    );
    expect(mockCreateOrGetRefundTicket).toHaveBeenCalledTimes(1);
  });

  it("marks eligible orders ready idempotently", async () => {
    resetDb("DRIVER_ASSIGNED", null);
    const first = await adminMerchantAction(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/orders/${ORDER_ID}/merchant-action`,
        {
          method: "POST",
          headers: await authHeaders({
            ...DEV_SEED_USERS.admin,
            admin_role: "SUPER_ADMIN",
          }),
          body: JSON.stringify({ action: "mark_ready" }),
        }
      ),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(first.status).toBe(200);
    const firstJson = (await first.json()) as {
      already_ready: boolean;
      order: { merchant_ready_at: string };
    };
    expect(firstJson.already_ready).toBe(false);
    expect(firstJson.order.merchant_ready_at).toBeTruthy();

    const second = await adminMerchantAction(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/orders/${ORDER_ID}/merchant-action`,
        {
          method: "POST",
          headers: await authHeaders({
            ...DEV_SEED_USERS.admin,
            admin_role: "SUPER_ADMIN",
          }),
          body: JSON.stringify({ action: "mark_ready" }),
        }
      ),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(second.status).toBe(200);
    const secondJson = (await second.json()) as { already_ready: boolean };
    expect(secondJson.already_ready).toBe(true);
  });

  it("rejects invalid transitions with 409 and invalid action body with 400", async () => {
    resetDb("DELIVERED");
    const badAccept = await adminMerchantAction(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/orders/${ORDER_ID}/merchant-action`,
        {
          method: "POST",
          headers: await authHeaders({
            ...DEV_SEED_USERS.admin,
            admin_role: "SUPER_ADMIN",
          }),
          body: JSON.stringify({ action: "accept" }),
        }
      ),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(badAccept.status).toBe(409);

    resetDb("PAID_ESCROW");
    const badReady = await adminMerchantAction(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/orders/${ORDER_ID}/merchant-action`,
        {
          method: "POST",
          headers: await authHeaders({
            ...DEV_SEED_USERS.admin,
            admin_role: "SUPER_ADMIN",
          }),
          body: JSON.stringify({ action: "mark_ready" }),
        }
      ),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(badReady.status).toBe(409);

    resetDb("OUT_FOR_DELIVERY");
    const badReject = await adminMerchantAction(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/orders/${ORDER_ID}/merchant-action`,
        {
          method: "POST",
          headers: await authHeaders({
            ...DEV_SEED_USERS.admin,
            admin_role: "SUPER_ADMIN",
          }),
          body: JSON.stringify({ action: "reject" }),
        }
      ),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(badReject.status).toBe(409);

    const badBody = await adminMerchantAction(
      new Request(
        `https://food-direct-rosy.vercel.app/api/admin/orders/${ORDER_ID}/merchant-action`,
        {
          method: "POST",
          headers: await authHeaders({
            ...DEV_SEED_USERS.admin,
            admin_role: "SUPER_ADMIN",
          }),
          body: JSON.stringify({ action: "delete_everything" }),
        }
      ),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );
    expect(badBody.status).toBe(400);
  });
});
