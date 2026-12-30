import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as reverseGet } from "@/app/api/geocode/reverse/route";
import { GET as suggestGet } from "@/app/api/geocode/suggest/route";
import { POST as cancelOrderPost } from "@/app/api/orders/[id]/cancel/route";
import {
  buildReorderCartItems,
  formatCancelStageLabel,
  formatLedgerEntryLabel,
  formatLedgerSignedAmount,
  formatOrderStatusLabel,
  isActiveOrderStatus,
} from "@/lib/order-display-helpers";
import {
  isGenericRoadName,
  isStreetOrLocalityName,
} from "@/lib/geocoding";
import { resetGeocodeCache } from "@/lib/geocode-cache";
import { formatINR } from "@/lib/money";
import { resetRateLimitStore } from "@/lib/rate-limit";

const CUSTOMER_ID = "11111111-1111-4111-8111-111111111111";
const ORDER_ID = "c1111111-1111-4111-8111-111111119999";

const mockReleaseHold = vi.fn();
const mockCreditWallet = vi.fn();
const mockOrderUpdate = vi.fn();
let currentOrder: Record<string, unknown> | null = null;

vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    requireRole: vi.fn(async () => ({
      id: CUSTOMER_ID,
      phone: "+919000000001",
      email: "customer@example.com",
      full_name: "Test Customer",
      role: "customer",
      is_active: true,
      phone_verified: true,
      phone_verified_at: new Date().toISOString(),
      can_use_customer: true,
      driver_status: "NOT_APPLIED",
      driver_rejection_reason: null,
      merchant_status: "NOT_APPLIED",
      merchant_rejection_reason: null,
      admin_role: null,
      source: "dev",
    })),
  };
});

vi.mock("@/lib/wallet", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/wallet")>();
  return {
    ...actual,
    releaseWalletHoldAtomic: (...args: unknown[]) => mockReleaseHold(...args),
    creditWalletAtomic: (...args: unknown[]) => mockCreditWallet(...args),
  };
});

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: currentOrder, error: null }),
        }),
      }),
      update: (payload: Record<string, unknown>) => {
        mockOrderUpdate(payload);
        return {
          eq: () => ({
            eq: () => ({
              select: () => ({
                maybeSingle: async () => ({
                  data: currentOrder ? { ...currentOrder, ...payload } : null,
                  error: null,
                }),
              }),
            }),
          }),
        };
      },
    }),
  }),
}));

