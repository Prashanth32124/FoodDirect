import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockExchangeCodeForSession,
  mockGetUser,
  mockSignOut,
  mockEnsureProfile,
  mockIsAdminConfigured,
  capturedCookieSetter,
} = vi.hoisted(() => ({
  mockExchangeCodeForSession: vi.fn(),
  mockGetUser: vi.fn(),
  mockSignOut: vi.fn(),
  mockEnsureProfile: vi.fn(),
  mockIsAdminConfigured: vi.fn(),
  capturedCookieSetter: {
    fn: null as
      | null
      | ((
          cookies: Array<{
            name: string;
            value: string;
            options?: Record<string, unknown>;
          }>
        ) => void),
  },
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    opts: {
      cookies: {
        setAll: (
          cookies: Array<{
            name: string;
            value: string;
            options?: Record<string, unknown>;
          }>
        ) => void;
      };
    }
  ) => {
    capturedCookieSetter.fn = opts.cookies.setAll;
    return {
      auth: {
        exchangeCodeForSession: mockExchangeCodeForSession,
        getUser: mockGetUser,
        signOut: mockSignOut,
      },
    };
  },
}));

vi.mock("@/lib/auth", () => ({
  ensureSupabaseUserProfile: mockEnsureProfile,
  isSupabaseAdminConfigured: mockIsAdminConfigured,
}));

import { GET as authCallback } from "../route";

