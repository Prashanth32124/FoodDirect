import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildPhoneLookupCandidates,
  getPortalLabelForRole,
  getPortalPathForRole,
  normalizeCanonicalPhone,
} from "@/lib/phone";

interface MockUserRow {
  id: string;
  phone: string;
  full_name: string | null;
  role: "admin" | "customer" | "driver" | "merchant";
  is_active: boolean;
}

const seededUsers: MockUserRow[] = [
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
    full_name: "Pilot Kitchen Owner",
    role: "merchant",
    is_active: true,
  },
];

let mockAuthUser: { id: string; phone?: string; email?: string } | null = null;
let mockUsersTable: MockUserRow[] = [];

const walletUpsertMock = vi.fn().mockResolvedValue({ error: null });

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: mockAuthUser },
        error: mockAuthUser ? null : new Error("Invalid token"),
      })),
    },
    from: (table: string) => {
      if (table === "wallet_accounts") {
        return {
          upsert: walletUpsertMock,
        };
      }
      if (table === "users") {
        return {
          select: () => ({
            in: (col: string, values: string[]) => {
              const matches = mockUsersTable.filter((row) =>
                values.includes(String(row[col as keyof MockUserRow]))
              );
              return Promise.resolve({ data: matches, error: null });
            },
            eq: (col: string, value: string) => ({
              maybeSingle: () => {
                const match =
                  mockUsersTable.find(
                    (row) => String(row[col as keyof MockUserRow]) === value
                  ) ?? null;
                return Promise.resolve({ data: match, error: null });
              },
            }),
          }),
          upsert: (payload: MockUserRow) => {
            mockUsersTable.push(payload);
            return {
              select: () => ({
                single: () => Promise.resolve({ data: payload, error: null }),
              }),
            };
          },
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  }),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(),
}));

import { AuthError, getAuthenticatedUser, pickAuthoritativeProfile } from "@/lib/auth";
import { GET as getMe } from "@/app/api/me/route";

describe("phone helpers", () => {
  it("builds deduplicated lookup candidates across 10-digit, 91, and +91 formats", () => {
    for (const raw of ["9000000004", "919000000004", "+919000000004"]) {
      const candidates = buildPhoneLookupCandidates(raw);
      expect(candidates).toContain("+919000000004");
      expect(candidates).toContain("919000000004");
      expect(candidates).toContain("9000000004");
      expect(new Set(candidates).size).toBe(candidates.length);
    }
  });

  it("normalizes Indian phone formats to canonical +91 E.164", () => {
    expect(normalizeCanonicalPhone("9000000004")).toBe("+919000000004");
    expect(normalizeCanonicalPhone("919000000004")).toBe("+919000000004");
    expect(normalizeCanonicalPhone("+919000000004")).toBe("+919000000004");
  });

  it("maps roles to their dedicated portals", () => {
    expect(getPortalPathForRole("admin")).toBe("/admin");
    expect(getPortalPathForRole("merchant")).toBe("/merchant");
    expect(getPortalPathForRole("driver")).toBe("/driver");
    expect(getPortalPathForRole("customer")).toBe("/app");
    expect(getPortalLabelForRole("merchant")).toContain("Partner");
    expect(getPortalLabelForRole("driver")).toContain("Rider");
  });
});

describe("getAuthenticatedUser phone-first profile sync", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
    process.env.NEXT_PUBLIC_DEV_AUTH_BYPASS = "false";
    mockUsersTable = [...seededUsers];
    mockAuthUser = null;
    walletUpsertMock.mockClear();
  });

  it("resolves Supabase Phone OTP 919000000004 to canonical seeded merchant", async () => {
    mockAuthUser = {
      id: "35464906-84bf-4c9e-b60a-16a75e1c392c",
      phone: "919000000004",
    };
    const req = new Request("http://localhost/api/me", {
      headers: { authorization: "Bearer valid-supabase-jwt" },
    });

    const user = await getAuthenticatedUser(req);
    expect(user).not.toBeNull();
    expect(user?.id).toBe("44444444-4444-4444-8444-444444444444");
    expect(user?.role).toBe("merchant");
    expect(user?.phone).toBe("+919000000004");
    expect(mockUsersTable).toHaveLength(4);
    expect(walletUpsertMock).toHaveBeenCalledWith(
      { user_id: "44444444-4444-4444-8444-444444444444" },
      { onConflict: "user_id", ignoreDuplicates: true }
    );
  });

  it("resolves Supabase Phone OTP 919000000003 to canonical seeded driver", async () => {
    mockAuthUser = {
      id: "6b528ae3-b080-4cde-9747-9a1ca6c7656e",
      phone: "919000000003",
    };
    const req = new Request("http://localhost/api/me", {
      headers: { authorization: "Bearer valid-supabase-jwt" },
    });

    const user = await getAuthenticatedUser(req);
    expect(user?.id).toBe("33333333-3333-4333-8333-333333333333");
    expect(user?.role).toBe("driver");
    expect(mockUsersTable).toHaveLength(4);
  });

  it("prefers higher-privilege canonical row if a duplicate customer row exists", async () => {
    mockUsersTable.push({
      id: "dup-merchant-customer",
      phone: "919000000004",
      full_name: null,
      role: "customer",
      is_active: true,
    });
    mockAuthUser = {
      id: "dup-merchant-customer",
      phone: "919000000004",
    };
    const req = new Request("http://localhost/api/me", {
      headers: { authorization: "Bearer valid-supabase-jwt" },
    });

    const user = await getAuthenticatedUser(req);
    expect(user?.id).toBe("44444444-4444-4444-8444-444444444444");
    expect(user?.role).toBe("merchant");
  });

  it("provisions brand-new unknown phones as canonical +91 customer", async () => {
    mockAuthUser = {
      id: "new-user-uuid",
      phone: "919876543210",
    };
    const req = new Request("http://localhost/api/me", {
      headers: { authorization: "Bearer valid-supabase-jwt" },
    });

    const user = await getAuthenticatedUser(req);
    expect(user?.id).toBe("new-user-uuid");
    expect(user?.phone).toBe("+919876543210");
    expect(user?.role).toBe("customer");
  });

  it("blocks deactivated users (is_active=false) with 403 ACCOUNT_DISABLED on getAuthenticatedUser and GET /api/me", async () => {
    mockUsersTable = seededUsers.map((u) =>
      u.id === "22222222-2222-4222-8222-222222222222"
        ? { ...u, is_active: false }
        : u
    );
    mockAuthUser = {
      id: "some-auth-uuid",
      phone: "919000000002",
    };
    const req = new Request("http://localhost/api/me", {
      headers: { authorization: "Bearer valid-supabase-jwt" },
    });

    await expect(getAuthenticatedUser(req)).rejects.toMatchObject({
      name: AuthError.name,
      status: 403,
      code: "ACCOUNT_DISABLED",
    });

    const res = await getMe(req);
    expect(res.status).toBe(403);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("ACCOUNT_DISABLED");
  });

  it("prefers an active profile over an inactive higher-role duplicate row", () => {
    const picked = pickAuthoritativeProfile([
      {
        id: "inactive-admin",
        phone: "+919000000009",
        full_name: "Disabled Admin",
        role: "admin",
        is_active: false,
      },
      {
        id: "active-customer",
        phone: "+919000000009",
        full_name: "Active Customer",
        role: "customer",
        is_active: true,
      },
    ]);
    expect(picked?.id).toBe("active-customer");
    expect(picked?.is_active).toBe(true);
  });
});
