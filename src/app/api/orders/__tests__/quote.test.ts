import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";
import { haversineDistanceMeters } from "@/lib/geo";
import { computeGst5Paise } from "@/lib/gst";
import { calculateDeliveryFeePaise, PLATFORM_FEE_PAISE } from "@/lib/pricing";

const REST_A = "a1111111-1111-4111-8111-111111111101";
const REST_B = "a1111111-1111-4111-8111-111111111102";
const ITEM_A_AVAIL = "b1111111-1111-4111-8111-111111110101";
const ITEM_A_UNAVAIL = "b1111111-1111-4111-8111-111111110102";
const ITEM_A_FRACTIONAL = "b1111111-1111-4111-8111-111111110103";
const ITEM_B_AVAIL = "b2222222-2222-4222-8222-222222220201";
const ITEM_B_NONVEG_UNAVAIL = "b2222222-2222-4222-8222-222222220202";

const MOCK_RESTAURANTS = [
  {
    id: REST_A,
    name: "Sri Lakshmi Tiffin Center",
    area: "Benz Circle",
    address: "MG Road, Vijayawada",
    lat: 16.4971,
    lng: 80.656,
    is_open: true,
    avg_prep_mins: 15,
    qr_secret_token: "fd://pay?mid=secret-token-a&v=1&sig=000000000000000000000000",
    pg_beneficiary_id: "ben_secret_a",
    created_at: "2026-01-01T00:00:00Z",
  },
  {
    id: REST_B,
    name: "Godavari Homely Andhra Mess",
    area: "Labbipet",
    address: "Labbipet, Vijayawada",
    lat: 16.5018,
    lng: 80.6485,
    is_open: true,
    avg_prep_mins: 20,
    qr_secret_token: "fd://pay?mid=secret-token-b&v=1&sig=111111111111111111111111",
    pg_beneficiary_id: "ben_secret_b",
    created_at: "2026-01-02T00:00:00Z",
  },
];

const MOCK_MENU_ITEMS = [
  {
    id: ITEM_A_AVAIL,
    restaurant_id: REST_A,
    name: "Masala Dosa",
    category: "Tiffins",
    is_veg: true,
    dine_in_price_paise: 7500,
    is_available: true,
    menu_proof_photo_url: null,
  },
  {
    id: ITEM_A_UNAVAIL,
    restaurant_id: REST_A,
    name: "Ghee Pongal",
    category: "Tiffins",
    is_veg: true,
    dine_in_price_paise: 7000,
    is_available: false,
    menu_proof_photo_url: null,
  },
  {
    id: ITEM_A_FRACTIONAL,
    restaurant_id: REST_A,
    name: "Filter Coffee",
    category: "Beverages",
    is_veg: true,
    dine_in_price_paise: 7550,
    is_available: true,
    menu_proof_photo_url: null,
  },
  {
    id: ITEM_B_AVAIL,
    restaurant_id: REST_B,
    name: "Full Andhra Veg Meals",
    category: "Meals",
    is_veg: true,
    dine_in_price_paise: 13000,
    is_available: true,
    menu_proof_photo_url: null,
  },
  {
    id: ITEM_B_NONVEG_UNAVAIL,
    restaurant_id: REST_B,
    name: "Chicken Fry Piece Biryani",
    category: "Biryani",
    is_veg: false,
    dine_in_price_paise: 5000,
    is_available: false,
    menu_proof_photo_url: null,
  },
];

function projectRow(row: Record<string, unknown>, columnsCsv: string) {
  const cols = columnsCsv.split(",").map((c) => c.trim());
  const out: Record<string, unknown> = {};
  for (const col of cols) {
    out[col] = row[col];
  }
  return out;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const source =
        table === "restaurants"
          ? MOCK_RESTAURANTS
          : table === "menu_items"
            ? MOCK_MENU_ITEMS
            : [];

      let selectedCols = "";
      let rows = [...source] as Record<string, unknown>[];

      const builder = {
        select(cols: string) {
          selectedCols = cols;
          return builder;
        },
        eq(col: string, val: unknown) {
          rows = rows.filter((r) => r[col] === val);
          return builder;
        },
        in(col: string, vals: unknown[]) {
          rows = rows.filter((r) => vals.includes(r[col]));
          return builder;
        },
        order() {
          return builder;
        },
        maybeSingle: async () => ({
          data: rows[0] ? projectRow(rows[0], selectedCols) : null,
          error: null,
        }),
        then: (
          resolve: (value: { data: Record<string, unknown>[]; error: null }) => void
        ) => {
          resolve({
            data: rows.map((r) => projectRow(r, selectedCols)),
            error: null,
          });
        },
      };

      return builder;
    },
  }),
}));