describe("GET /auth/callback", () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    capturedCookieSetter.fn = null;
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
    mockIsAdminConfigured.mockReturnValue(true);
    mockSignOut.mockResolvedValue({ error: null });
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  });

  it("redirects with reason=oauth_provider_error and logs when provider returns error", async () => {
    const req = new NextRequest(
      "https://food-direct-rosy.vercel.app/auth/callback?error=server_error&error_description=Unable+to+exchange+external+code"
    );

    const res = await authCallback(req);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "https://food-direct-rosy.vercel.app/login?error=oauth_failed&reason=oauth_provider_error"
    );
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "[auth/callback] oauth_provider_error",
      expect.objectContaining({
        error: "server_error",
        error_description: "Unable to exchange external code",
      })
    );
  });

  it("redirects with reason=missing_code when code query param is absent", async () => {
    const req = new NextRequest(
      "https://food-direct-rosy.vercel.app/auth/callback"
    );

    const res = await authCallback(req);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "https://food-direct-rosy.vercel.app/login?error=oauth_failed&reason=missing_code"
    );
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "[auth/callback] missing_code",
      expect.anything()
    );
  });

  it("redirects with reason=exchange_failed when exchangeCodeForSession fails", async () => {
    mockExchangeCodeForSession.mockResolvedValueOnce({
      error: { message: "PKCE code verifier missing", code: "bad_code", status: 400 },
    });

    const req = new NextRequest(
      "https://food-direct-rosy.vercel.app/auth/callback?code=abc123"
    );

    const res = await authCallback(req);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "https://food-direct-rosy.vercel.app/login?error=oauth_failed&reason=exchange_failed"
    );
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "[auth/callback] exchange_failed",
      expect.objectContaining({
        message: "PKCE code verifier missing",
      })
    );
  });

  it("attaches Supabase session cookies onto redirect, clears dev cookie, and routes unverified customer to /app?verify_phone=1", async () => {
    mockExchangeCodeForSession.mockImplementationOnce(async () => {
      capturedCookieSetter.fn?.([
        {
          name: "sb-example-auth-token",
          value: "session-jwt-value",
          options: { path: "/", httpOnly: true, sameSite: "lax" },
        },
      ]);
      return { error: null };
    });

    mockGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: "google-user-1",
          email: "arjun@gmail.com",
          phone: "",
          user_metadata: { full_name: "Arjun Rao" },
        },
      },
      error: null,
    });

    mockEnsureProfile.mockResolvedValueOnce({
      id: "google-user-1",
      phone: "arjun@gmail.com",
      full_name: "Arjun Rao",
      role: "customer",
      is_active: true,
      phone_verified: false,
      phone_verified_at: null,
      source: "supabase",
    });

    const req = new NextRequest(
      "https://food-direct-rosy.vercel.app/auth/callback?code=valid_code"
    );

    const res = await authCallback(req);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "https://food-direct-rosy.vercel.app/app?verify_phone=1"
    );

    const setCookies = res.headers.getSetCookie();
    expect(setCookies.some((c) => c.startsWith("sb-example-auth-token=session-jwt-value"))).toBe(
      true
    );
    expect(setCookies.some((c) => c.startsWith("fd_dev_session="))).toBe(true);
    expect(mockEnsureProfile).toHaveBeenCalledWith({
      id: "google-user-1",
      phone: "",
      email: "arjun@gmail.com",
      email_verified: false,
      full_name: "Arjun Rao",
    });
  });

  it("redirects with reason=profile_sync_failed when ensureSupabaseUserProfile throws", async () => {
    mockExchangeCodeForSession.mockResolvedValueOnce({ error: null });
    mockGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: "google-user-2",
          email: "fail@gmail.com",
          phone: "",
          user_metadata: {},
        },
      },
      error: null,
    });
    mockEnsureProfile.mockRejectedValueOnce(new Error("DB constraint error"));

    const req = new NextRequest(
      "https://food-direct-rosy.vercel.app/auth/callback?code=valid_code"
    );

    const res = await authCallback(req);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "https://food-direct-rosy.vercel.app/login?error=oauth_failed&reason=profile_sync_failed"
    );
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "[auth/callback] profile_sync_failed",
      expect.objectContaining({
        user_id: "google-user-2",
        message: "DB constraint error",
      })
    );
  });

  it("preserves ?next=/driver and fd_oauth_next=/merchant for unapproved users and clears fd_oauth_next", async () => {
    mockExchangeCodeForSession.mockResolvedValue({ error: null });
    mockGetUser.mockResolvedValue({
      data: {
        user: {
          id: "google-partner-1",
          email: "partner@gmail.com",
          phone: "",
          email_confirmed_at: "2026-12-29T00:00:00.000Z",
          user_metadata: { full_name: "Partner Applicant" },
        },
      },
      error: null,
    });
    mockEnsureProfile.mockResolvedValue({
      id: "google-partner-1",
      phone: "partner@gmail.com",
      full_name: "Partner Applicant",
      role: "customer",
      is_active: true,
      phone_verified: false,
      phone_verified_at: null,
      driver_status: "NOT_APPLIED",
      merchant_status: "NOT_APPLIED",
      admin_role: null,
      source: "supabase",
    });

    const driverReq = new NextRequest(
      "https://food-direct-rosy.vercel.app/auth/callback?code=valid_code&next=%2Fdriver"
    );
    const driverRes = await authCallback(driverReq);
    expect(driverRes.status).toBe(307);
    expect(driverRes.headers.get("location")).toBe(
      "https://food-direct-rosy.vercel.app/driver"
    );
    expect(
      driverRes.headers.getSetCookie().some((c) => c.startsWith("fd_oauth_next="))
    ).toBe(true);

    const merchantReq = new NextRequest(
      "https://food-direct-rosy.vercel.app/auth/callback?code=valid_code",
      {
        headers: { cookie: "fd_oauth_next=%2Fmerchant" },
      }
    );
    const merchantRes = await authCallback(merchantReq);
    expect(merchantRes.status).toBe(307);
    expect(merchantRes.headers.get("location")).toBe(
      "https://food-direct-rosy.vercel.app/merchant"
    );
  });

  it("preserves ?next=/admin/approvals for admins and falls back to /app for non-admins", async () => {
    mockExchangeCodeForSession.mockResolvedValue({ error: null });
    mockGetUser.mockResolvedValue({
      data: {
        user: {
          id: "google-admin-1",
          email: "admin@gmail.com",
          phone: "",
          email_confirmed_at: "2026-12-29T00:00:00.000Z",
          user_metadata: {},
        },
      },
      error: null,
    });

    mockEnsureProfile.mockResolvedValueOnce({
      id: "google-admin-1",
      phone: "admin@gmail.com",
      full_name: "Ops Admin",
      role: "admin",
      is_active: true,
      phone_verified: true,
      phone_verified_at: "2026-12-29T00:00:00.000Z",
      driver_status: "NOT_APPLIED",
      merchant_status: "NOT_APPLIED",
      admin_role: "ADMIN",
      source: "supabase",
    });

    const adminRes = await authCallback(
      new NextRequest(
        "https://food-direct-rosy.vercel.app/auth/callback?code=valid_code&next=%2Fadmin%2Fapprovals"
      )
    );
    expect(adminRes.status).toBe(307);
    expect(adminRes.headers.get("location")).toBe(
      "https://food-direct-rosy.vercel.app/admin/approvals"
    );

    mockEnsureProfile.mockResolvedValueOnce({
      id: "google-nonadmin-1",
      phone: "user@gmail.com",
      full_name: "Customer",
      role: "customer",
      is_active: true,
      phone_verified: true,
      phone_verified_at: "2026-12-29T00:00:00.000Z",
      driver_status: "NOT_APPLIED",
      merchant_status: "NOT_APPLIED",
      admin_role: null,
      source: "supabase",
    });

    const nonAdminRes = await authCallback(
      new NextRequest(
        "https://food-direct-rosy.vercel.app/auth/callback?code=valid_code&next=%2Fadmin%2Fapprovals"
      )
    );
    expect(nonAdminRes.status).toBe(307);
    expect(nonAdminRes.headers.get("location")).toBe(
      "https://food-direct-rosy.vercel.app/app"
    );
  });
});
