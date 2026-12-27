import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as mockComplete } from "@/app/api/payments/mock-complete/route";
import {
  isMockPaymentCompleteAllowed,
  signWebhookPayload,
  verifyCashfreeWebhookSignature,
} from "@/lib/payments/provider";

describe("payment provider & webhook HMAC security", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("PAYMENT_MODE", "mock");
    vi.stubEnv("CASHFREE_WEBHOOK_SECRET", "test-cashfree-webhook-secret-987654");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("signs and verifies valid Cashfree HMAC-SHA256 webhook signatures", () => {
    const rawBody = JSON.stringify({
      type: "PAYMENT_SUCCESS_WEBHOOK",
      data: { order: { order_id: "55555555-5555-4555-8555-555555555555" } },
    });
    const timestampMs = String(Date.now());
    const sigMs = signWebhookPayload(rawBody, timestampMs);

    expect(verifyCashfreeWebhookSignature(rawBody, timestampMs, sigMs)).toBe(
      true
    );

    const timestampSec = String(Math.floor(Date.now() / 1000));
    const sigSec = signWebhookPayload(rawBody, timestampSec);
    expect(verifyCashfreeWebhookSignature(rawBody, timestampSec, sigSec)).toBe(
      true
    );
  });

  it("rejects stale (>5m) and far-future (>2m) webhook timestamps to prevent replay", () => {
    const rawBody = JSON.stringify({ type: "PAYMENT_SUCCESS_WEBHOOK" });
    const oldTs = String(Date.now() - 6 * 60 * 1000);
    const oldSig = signWebhookPayload(rawBody, oldTs);
    expect(verifyCashfreeWebhookSignature(rawBody, oldTs, oldSig)).toBe(false);

    const futureTs = String(Date.now() + 3 * 60 * 1000);
    const futureSig = signWebhookPayload(rawBody, futureTs);
    expect(verifyCashfreeWebhookSignature(rawBody, futureTs, futureSig)).toBe(
      false
    );
  });

  it("rejects tampered body, timestamp, signature, and mismatched lengths without throwing (Guard #1)", () => {
    const rawBody = JSON.stringify({ type: "PAYMENT_SUCCESS_WEBHOOK" });
    const nowMs = Date.now();
    const timestamp = String(nowMs);
    const signature = signWebhookPayload(rawBody, timestamp);

    expect(
      verifyCashfreeWebhookSignature(`${rawBody} `, timestamp, signature, nowMs)
    ).toBe(false);
    expect(
      verifyCashfreeWebhookSignature(rawBody, String(nowMs + 1), signature, nowMs)
    ).toBe(false);

    const flipped = `${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`;
    expect(verifyCashfreeWebhookSignature(rawBody, timestamp, flipped)).toBe(
      false
    );

    // Mismatched lengths MUST return false (never throw RangeError)
    expect(() =>
      verifyCashfreeWebhookSignature(rawBody, timestamp, "short-sig")
    ).not.toThrow();
    expect(
      verifyCashfreeWebhookSignature(rawBody, timestamp, "short-sig")
    ).toBe(false);
    expect(
      verifyCashfreeWebhookSignature(rawBody, timestamp, `${signature}extra`)
    ).toBe(false);
    expect(verifyCashfreeWebhookSignature(rawBody, null, signature)).toBe(false);
    expect(verifyCashfreeWebhookSignature(rawBody, timestamp, null)).toBe(false);
  });

  it("allows mock-complete only when PAYMENT_MODE=mock and blocks sandbox/live", async () => {
    expect(isMockPaymentCompleteAllowed()).toBe(true);

    vi.stubEnv("NODE_ENV", "production");
    expect(isMockPaymentCompleteAllowed()).toBe(true);

    vi.stubEnv("PAYMENT_MODE", "live");
    expect(isMockPaymentCompleteAllowed()).toBe(false);
    const liveRes = await mockComplete(
      new Request("http://localhost:3000/api/payments/mock-complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          order_id: "55555555-5555-4555-8555-555555555555",
          outcome: "SUCCESS",
        }),
      })
    );
    expect(liveRes.status).toBe(403);

    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("PAYMENT_MODE", "sandbox");
    expect(isMockPaymentCompleteAllowed()).toBe(false);
    const sandboxRes = await mockComplete(
      new Request("http://localhost:3000/api/payments/mock-complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          order_id: "55555555-5555-4555-8555-555555555555",
          outcome: "SUCCESS",
        }),
      })
    );
    expect(sandboxRes.status).toBe(403);
  });
});
