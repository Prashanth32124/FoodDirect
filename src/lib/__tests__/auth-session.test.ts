import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockCookiesGet, mockGetUser, mockAdminFrom, mockRedirect } = vi.hoisted(
  () => ({
    mockCookiesGet: vi.fn(),
    mockGetUser: vi.fn(),
    mockAdminFrom: vi.fn(),
    mockRedirect: vi.fn((url: string) => {
      const err = new Error(`NEXT_REDIRECT:${url}`);
      (err as Error & { url: string }).url = url;
      throw err;
    }),
  })
);

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: mockCookiesGet,
    getAll: () => [],
  }),
}));

vi.mock("next/navigation", () => ({
  redirect: mockRedirect,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: mockGetUser,
    },
  }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: mockAdminFrom,
  }),
}));

import { getServerSessionUser, requireServerPageRole } from "@/lib/server-auth";

type DbUserRow = {
  id: string;
  phone: string;
  full_name: string | null;
  role: "admin" | "merchant" | "driver" | "customer";
  is_active: boolean;
  phone_verified?: boolean;
  phone_verified_at?: string | null;
};

function createFakeAdminDb(initialUsers: DbUserRow[]) {
  const users = [...initialUsers];
  const wallets = new Set<string>();

  mockAdminFrom.mockImplementation((table: string) => {
    if (table === "users") {
      return {
        select: () => ({
          in: (_col: string, candidates: string[]) =>
            Promise.resolve({
              data: users.filter((u) => candidates.includes(u.phone)),
              error: null,
            }),
          eq: (_col: string, value: string) => ({
            maybeSingle: () =>
              Promise.resolve({
                data: users.find((u) => u.id === value) ?? null,
                error: null,
              }),
          }),
        }),
        upsert: (payload: DbUserRow) => ({
          select: () => ({
            single: () => {
              const existingIdx = users.findIndex((u) => u.id === payload.id);
              if (existingIdx >= 0) {
                users[existingIdx] = { ...users[existingIdx], ...payload };
              } else {
                users.push(payload);
              }
              return Promise.resolve({ data: payload, error: null });
            },
          }),
        }),
      };
    }

    if (table === "wallet_accounts") {
      return {
        upsert: (payload: { user_id: string }) => {
          wallets.add(payload.user_id);
          return Promise.resolve({ data: payload, error: null });
        },
      };
    }

    throw new Error(`Unexpected table: ${table}`);
  });

  return { users, wallets };
}

describe("getServerSessionUser & requireServerPageRole", () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const prevService = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const prevDevBypass = process.env.NEXT_PUBLIC_DEV_AUTH_BYPASS;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
    process.env.NEXT_PUBLIC_DEV_AUTH_BYPASS = "false";
    mockCookiesGet.mockReturnValue(undefined);
  });

  afterEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevAnon;
    process.env.SUPABASE_SERVICE_ROLE_KEY = prevService;
    process.env.NEXT_PUBLIC_DEV_AUTH_BYPASS = prevDevBypass;
  });

  it("resolves seeded admin/driver/merchant/customer accounts when auth UUID differs from public.users.id", async () => {
    const seeded: DbUserRow[] = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        phone: "+919000000001",
        full_name: "Food Direct Admin",
        role: "admin",
        is_active: true,
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        phone: "+919000000002",
        full_name: "Pilot Customer",
        role: "customer",
        is_active: true,
      },
      {
        id: "33333333-3333-4333-8333-333333333333",
        phone: "+919000000003",
        full_name: "Pilot Rider",
        role: "driver",
        is_active: true,
      },
      {
        id: "44444444-4444-4444-8444-444444444444",
        phone: "+919000000004",
        full_name: "Kitchen Owner",
        role: "merchant",
        is_active: true,
      },
    ];
    const { wallets } = createFakeAdminDb(seeded);

    for (const expected of seeded) {
      mockGetUser.mockResolvedValueOnce({
        data: {
          user: {
            id: `auth-uuid-for-${expected.role}`,
            phone: expected.phone.replace(/^\+/, ""), // e.g. "919000000001"
          },
        },
        error: null,
      });

      const resolved = await getServerSessionUser();
      expect(resolved).toEqual({
        id: expected.id,
        phone: expected.phone,
        email: null,
        full_name: expected.full_name,
        role: expected.role,
        is_active: true,
        phone_verified: false,
        phone_verified_at: null,
        can_use_customer: true,
        driver_status: "NOT_APPLIED",
        driver_rejection_reason: null,
        merchant_status: "NOT_APPLIED",
        merchant_rejection_reason: null,
        admin_role: expected.role === "admin" ? "ADMIN" : null,
        source: "supabase",
      });
      // Existing users skip redundant wallet_accounts write UPSERT on every read
      expect(wallets.has(expected.id)).toBe(false);
    }
  });

  it("auto-provisions a brand-new Supabase Phone OTP user as customer + wallet_accounts", async () => {
    const { users, wallets } = createFakeAdminDb([]);
    const newAuthId = "99999999-9999-4999-8999-999999999999";

    mockGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: newAuthId,
          phone: "919876543210",
        },
      },
      error: null,
    });

    const resolved = await getServerSessionUser();
    expect(resolved).toMatchObject({
      id: newAuthId,
      phone: "+919876543210",
      full_name: null,
      role: "customer",
      is_active: true,
      phone_verified: true,
      source: "supabase",
    });
    expect(resolved?.phone_verified_at).toBeTruthy();
    expect(users).toHaveLength(1);
    expect(wallets.has(newAuthId)).toBe(true);
  });

  it("auto-provisions a brand-new Google OAuth user (email only) as unverified customer", async () => {
    const { users, wallets } = createFakeAdminDb([]);
    const googleAuthId = "88888888-8888-4888-8888-888888888888";

    mockGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: googleAuthId,
          email: "arjun.rao@gmail.com",
          user_metadata: { full_name: "Arjun Rao" },
        },
      },
      error: null,
    });

    const resolved = await getServerSessionUser();
    expect(resolved).toEqual({
      id: googleAuthId,
      phone: "arjun.rao@gmail.com",
      email: null,
      full_name: "Arjun Rao",
      role: "customer",
      is_active: true,
      phone_verified: false,
      phone_verified_at: null,
      can_use_customer: true,
      driver_status: "NOT_APPLIED",
      driver_rejection_reason: null,
      merchant_status: "NOT_APPLIED",
      merchant_rejection_reason: null,
      admin_role: null,
      source: "supabase",
    });
    expect(users).toHaveLength(1);
    expect(wallets.has(googleAuthId)).toBe(true);
  });

  it("returns null when unauthenticated and blocks disabled accounts in requireServerPageRole", async () => {
    createFakeAdminDb([
      {
        id: "77777777-7777-4777-8777-777777777777",
        phone: "+919000000099",
        full_name: "Disabled Admin",
        role: "admin",
        is_active: false,
      },
    ]);

    mockGetUser.mockResolvedValueOnce({
      data: { user: null },
      error: null,
    });
    expect(await getServerSessionUser()).toBeNull();

    mockGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: "auth-disabled-admin",
          phone: "919000000099",
        },
      },
      error: null,
    });
    const disabledUser = await getServerSessionUser();
    expect(disabledUser?.is_active).toBe(false);

    mockGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: "auth-disabled-admin",
          phone: "919000000099",
        },
      },
      error: null,
    });
    await expect(requireServerPageRole(["admin"], "/admin")).rejects.toThrow(
      "NEXT_REDIRECT:/login?error=account_disabled&next=%2Fadmin"
    );
  });
});
