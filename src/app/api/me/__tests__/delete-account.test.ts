import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockGetAuthenticatedUser,
  mockIsSupabaseAdminConfigured,
  mockFrom,
  mockDeleteUser,
} = vi.hoisted(() => ({
  mockGetAuthenticatedUser: vi.fn(),
  mockIsSupabaseAdminConfigured: vi.fn(),
  mockFrom: vi.fn(),
  mockDeleteUser: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  getAuthenticatedUser: mockGetAuthenticatedUser,
  isSupabaseAdminConfigured: mockIsSupabaseAdminConfigured,
  authErrorResponse: (err: unknown) =>
    new Response(
      JSON.stringify({
        error: err instanceof Error ? err.message : "Auth error",
      }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    ),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: mockFrom,
    auth: {
      admin: {
        deleteUser: mockDeleteUser,
      },
    },
  }),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { signOut: vi.fn().mockResolvedValue({ error: null }) },
  }),
}));

import { POST as deleteAccountPost } from "../delete-account/route";
import { DELETE as deleteMe } from "../route";

const BASE_USER = {
  id: "33333333-3333-4333-8333-333333333333",
  phone: "+919000000003",
  full_name: "Priya Rao",
  role: "customer" as const,
  is_active: true,
  phone_verified: true,
  phone_verified_at: "2026-12-20T10:00:00.000Z",
  source: "supabase" as const,
};

function setupMockDb(opts?: {
  activeOrders?: Array<{ id: string; order_code: string; status: string }>;
  heldBalancePaise?: number;
}) {
  const userUpdateSpy = vi.fn();
  const challengesDeleteSpy = vi.fn();
  const pushTokensDeleteSpy = vi.fn();
  const driverUpdateSpy = vi.fn();

  mockFrom.mockImplementation((table: string) => {
    if (table === "orders") {
      return {
        select: () => ({
          or: () => ({
            in: () => ({
              limit: () =>
                Promise.resolve({ data: opts?.activeOrders ?? [], error: null }),
            }),
          }),
        }),
      };
    }
    if (table === "wallet_accounts") {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: () =>
              Promise.resolve({
                data: { held_balance_paise: opts?.heldBalancePaise ?? 0 },
                error: null,
              }),
          }),
        }),
      };
    }
    if (table === "users") {
      return {
        update: (payload: Record<string, unknown>) => {
          userUpdateSpy(payload);
          return {
            eq: () => Promise.resolve({ error: null }),
          };
        },
      };
    }
    if (table === "phone_verification_challenges") {
      return {
        delete: () => {
          challengesDeleteSpy();
          return { eq: () => Promise.resolve({ error: null }) };
        },
      };
    }
    if (table === "user_push_tokens") {
      return {
        delete: () => {
          pushTokensDeleteSpy();
          return { eq: () => Promise.resolve({ error: null }) };
        },
      };
    }
    if (table === "driver_profiles") {
      return {
        update: (payload: Record<string, unknown>) => {
          driverUpdateSpy(payload);
          return { eq: () => Promise.resolve({ error: null }) };
        },
      };
    }
    throw new Error(`Unexpected table: ${table}`);
  });

  return {
    userUpdateSpy,
    challengesDeleteSpy,
    pushTokensDeleteSpy,
    driverUpdateSpy,
  };
}

describe("Account deletion (POST /api/me/delete-account & DELETE /api/me)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsSupabaseAdminConfigured.mockReturnValue(true);
    mockDeleteUser.mockResolvedValue({ data: {}, error: null });
  });

  it("rejects unauthenticated requests with 401", async () => {
    mockGetAuthenticatedUser.mockResolvedValueOnce(null);
    const res = await deleteAccountPost(
      new Request("http://localhost/api/me/delete-account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      })
    );
    expect(res.status).toBe(401);
    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockDeleteUser).not.toHaveBeenCalled();
  });

  it("rejects missing body or { confirm: false } with 400 VALIDATION_ERROR", async () => {
    mockGetAuthenticatedUser.mockResolvedValue(BASE_USER);

    const noBodyRes = await deleteAccountPost(
      new Request("http://localhost/api/me/delete-account", {
        method: "POST",
      })
    );
    expect(noBodyRes.status).toBe(400);
    expect((await noBodyRes.json()).code).toBe("VALIDATION_ERROR");

    const falseRes = await deleteMe(
      new Request("http://localhost/api/me", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: false }),
      })
    );
    expect(falseRes.status).toBe(400);
    expect((await falseRes.json()).code).toBe("VALIDATION_ERROR");

    const emptyObjRes = await deleteAccountPost(
      new Request("http://localhost/api/me/delete-account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
    );
    expect(emptyObjRes.status).toBe(400);
    expect((await emptyObjRes.json()).code).toBe("VALIDATION_ERROR");

    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockDeleteUser).not.toHaveBeenCalled();
  });

  it("blocks deletion with 409 when user has an active order", async () => {
    mockGetAuthenticatedUser.mockResolvedValueOnce(BASE_USER);
    const spies = setupMockDb({
      activeOrders: [{ id: "ord-1", order_code: "FD-ACTIVE", status: "OUT_FOR_DELIVERY" }],
    });

    const res = await deleteAccountPost(
      new Request("http://localhost/api/me/delete-account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      })
    );
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("ACTIVE_ORDER_EXISTS");
    expect(spies.userUpdateSpy).not.toHaveBeenCalled();
    expect(mockDeleteUser).not.toHaveBeenCalled();
  });

  it("anonymizes user PII, cleans ephemeral rows, deletes Auth user, and returns retention summary", async () => {
    mockGetAuthenticatedUser.mockResolvedValueOnce(BASE_USER);
    const spies = setupMockDb();

    const res = await deleteAccountPost(
      new Request("http://localhost/api/me/delete-account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.deleted).toBe(true);
    expect(Array.isArray(json.deleted_data)).toBe(true);
    expect(Array.isArray(json.retained_data)).toBe(true);
    expect(spies.userUpdateSpy).toHaveBeenCalledWith({
      phone: `deleted:${BASE_USER.id}`,
      full_name: "Deleted User",
      is_active: false,
      phone_verified: false,
      phone_verified_at: null,
    });
    expect(spies.challengesDeleteSpy).toHaveBeenCalledTimes(1);
    expect(spies.pushTokensDeleteSpy).toHaveBeenCalledTimes(1);
    expect(spies.driverUpdateSpy).toHaveBeenCalledWith({
      is_online: false,
      current_lat: null,
      current_lng: null,
      current_heading: null,
    });
    expect(mockDeleteUser).toHaveBeenCalledWith(BASE_USER.id);
  });
});
