import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockGetAuthenticatedUser,
  mockGetWalletSummaryForUser,
  mockIsSupabaseAdminConfigured,
  mockFrom,
  mockGetUserById,
  mockUpdateUserById,
} = vi.hoisted(() => ({
  mockGetAuthenticatedUser: vi.fn(),
  mockGetWalletSummaryForUser: vi.fn(),
  mockIsSupabaseAdminConfigured: vi.fn(),
  mockFrom: vi.fn(),
  mockGetUserById: vi.fn(),
  mockUpdateUserById: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  getAuthenticatedUser: mockGetAuthenticatedUser,
  getWalletSummaryForUser: mockGetWalletSummaryForUser,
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
        getUserById: mockGetUserById,
        updateUserById: mockUpdateUserById,
      },
    },
  }),
}));

import { PATCH as patchMe } from "../route";

const BASE_USER = {
  id: "22222222-2222-4222-8222-222222222222",
  phone: "+919000000002",
  full_name: null,
  role: "customer" as const,
  is_active: true,
  phone_verified: true,
  phone_verified_at: "2026-12-20T10:00:00.000Z",
  source: "supabase" as const,
};

describe("PATCH /api/me", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetWalletSummaryForUser.mockResolvedValue({
      cached_balance_paise: 0,
      held_balance_paise: 0,
    });
    mockIsSupabaseAdminConfigured.mockReturnValue(true);
    mockGetUserById.mockResolvedValue({
      data: { user: { user_metadata: { avatar_url: "https://example.com/a.png" } } },
      error: null,
    });
    mockUpdateUserById.mockResolvedValue({ data: {}, error: null });
  });

  it("rejects unauthenticated callers with 401", async () => {
    mockGetAuthenticatedUser.mockResolvedValueOnce(null);

    const res = await patchMe(
      new Request("http://localhost/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ full_name: "Arjun Rao" }),
      })
    );
    expect(res.status).toBe(401);
  });

  it("rejects empty, 1-char, or overly long full_name with 400 VALIDATION_ERROR", async () => {
    mockGetAuthenticatedUser.mockResolvedValue(BASE_USER);

    for (const full_name of ["", "   ", "A", "A".repeat(81)]) {
      const res = await patchMe(
        new Request("http://localhost/api/me", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ full_name }),
        })
      );
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.code).toBe("VALIDATION_ERROR");
    }
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("rejects attempts to mutate phone number, verification flags, or role without touching DB", async () => {
    mockGetAuthenticatedUser.mockResolvedValue(BASE_USER);

    const phoneAttempts = [
      { full_name: "Arjun Rao", phone: "+919999999999" },
      { phone: "+919999999999" },
      { full_name: "Arjun Rao", phone_number: "+919999999999" },
      { full_name: "Arjun Rao", phone_verified: false },
      { full_name: "Arjun Rao", phone_verified_at: null },
      { full_name: "Arjun Rao", verified: false },
    ];

    for (const body of phoneAttempts) {
      const res = await patchMe(
        new Request("http://localhost/api/me", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
      );
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.code).toBe("PHONE_IMMUTABLE");
    }

    const roleRes = await patchMe(
      new Request("http://localhost/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ full_name: "Arjun Rao", role: "admin" }),
      })
    );
    expect(roleRes.status).toBe(400);
    expect((await roleRes.json()).code).toBe("FORBIDDEN_FIELD");

    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockUpdateUserById).not.toHaveBeenCalled();
  });

  it("updates full_name cleanly, syncs auth metadata, and preserves verified phone", async () => {
    mockGetAuthenticatedUser.mockResolvedValueOnce(BASE_USER);
    const updateMock = vi.fn().mockReturnValue({
      eq: () => ({
        select: () => ({
          single: () =>
            Promise.resolve({
              data: {
                id: BASE_USER.id,
                phone: BASE_USER.phone,
                full_name: "Arjun Rao",
                role: "customer",
                is_active: true,
                phone_verified: true,
                phone_verified_at: BASE_USER.phone_verified_at,
              },
              error: null,
            }),
        }),
      }),
    });
    mockFrom.mockReturnValue({ update: updateMock });

    const res = await patchMe(
      new Request("http://localhost/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ full_name: "  Arjun Rao  " }),
      })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(updateMock).toHaveBeenCalledWith({ full_name: "Arjun Rao" });
    expect(mockUpdateUserById).toHaveBeenCalledWith(BASE_USER.id, {
      user_metadata: {
        avatar_url: "https://example.com/a.png",
        full_name: "Arjun Rao",
        name: "Arjun Rao",
      },
    });
    expect(json.user.full_name).toBe("Arjun Rao");
    expect(json.user.phone).toBe("+919000000002");
    expect(json.user.phone_verified).toBe(true);
    expect(json.user.phone_verified_at).toBe(BASE_USER.phone_verified_at);
    expect(json.wallet).toEqual({
      cached_balance_paise: 0,
      held_balance_paise: 0,
    });
  });
});
