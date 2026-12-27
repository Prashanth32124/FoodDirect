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
});
