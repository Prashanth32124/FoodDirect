import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GET as getRestaurants,
  POST as createRestaurant,
} from "@/app/api/admin/restaurants/route";
import {
  GET as getRestaurantById,
  PATCH as patchRestaurantById,
} from "@/app/api/admin/restaurants/[id]/route";
import { GET as getRestaurantQr } from "@/app/api/admin/restaurants/[id]/qr/route";
import {
  DELETE as deleteMenuItem,
  PATCH as patchMenuItem,
} from "@/app/api/admin/menu/[itemId]/route";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";

const VALID_ID = "a1111111-1111-4111-8111-111111111101";

describe("admin API route authorization and UUID validation", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("DEV_AUTH_SECRET", "unit-test-dev-secret-1234567890");
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("blocks unauthenticated requests with 401 across admin routes", async () => {
    const resList = await getRestaurants(
      new Request("http://localhost:3000/api/admin/restaurants")
    );
    expect(resList.status).toBe(401);

    const resCreate = await createRestaurant(
      new Request("http://localhost:3000/api/admin/restaurants", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Test" }),
      })
    );
    expect(resCreate.status).toBe(401);

    const resQr = await getRestaurantQr(
      new Request(`http://localhost:3000/api/admin/restaurants/${VALID_ID}/qr`),
      { params: Promise.resolve({ id: VALID_ID }) }
    );
    expect(resQr.status).toBe(401);
  });

  it("blocks customer, driver, and merchant roles with 403", async () => {
    for (const role of ["customer", "driver", "merchant"] as const) {
      const token = await signDevSessionToken(DEV_SEED_USERS[role]);
      const headers = { Authorization: `Bearer ${token}` };

      const listRes = await getRestaurants(
        new Request("http://localhost:3000/api/admin/restaurants", { headers })
      );
      expect(listRes.status).toBe(403);

      const postRes = await createRestaurant(
        new Request("http://localhost:3000/api/admin/restaurants", {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({}),
        })
      );
      expect(postRes.status).toBe(403);

      const qrRes = await getRestaurantQr(
        new Request(`http://localhost:3000/api/admin/restaurants/${VALID_ID}/qr`, {
          headers,
        }),
        { params: Promise.resolve({ id: VALID_ID }) }
      );
      expect(qrRes.status).toBe(403);
    }
  });

  it("returns HTTP 400 for invalid UUID params on dynamic routes (Safeguard #2)", async () => {
    const adminToken = await signDevSessionToken(DEV_SEED_USERS.admin);
    const headers = { Authorization: `Bearer ${adminToken}` };

    const getRes = await getRestaurantById(
      new Request("http://localhost:3000/api/admin/restaurants/not-a-uuid", {
        headers,
      }),
      { params: Promise.resolve({ id: "not-a-uuid" }) }
    );
    expect(getRes.status).toBe(400);

    const patchRes = await patchRestaurantById(
      new Request("http://localhost:3000/api/admin/restaurants/bad-id", {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ is_open: false }),
      }),
      { params: Promise.resolve({ id: "bad-id" }) }
    );
    expect(patchRes.status).toBe(400);

    const qrRes = await getRestaurantQr(
      new Request("http://localhost:3000/api/admin/restaurants/invalid/qr", {
        headers,
      }),
      { params: Promise.resolve({ id: "invalid" }) }
    );
    expect(qrRes.status).toBe(400);

    const patchMenuRes = await patchMenuItem(
      new Request("http://localhost:3000/api/admin/menu/invalid", {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ is_available: false }),
      }),
      { params: Promise.resolve({ itemId: "invalid" }) }
    );
    expect(patchMenuRes.status).toBe(400);

    const delMenuRes = await deleteMenuItem(
      new Request("http://localhost:3000/api/admin/menu/invalid", {
        method: "DELETE",
        headers,
      }),
      { params: Promise.resolve({ itemId: "invalid" }) }
    );
    expect(delMenuRes.status).toBe(400);
  });
});
