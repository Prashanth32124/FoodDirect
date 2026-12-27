import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isDevAuthBypassAllowed } from "@/lib/dev-session";
import { isMockPaymentCompleteAllowed } from "@/lib/payments/provider";
import {
  checkRateLimit,
  getClientIp,
  resetRateLimitStore,
} from "@/lib/rate-limit";

describe("rate limiting & security lockouts", () => {
  beforeEach(() => {
    resetRateLimitStore();
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("DEV_AUTH_SECRET", "security-test-secret-1234567890");
    vi.stubEnv("PAYMENT_MODE", "mock");
  });

  afterEach(() => {
    resetRateLimitStore();
    vi.unstubAllEnvs();
  });

  it("extracts the first IP cleanly from x-forwarded-for", () => {
    const req = new Request("http://localhost:3000/api/auth/dev-login", {
      headers: {
        "x-forwarded-for": "203.0.113.42, 10.0.0.1, 172.16.0.5",
      },
    });
    expect(getClientIp(req)).toBe("203.0.113.42");

    const fallbackReq = new Request("http://localhost:3000/api/auth/dev-login", {
      headers: { "x-real-ip": "198.51.100.7" },
    });
    expect(getClientIp(fallbackReq)).toBe("198.51.100.7");
  });

  it("enforces fixed-window limits and resets cleanly", () => {
    const r1 = checkRateLimit("k:1", { maxRequests: 2, windowMs: 60_000 });
    const r2 = checkRateLimit("k:1", { maxRequests: 2, windowMs: 60_000 });
    const r3 = checkRateLimit("k:1", { maxRequests: 2, windowMs: 60_000 });

    expect(r1.allowed).toBe(true);
    expect(r2.allowed).toBe(true);
    expect(r3.allowed).toBe(false);
    expect(r3.retryAfterSeconds).toBeGreaterThanOrEqual(1);

    resetRateLimitStore();
    const r4 = checkRateLimit("k:1", { maxRequests: 2, windowMs: 60_000 });
    expect(r4.allowed).toBe(true);
  });

  it("returns 429 RATE_LIMITED with Retry-After header when dev-login exceeds limit", async () => {
    const { POST } = await import("@/app/api/auth/dev-login/route");

    for (let i = 0; i < 20; i += 1) {
      const okRes = await POST(
        new Request("http://localhost:3000/api/auth/dev-login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-forwarded-for": "192.0.2.55, 10.0.0.2",
          },
          body: JSON.stringify({ role: "customer" }),
        })
      );
      expect(okRes.status).toBe(200);
    }

    const blockedRes = await POST(
      new Request("http://localhost:3000/api/auth/dev-login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "192.0.2.55, 10.0.0.2",
        },
        body: JSON.stringify({ role: "customer" }),
      })
    );
    const body = await blockedRes.json();

    expect(blockedRes.status).toBe(429);
    expect(body.code).toBe("RATE_LIMITED");
    const retryAfter = Number(blockedRes.headers.get("Retry-After"));
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
  });

  it("strictly locks out dev auth bypass in production and mock endpoints in non-mock PAYMENT_MODE", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("PAYMENT_MODE", "mock");

    expect(isDevAuthBypassAllowed()).toBe(false);
    expect(isMockPaymentCompleteAllowed()).toBe(true);

    vi.stubEnv("PAYMENT_MODE", "live");
    expect(isMockPaymentCompleteAllowed()).toBe(false);

    const { POST: mockTopUp } = await import(
      "@/app/api/wallet/mock-topup/route"
    );
    const res = await mockTopUp(
      new Request("http://localhost:3000/api/wallet/mock-topup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount_paise: 50000 }),
      })
    );
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("MOCK_DISABLED");

    vi.stubEnv("PAYMENT_MODE", "sandbox");
    expect(isMockPaymentCompleteAllowed()).toBe(false);
    const sandboxRes = await mockTopUp(
      new Request("http://localhost:3000/api/wallet/mock-topup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount_paise: 50000 }),
      })
    );
    expect(sandboxRes.status).toBe(403);
    expect((await sandboxRes.json()).code).toBe("MOCK_DISABLED");
  });
});