describe("Batch 3: cancel unpaid_only safety, display helpers, reorder & geocoding polish", () => {
  beforeEach(() => {
    resetRateLimitStore();
    resetGeocodeCache();
    mockReleaseHold.mockReset();
    mockCreditWallet.mockReset();
    mockOrderUpdate.mockReset();
    currentOrder = null;
    delete process.env.GOOGLE_MAPS_API_KEY;
    delete process.env.MAPPLS_API_KEY;
    delete process.env.OLA_MAPS_API_KEY;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("cancels unpaid CREATED order on { unpaid_only: true } and releases held Refund Credits", async () => {
    currentOrder = {
      id: ORDER_ID,
      order_code: "FD-UNPAID1",
      customer_id: CUSTOMER_ID,
      restaurant_id: "a1111111-1111-4111-8111-111111111101",
      driver_id: null,
      status: "CREATED",
      food_subtotal_paise: 15000,
      delivery_fee_paise: 2500,
      platform_fee_paise: 0,
      wallet_used_paise: 5000,
      upi_paid_paise: 12500,
      total_paise: 17500,
      cancel_stage: null,
      created_at: new Date().toISOString(),
    };

    const res = await cancelOrderPost(
      new Request(`http://localhost/api/orders/${ORDER_ID}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ unpaid_only: true }),
      }),
      { params: Promise.resolve({ id: ORDER_ID }) }
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      cancelled: boolean;
      status: string;
      cancel_stage: string;
      customer_refund_paise: number;
    };
    expect(json.cancelled).toBe(true);
    expect(json.status).toBe("CANCELLED_FREE");
    expect(json.cancel_stage).toBe("CUSTOMER_STAGE_1_PRE_PAY");
    expect(json.customer_refund_paise).toBe(5000);
    expect(mockReleaseHold).toHaveBeenCalledTimes(1);
    expect(mockCreditWallet).not.toHaveBeenCalled();
  });

  it("blocks { unpaid_only: true } on already-paid or progressed orders with 409 ORDER_ALREADY_PAID", async () => {
    for (const status of ["PAID_ESCROW", "CONFIRMED", "DELIVERED"]) {
      mockOrderUpdate.mockReset();
      mockReleaseHold.mockReset();
      mockCreditWallet.mockReset();

      currentOrder = {
        id: ORDER_ID,
        order_code: "FD-PAID1",
        customer_id: CUSTOMER_ID,
        restaurant_id: "a1111111-1111-4111-8111-111111111101",
        driver_id: null,
        status,
        food_subtotal_paise: 15000,
        delivery_fee_paise: 2500,
        platform_fee_paise: 0,
        wallet_used_paise: 5000,
        upi_paid_paise: 12500,
        total_paise: 17500,
        cancel_stage: null,
        created_at: new Date().toISOString(),
      };

      const res = await cancelOrderPost(
        new Request(`http://localhost/api/orders/${ORDER_ID}/cancel`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ unpaid_only: true }),
        }),
        { params: Promise.resolve({ id: ORDER_ID }) }
      );

      expect(res.status).toBe(409);
      const json = (await res.json()) as { code: string; status: string };
      expect(json.code).toBe("ORDER_ALREADY_PAID");
      expect(json.status).toBe(status);
      expect(mockOrderUpdate).not.toHaveBeenCalled();
      expect(mockReleaseHold).not.toHaveBeenCalled();
      expect(mockCreditWallet).not.toHaveBeenCalled();
    }
  });

  it("maps raw order status enums and cancel stages to friendly labels", () => {
    expect(formatOrderStatusLabel("CREATED")).toBe("Payment Pending");
    expect(formatOrderStatusLabel("PAID_ESCROW")).toBe("Awaiting Kitchen");
    expect(formatOrderStatusLabel("CONFIRMED")).toBe("Preparing Order");
    expect(formatOrderStatusLabel("DRIVER_ASSIGNED")).toBe("Rider Assigned");
    expect(formatOrderStatusLabel("DRIVER_AT_RESTAURANT")).toBe("Rider at Restaurant");
    expect(formatOrderStatusLabel("QR_SCANNED_PAID")).toBe("Picked Up");
    expect(formatOrderStatusLabel("OUT_FOR_DELIVERY")).toBe("Out for Delivery");
    expect(formatOrderStatusLabel("DELIVERED")).toBe("Delivered");
    expect(formatOrderStatusLabel("CANCELLED_FREE")).toBe("Cancelled (Full Refund)");
    expect(formatOrderStatusLabel("CANCELLED_POST_ACCEPT")).toBe("Cancelled");

    expect(isActiveOrderStatus("PAID_ESCROW")).toBe(true);
    expect(isActiveOrderStatus("OUT_FOR_DELIVERY")).toBe(true);
    expect(isActiveOrderStatus("DELIVERED")).toBe(false);
    expect(isActiveOrderStatus("CANCELLED_FREE")).toBe(false);

    expect(formatCancelStageLabel("MERCHANT_OUT_OF_STOCK")).toContain("out of stock");
    expect(formatCancelStageLabel("CUSTOMER_STAGE_1_PRE_PAY")).toContain("no charge");
  });

  it("formats Refund Credits ledger entries and signs DEBIT/HOLD with minus prefix", () => {
    expect(formatLedgerEntryLabel("HOLD")).toBe("Reserved");
    expect(formatLedgerEntryLabel("DEBIT")).toBe("Applied to Order");
    expect(formatLedgerEntryLabel("CREDIT")).toBe("Refund Credit");

    const debit = formatLedgerSignedAmount("DEBIT", 5000, formatINR);
    expect(debit.isDebit).toBe(true);
    expect(debit.text).toBe("-₹50.00");

    const hold = formatLedgerSignedAmount("HOLD", 2500, formatINR);
    expect(hold.isDebit).toBe(true);
    expect(hold.text).toBe("-₹25.00");

    const credit = formatLedgerSignedAmount("CREDIT", 12000, formatINR);
    expect(credit.isDebit).toBe(false);
    expect(credit.text).toBe("+₹120.00");

    const release = formatLedgerSignedAmount("RELEASE", 2500, formatINR);
    expect(release.isDebit).toBe(false);
    expect(release.text).toBe("+₹25.00");
  });

  it("builds reorder cart items from live menu prices and skips unavailable dishes", () => {
    const { items, skippedNames } = buildReorderCartItems(
      [
        { menu_item_id: "m1", item_name_snapshot: "Masala Dosa", qty: 2 },
        { menu_item_id: "m2", item_name_snapshot: "Filter Coffee", qty: 1 },
        { menu_item_id: "m3", item_name_snapshot: "Old Special", qty: 1 },
      ],
      [
        {
          id: "m1",
          name: "Masala Dosa",
          dine_in_price_paise: 8000,
          display_price_paise: 8400,
          is_veg: true,
          is_available: true,
        },
        {
          id: "m2",
          name: "Filter Coffee",
          dine_in_price_paise: 3000,
          display_price_paise: 3150,
          is_veg: true,
          is_available: false,
        },
      ]
    );

    expect(items).toEqual([
      {
        menu_item_id: "m1",
        name: "Masala Dosa",
        dine_in_price_paise: 8400,
        is_veg: true,
        qty: 2,
      },
    ]);
    expect(skippedNames).toEqual(["Filter Coffee", "Old Special"]);
  });

  it("filters bare generic 'Road' and rejects 'Lane Moghalrajpuram' from house_number", async () => {
    expect(isGenericRoadName("Road")).toBe(true);
    expect(isGenericRoadName("road")).toBe(true);
    expect(isGenericRoadName("Unnamed Road")).toBe(true);
    expect(isGenericRoadName("MG Road")).toBe(false);

    expect(isStreetOrLocalityName("Lane Moghalrajpuram")).toBe(true);
    expect(isStreetOrLocalityName("Revenue Colony")).toBe(true);
    expect(isStreetOrLocalityName("40-6/1-18")).toBe(false);
    expect(isStreetOrLocalityName("No.40-6-3")).toBe(false);
    expect(isStreetOrLocalityName("Plot No.6")).toBe(false);

    process.env.GOOGLE_MAPS_API_KEY = "test-placeholder-key";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("maps.googleapis.com/maps/api/geocode/json")) {
        return new Response(
          JSON.stringify({
            status: "OK",
            results: [
              {
                formatted_address:
                  "No.40-6-3, 40-6/1-18, Road, Revenue Colony, Vijayawada, 520010",
                address_components: [
                  { long_name: "No.40-6-3", types: ["subpremise"] },
                  { long_name: "40-6/1-18", types: ["street_number"] },
                  { long_name: "Road", types: ["route"] },
                  { long_name: "Revenue Colony", types: ["sublocality_level_1"] },
                  { long_name: "Vijayawada", types: ["locality"] },
                  { long_name: "Andhra Pradesh", types: ["administrative_area_level_1"] },
                  { long_name: "520010", types: ["postal_code"] },
                ],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("places.googleapis.com/v1/places:searchNearby")) {
        return new Response(
          JSON.stringify({
            places: [
              {
                id: "p1",
                displayName: { text: "Switch To Digital" },
                location: { latitude: 16.5028, longitude: 80.6461 },
                addressComponents: [
                  { longText: "Lane Moghalrajpuram", types: ["street_number"] },
                  { longText: "Sidhartha Nagar", types: ["sublocality_level_1"] },
                  { longText: "Vijayawada", types: ["locality"] },
                  { longText: "520010", types: ["postal_code"] },
                ],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const revRes = await reverseGet(
      new Request("http://localhost/api/geocode/reverse?lat=16.5029&lng=80.6462")
    );
    expect(revRes.status).toBe(200);
    const revJson = (await revRes.json()) as {
      house_number: string;
      road: string;
    };
    expect(revJson.house_number).toBe("No.40-6-3, 40-6/1-18");
    expect(revJson.road).toBe("");

    const sugRes = await suggestGet(
      new Request("http://localhost/api/geocode/suggest?lat=16.5029&lng=80.6462")
    );
    expect(sugRes.status).toBe(200);
    const sugJson = (await sugRes.json()) as {
      suggestions: Array<{ label: string; house_number?: string }>;
    };
    const switchPlace = sugJson.suggestions.find(
      (s) => s.label === "Switch To Digital"
    );
    expect(switchPlace).toBeDefined();
    expect(switchPlace?.house_number ?? "").toBe("");
  });
});
