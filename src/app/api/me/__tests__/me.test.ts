import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockGetAuthenticatedUser,
  mockGetWalletSummaryForUser,
  mockIsSupabaseAdminConfigured,
  mockFrom,
} = vi.hoisted(() => ({
  mockGetAuthenticatedUser: vi.fn(),
  mockGetWalletSummaryForUser: vi.fn(),
  mockIsSupabaseAdminConfigured: vi.fn(),
  mockFrom: vi.fn(),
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
  createAdminClient: () => ({ from: mockFrom }),
}));

import { PATCH as patchMe } from "../route";

const BASE_USER = {
  id: "22222222-2222-4222-8222-222222222222",
  phone: "+919000000002",
  full_name: null,
  role: "customer" as const,
  is_active: true,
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

  it("rejects empty or 1-character full_name with 400", async () => {
    mockGetAuthenticatedUser.mockResolvedValue(BASE_USER);

    for (const full_name of ["", "   ", "A"]) {
      const res = await patchMe(
        new Request("http://localhost/api/me", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ full_name }),
        })
      );
      expect(res.status).toBe(400);
    }
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("updates full_name cleanly and returns { user, wallet }", async () => {
    mockGetAuthenticatedUser.mockResolvedValueOnce(BASE_USER);
    const updateMock = vi.fn().mockReturnValue({
      eq: () => ({
        select: () => ({
          single: () =>
            Promise.resolve({ data: { full_name: "Arjun Rao" }, error: null }),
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
    expect(json.user.full_name).toBe("Arjun Rao");
    expect(json.wallet).toEqual({
      cached_balance_paise: 0,
      held_balance_paise: 0,
    });
  });
});
