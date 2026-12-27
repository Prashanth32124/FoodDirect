import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSignedQrPayload } from "@/lib/qr";
import { resetRateLimitStore } from "@/lib/rate-limit";

const DRIVER_A = "33333333-3333-4333-8333-333333333333";
const REST_1 = "a1111111-1111-4111-8111-111111111101";
const ORDER_AT_REST = "d1111111-1111-4111-8111-111111110002";

const { mockRequireRole } = vi.hoisted(() => ({
  mockRequireRole: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireRole: mockRequireRole,
  authErrorResponse: (err: unknown) =>
    new Response(JSON.stringify({ error: String(err) }), { status: 500 }),
}));

let qr1 = "";

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const builder = {
        select: () => builder,
        eq: () => builder,
        maybeSingle: async () => {
          if (table === "orders") {
            return {
              data: {
                id: ORDER_AT_REST,
                order_code: "FD-PROD01",
                restaurant_id: REST_1,
                driver_id: DRIVER_A,
                status: "DRIVER_AT_RESTAURANT",
                food_base_paise: 18050,
                food_subtotal_paise: 18953,
                qr_scanned_at: null,
              },
              error: null,
            };
          }
          if (table === "restaurants") {
            return {
              data: {
                id: REST_1,
                name: "Sri Lakshmi Tiffin Center",
                lat: 16.4978,
                lng: 80.6565,
                qr_secret_token: qr1,
                pg_beneficiary_id: "ben_vja_sltc0001",
              },
              error: null,
            };
          }
          if (table === "payout_transfers") {
            return { data: null, error: null };
          }
          return { data: null, error: null };
        },
      };
      return builder;
    },
  }),
}));

import { POST as verifyQrPayout } from "@/app/api/orders/verify-qr-payout/route";

describe("POST /api/orders/verify-qr-payout production GPS geofence lock", () => {
  beforeEach(() => {
    resetRateLimitStore();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PAYMENT_MODE", "mock");
    vi.stubEnv("BYPASS_GPS_FOR_LOCAL_DEV", "true");
    vi.stubEnv("MAX_QR_DISTANCE_METERS", "80");
    vi.stubEnv("QR_HMAC_SECRET", "prod-test-qr-hmac-secret-at-least-32-chars");
    qr1 = generateSignedQrPayload(REST_1);
    mockRequireRole.mockResolvedValue({
      id: DRIVER_A,
      role: "driver",
      is_active: true,
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("ignores BYPASS_GPS_FOR_LOCAL_DEV=true in production even when PAYMENT_MODE=mock", async () => {
    const res = await verifyQrPayout(
      new Request("https://food-direct-rosy.vercel.app/api/orders/verify-qr-payout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          order_id: ORDER_AT_REST,
          qr_string: qr1,
          driver_lat: 16.4995, // ~190m away from 16.4978
          driver_lng: 80.6565,
        }),
      })
    );

    expect(res.status).toBe(403);
    const body = (await res.json()) as { code: string; distance_meters: number };
    expect(body.code).toBe("OUTSIDE_GEOFENCE");
    expect(body.distance_meters).toBeGreaterThan(80);
  });
});
