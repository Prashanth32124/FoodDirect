import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockGetUser, capturedSetAll } = vi.hoisted(() => ({
  mockGetUser: vi.fn(),
  capturedSetAll: {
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
    capturedSetAll.fn = opts.cookies.setAll;
    return {
      auth: {
        getUser: mockGetUser,
      },
      from: () => ({
        select: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
          in: async () => ({ data: [], error: null }),
        }),
      }),
    };
  },
}));

const mockAdminLookup = vi.fn();
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: mockAdminLookup,
  }),
}));

import { middleware } from "@/middleware";

describe("middleware session cookie propagation & /login guard", () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const prevService = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const prevBypass = process.env.NEXT_PUBLIC_DEV_AUTH_BYPASS;

  beforeEach(() => {
    vi.clearAllMocks();
    capturedSetAll.fn = null;
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
    process.env.NEXT_PUBLIC_DEV_AUTH_BYPASS = "false";
    mockAdminLookup.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              phone: "+919876543210",
              role: "customer",
              is_active: true,
              admin_role: null,
            },
            error: null,
          }),
        }),
        in: async () => ({ data: [], error: null }),
      }),
    }));
  });

  afterEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevAnon;
    process.env.SUPABASE_SERVICE_ROLE_KEY = prevService;
    process.env.NEXT_PUBLIC_DEV_AUTH_BYPASS = prevBypass;
  });

  it("preserves refreshed cookies across multiple setAll calls on NextResponse.next", async () => {
    mockGetUser.mockImplementationOnce(async () => {
      capturedSetAll.fn?.([
        {
          name: "sb-auth-token.0",
          value: "chunk-0-v1",
          options: { path: "/", httpOnly: true, sameSite: "lax" },
        },
      ]);
      capturedSetAll.fn?.([
        {
          name: "sb-auth-token.1",
          value: "chunk-1-v1",
          options: { path: "/", httpOnly: true, sameSite: "lax" },
        },
      ]);
      return {
        data: { user: { id: "u-1", email: "user@example.com" } },
        error: null,
      };
    });

    const req = new NextRequest("https://food-direct-rosy.vercel.app/app");
    const res = await middleware(req);
    expect(res.status).toBe(200);
    const setCookies = res.headers.getSetCookie();
    expect(setCookies.some((c) => c.startsWith("sb-auth-token.0=chunk-0-v1"))).toBe(true);
    expect(setCookies.some((c) => c.startsWith("sb-auth-token.1=chunk-1-v1"))).toBe(true);
  });

  it("redirects authenticated active users away from /login to /app or safe ?next= while preserving refreshed cookies", async () => {
    mockGetUser.mockImplementationOnce(async () => {
      capturedSetAll.fn?.([
        {
          name: "sb-auth-token",
          value: "refreshed-jwt",
          options: { path: "/", httpOnly: true, sameSite: "lax" },
        },
      ]);
      return {
        data: { user: { id: "u-1", email: "user@example.com" } },
        error: null,
      };
    });

    const res = await middleware(
      new NextRequest("https://food-direct-rosy.vercel.app/login?next=%2Fdriver")
    );
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "https://food-direct-rosy.vercel.app/driver"
    );
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(
      res.headers.getSetCookie().some((c) => c.startsWith("sb-auth-token=refreshed-jwt"))
    ).toBe(true);

    mockGetUser.mockResolvedValueOnce({
      data: { user: { id: "u-1", email: "user@example.com" } },
      error: null,
    });
    const evilRes = await middleware(
      new NextRequest("https://food-direct-rosy.vercel.app/login?next=%2F%2Fevil.com")
    );
    expect(evilRes.status).toBe(307);
    expect(evilRes.headers.get("location")).toBe(
      "https://food-direct-rosy.vercel.app/app"
    );
  });

  it("does not redirect disabled accounts away from /login (prevents loop)", async () => {
    mockAdminLookup.mockImplementationOnce(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              phone: "+919876543210",
              role: "customer",
              is_active: false,
              admin_role: null,
            },
            error: null,
          }),
        }),
        in: async () => ({ data: [], error: null }),
      }),
    }));

    mockGetUser.mockResolvedValueOnce({
      data: { user: { id: "u-disabled", email: "disabled@example.com" } },
      error: null,
    });

    const res = await middleware(
      new NextRequest("https://food-direct-rosy.vercel.app/login")
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
  });
});