import { GET as getRestaurants } from "@/app/api/restaurants/route";
import { POST as quoteOrder } from "@/app/api/orders/quote/route";

describe("discovery and quote API routes", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("DEV_AUTH_SECRET", "unit-test-dev-secret-1234567890");
    vi.stubEnv("PILOT_CENTER_LAT", "16.4971");
    vi.stubEnv("PILOT_CENTER_LNG", "80.6560");
    vi.stubEnv("PILOT_RADIUS_KM", "2.5");
    delete process.env.GOOGLE_MAPS_API_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("never leaks qr_secret_token or pg_beneficiary_id from GET /api/restaurants", async () => {
    const res = await getRestaurants(
      new Request("http://localhost:3000/api/restaurants?lat=16.4971&lng=80.6560")
    );
    expect(res.status).toBe(200);

    const json = (await res.json()) as {
      restaurants: Record<string, unknown>[];
    };
    expect(json.restaurants.length).toBe(2);
    for (const r of json.restaurants) {
      expect(r.qr_secret_token).toBeUndefined();
      expect(r.pg_beneficiary_id).toBeUndefined();
      expect(r.verified_dine_in).toBe(true);
    }
  });

  it("ignores client-submitted fake prices and computes authoritative DB totals", async () => {
    const token = await signDevSessionToken(DEV_SEED_USERS.customer);
    const deliveryLat = 16.4975;
    const deliveryLng = 80.656;

    const res = await quoteOrder(
      new Request("http://localhost:3000/api/orders/quote", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          restaurant_id: REST_A,
          items: [
            {
              menu_item_id: ITEM_A_AVAIL,
              qty: 2,
              unit_price_paise: 1,
              dine_in_price_paise: 1,
            },
          ],
          delivery_lat: deliveryLat,
          delivery_lng: deliveryLng,
          total_paise: 1,
          food_subtotal_paise: 1,
        }),
      })
    );

    expect(res.status).toBe(200);
    const { quote } = (await res.json()) as {
      quote: {
        food_base_paise: number;
        food_gst_paise: number;
        food_subtotal_paise: number;
        delivery_base_paise: number;
        delivery_gst_paise: number;
        delivery_fee_paise: number;
        platform_fee_paise: number;
        total_paise: number;
        distance_meters: number;
      };
    };

    const expectedRoad = Math.round(
      haversineDistanceMeters(16.4971, 80.656, deliveryLat, deliveryLng) * 1.25
    );
    const expectedDeliveryBase = calculateDeliveryFeePaise(expectedRoad);
    const expectedDeliveryGst = computeGst5Paise(expectedDeliveryBase);
    const expectedDeliveryInclusive = expectedDeliveryBase + expectedDeliveryGst;

    expect(quote.food_base_paise).toBe(15000); // 2 * 7500 from DB
    expect(quote.food_gst_paise).toBe(750); // 2 * 375 (5% GST)
    expect(quote.food_subtotal_paise).toBe(15750); // 2 * 7875 inclusive
    expect(quote.delivery_base_paise).toBe(expectedDeliveryBase);
    expect(quote.delivery_gst_paise).toBe(expectedDeliveryGst);
    expect(quote.delivery_fee_paise).toBe(expectedDeliveryInclusive);
    expect(quote.platform_fee_paise).toBe(PLATFORM_FEE_PAISE);
    expect(quote.total_paise).toBe(
      15750 + expectedDeliveryInclusive + PLATFORM_FEE_PAISE
    );
  });

  it("rejects unavailable items, cross-restaurant injection, and oversized carts with 400", async () => {
    const token = await signDevSessionToken(DEV_SEED_USERS.customer);
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    };

    // Unavailable item
    const unavailRes = await quoteOrder(
      new Request("http://localhost:3000/api/orders/quote", {
        method: "POST",
        headers,
        body: JSON.stringify({
          restaurant_id: REST_A,
          items: [{ menu_item_id: ITEM_A_UNAVAIL, qty: 1 }],
          delivery_lat: 16.4975,
          delivery_lng: 80.656,
        }),
      })
    );
    expect(unavailRes.status).toBe(400);
    expect(((await unavailRes.json()) as { code: string }).code).toBe(
      "ITEM_UNAVAILABLE"
    );

    // Cross-restaurant item injection
    const crossRes = await quoteOrder(
      new Request("http://localhost:3000/api/orders/quote", {
        method: "POST",
        headers,
        body: JSON.stringify({
          restaurant_id: REST_A,
          items: [{ menu_item_id: ITEM_B_AVAIL, qty: 1 }],
          delivery_lat: 16.4975,
          delivery_lng: 80.656,
        }),
      })
    );
    expect(crossRes.status).toBe(400);
    expect(((await crossRes.json()) as { code: string }).code).toBe(
      "CROSS_RESTAURANT_ITEM"
    );

    // Oversized qty (> 50)
    const bigQtyRes = await quoteOrder(
      new Request("http://localhost:3000/api/orders/quote", {
        method: "POST",
        headers,
        body: JSON.stringify({
          restaurant_id: REST_A,
          items: [{ menu_item_id: ITEM_A_AVAIL, qty: 51 }],
          delivery_lat: 16.4975,
          delivery_lng: 80.656,
        }),
      })
    );
    expect(bigQtyRes.status).toBe(400);

    // Oversized items array (> 30)
    const tooManyItems = Array.from({ length: 31 }, () => ({
      menu_item_id: ITEM_A_AVAIL,
      qty: 1,
    }));
    const bigCartRes = await quoteOrder(
      new Request("http://localhost:3000/api/orders/quote", {
        method: "POST",
        headers,
        body: JSON.stringify({
          restaurant_id: REST_A,
          items: tooManyItems,
          delivery_lat: 16.4975,
          delivery_lng: 80.656,
        }),
      })
    );
    expect(bigCartRes.status).toBe(400);
  });

  it("uses straight-line Haversine for PILOT_RADIUS_KM geofence (Tweak #1)", async () => {
    const token = await signDevSessionToken(DEV_SEED_USERS.customer);
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    };

    // ~2.22 km north (straight-line inside 2.5 km; 1.25x road distance ~2.78 km > 2.5 km)
    const insideEdgeLat = 16.5171;
    const edgeRes = await quoteOrder(
      new Request("http://localhost:3000/api/orders/quote", {
        method: "POST",
        headers,
        body: JSON.stringify({
          restaurant_id: REST_A,
          items: [{ menu_item_id: ITEM_A_AVAIL, qty: 1 }],
          delivery_lat: insideEdgeLat,
          delivery_lng: 80.656,
        }),
      })
    );
    expect(edgeRes.status).toBe(200);
    const { quote } = (await edgeRes.json()) as {
      quote: { distance_meters: number; delivery_fee_paise: number };
    };
    expect(quote.distance_meters).toBeGreaterThan(2500);
    expect(quote.delivery_fee_paise).toBeGreaterThan(2500);

    // ~3.33 km north (outside 2.5 km pilot zone)
    const outsideRes = await quoteOrder(
      new Request("http://localhost:3000/api/orders/quote", {
        method: "POST",
        headers,
        body: JSON.stringify({
          restaurant_id: REST_A,
          items: [{ menu_item_id: ITEM_A_AVAIL, qty: 1 }],
          delivery_lat: 16.5271,
          delivery_lng: 80.656,
        }),
      })
    );
    expect(outsideRes.status).toBe(400);
    expect(((await outsideRes.json()) as { code: string }).code).toBe(
      "OUT_OF_PILOT_ZONE"
    );
  });

  it("keeps is_pure_veg false when a mixed restaurant's non-veg item is unavailable", async () => {
    const res = await getRestaurants(
      new Request("http://localhost:3000/api/restaurants?lat=16.4971&lng=80.6560")
    );
    expect(res.status).toBe(200);

    const json = (await res.json()) as {
      restaurants: Array<{
        id: string;
        is_pure_veg: boolean;
        menu_item_count: number;
        min_price_paise: number | null;
      }>;
    };

    const restA = json.restaurants.find((r) => r.id === REST_A);
    const restB = json.restaurants.find((r) => r.id === REST_B);

    expect(restA?.is_pure_veg).toBe(true);
    expect(restA?.menu_item_count).toBe(2);

    expect(restB?.is_pure_veg).toBe(false);
    expect(restB?.menu_item_count).toBe(1);
    // min_price_paise must only reflect available items (₹130 + 5% GST = ₹136.50 = 13650 paise), NOT unavailable ₹50 item
    expect(restB?.min_price_paise).toBe(13650);
  });

  it("computes 5% line-level GST on fractional-rupee dishes (7550p x 10 = 3775p GST, not 3780p)", async () => {
    const token = await signDevSessionToken(DEV_SEED_USERS.customer);
    const res = await quoteOrder(
      new Request("http://localhost:3000/api/orders/quote", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          restaurant_id: REST_A,
          items: [{ menu_item_id: ITEM_A_FRACTIONAL, qty: 10 }],
          delivery_lat: 16.4975,
          delivery_lng: 80.656,
        }),
      })
    );

    expect(res.status).toBe(200);
    const { quote } = (await res.json()) as {
      quote: {
        food_base_paise: number;
        food_gst_paise: number;
        food_subtotal_paise: number;
      };
    };
    expect(quote.food_base_paise).toBe(75500);
    expect(quote.food_gst_paise).toBe(3775);
    expect(quote.food_subtotal_paise).toBe(79275);
  });
});
