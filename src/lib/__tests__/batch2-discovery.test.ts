import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getRestaurantVisualMeta } from "@/lib/food-catalog";
import {
  fetchOrderingHoursClient,
  resetOrderingHoursClientCache,
} from "@/lib/ordering-hours-client";
import {
  computeEstimatedDeliveryMins,
  computeEtaRange,
  filterAndSortRestaurants,
  hasActiveDiscoveryControls,
  isUnder99SearchQuery,
  sortRestaurantsOpenFirst,
  type DiscoverableRestaurant,
} from "@/lib/restaurant-discovery";

const SAMPLE_RESTAURANTS: DiscoverableRestaurant[] = [
  {
    id: "closed-closest",
    name: "Closed Tiffin House",
    area: "Benz Circle",
    address: "MG Road",
    is_open: false,
    avg_prep_mins: 10,
    distance_meters: 200,
    min_price_paise: 5000,
    is_pure_veg: true,
    categories: ["Tiffins"],
    dish_names: ["Idli", "Masala Dosa"],
  },
  {
    id: "open-far-cheap",
    name: "Open Budget Meals",
    area: "Patamata",
    address: "Bandar Road",
    is_open: true,
    avg_prep_mins: 22,
    distance_meters: 2100,
    min_price_paise: 7900,
    is_pure_veg: true,
    categories: ["Meals"],
    dish_names: ["Veg Meals", "Curd Rice"],
  },
  {
    id: "open-near-pricey",
    name: "Open Biryani Point",
    area: "Labbipet",
    address: "Tikkle Road",
    is_open: true,
    avg_prep_mins: 15,
    distance_meters: 700,
    min_price_paise: 18000,
    is_pure_veg: false,
    categories: ["Biryani"],
    dish_names: ["Chicken Dum Biryani"],
  },
  {
    id: "closed-far",
    name: "Closed Spice Hub",
    area: "Auto Nagar",
    address: "NH 16",
    is_open: false,
    avg_prep_mins: 18,
    distance_meters: 1900,
    min_price_paise: 12000,
    is_pure_veg: false,
    categories: ["Starters"],
    dish_names: ["Chicken 65"],
  },
];

describe("Batch 2: discovery filters, open-first sorting, honest ratings & ordering-hours dedupe", () => {
  beforeEach(() => {
    resetOrderingHoursClientCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("sorts open kitchens before closed ones while preserving nearest distance inside each group", () => {
    const sorted = sortRestaurantsOpenFirst(SAMPLE_RESTAURANTS, "nearest");
    expect(sorted.map((r) => r.id)).toEqual([
      "open-near-pricey",
      "open-far-cheap",
      "closed-closest",
      "closed-far",
    ]);
  });

  it("sorts open kitchens before closed ones with lowest price inside each group", () => {
    const sorted = sortRestaurantsOpenFirst(SAMPLE_RESTAURANTS, "priceLowToHigh");
    expect(sorted.map((r) => r.id)).toEqual([
      "open-far-cheap",
      "open-near-pricey",
      "closed-closest",
      "closed-far",
    ]);
  });

  it("never fabricates hardcoded 4.3 / 250+ ratings for unrated kitchens", () => {
    const seedUnrated = getRestaurantVisualMeta({
      id: "a1111111-1111-4111-8111-111111111101",
      name: "Sri Lakshmi Tiffin Center",
    });
    expect(seedUnrated.rating).toBeNull();
    expect(seedUnrated.ratingCount).toBeNull();

    const newUnrated = getRestaurantVisualMeta({
      id: "brand-new-kitchen-id",
      name: "Brand New Kitchen",
      categories: ["Biryani"],
    });
    expect(newUnrated.rating).toBeNull();
    expect(newUnrated.ratingCount).toBeNull();

    const realRated = getRestaurantVisualMeta({
      id: "brand-new-kitchen-id",
      name: "Brand New Kitchen",
      avg_rating: 4.74,
      rating_count: 1240,
    });
    expect(realRated.rating).toBe("4.7");
    expect(realRated.ratingCount).toBe("1.2K+");
  });

  it("matches flexible under-99 search queries and rejects unrelated terms", () => {
    expect(isUnder99SearchQuery("under 99")).toBe(true);
    expect(isUnder99SearchQuery("under99")).toBe(true);
    expect(isUnder99SearchQuery("UNDER ₹99")).toBe(true);
    expect(isUnder99SearchQuery("below 99")).toBe(true);
    expect(isUnder99SearchQuery("below ₹99")).toBe(true);
    expect(isUnder99SearchQuery("<99")).toBe(true);
    expect(isUnder99SearchQuery("<= 99")).toBe(true);
    expect(isUnder99SearchQuery("rs 99")).toBe(true);
    expect(isUnder99SearchQuery("99")).toBe(true);

    expect(isUnder99SearchQuery("biryani")).toBe(false);
    expect(isUnder99SearchQuery("under 199")).toBe(false);
    expect(isUnder99SearchQuery("999")).toBe(false);
    expect(isUnder99SearchQuery("")).toBe(false);
  });

  it("aligns ETA with checkout travel-time formula and filters Open Now, Under 25 mins, Pure Veg & Under 99", () => {
    // 15 prep + max(5, ceil(700/350) = 2) = 20 mins
    expect(computeEstimatedDeliveryMins(15, 700)).toBe(20);
    expect(computeEtaRange(15, 700)).toEqual({ min: 20, max: 25 });
    // 22 prep + max(5, ceil(2100/350) = 6) = 28 mins
    expect(computeEstimatedDeliveryMins(22, 2100)).toBe(28);

    const openOnly = filterAndSortRestaurants(SAMPLE_RESTAURANTS, {
      query: "",
      activeFilters: new Set(["openNow"]),
      sortMode: "nearest",
    });
    expect(openOnly.map((r) => r.id)).toEqual([
      "open-near-pricey",
      "open-far-cheap",
    ]);

    const fastOnly = filterAndSortRestaurants(SAMPLE_RESTAURANTS, {
      query: "",
      activeFilters: new Set(["under25Mins"]),
      sortMode: "nearest",
    });
    expect(fastOnly.map((r) => r.id)).toEqual([
      "open-near-pricey",
      "closed-closest",
      "closed-far",
    ]);

    const pureVeg = filterAndSortRestaurants(SAMPLE_RESTAURANTS, {
      query: "",
      activeFilters: new Set(["pureVeg"]),
      sortMode: "nearest",
    });
    expect(pureVeg.map((r) => r.id)).toEqual([
      "open-far-cheap",
      "closed-closest",
    ]);

    const below99 = filterAndSortRestaurants(SAMPLE_RESTAURANTS, {
      query: "<99",
      activeFilters: new Set(),
      sortMode: "priceLowToHigh",
    });
    expect(below99.map((r) => r.id)).toEqual([
      "open-far-cheap",
      "closed-closest",
    ]);
  });

  it("reports active discovery controls accurately for the Clear filters button", () => {
    expect(
      hasActiveDiscoveryControls({
        query: "",
        selectedCraving: null,
        activeFilters: new Set(),
        sortMode: "nearest",
      })
    ).toBe(false);

    expect(
      hasActiveDiscoveryControls({
        query: "dosa",
        selectedCraving: null,
        activeFilters: new Set(),
        sortMode: "nearest",
      })
    ).toBe(true);

    expect(
      hasActiveDiscoveryControls({
        query: "",
        selectedCraving: null,
        activeFilters: new Set(["openNow"]),
        sortMode: "nearest",
      })
    ).toBe(true);

    expect(
      hasActiveDiscoveryControls({
        query: "",
        selectedCraving: null,
        activeFilters: new Set(),
        sortMode: "priceLowToHigh",
      })
    ).toBe(true);
  });

  it("deduplicates concurrent /api/settings/ordering-hours calls on mount", async () => {
    vi.stubGlobal("window", {});
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ordering_open: true,
          reason: null,
          support_open_time: "07:00",
          support_close_time: "23:00",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const [a, b] = await Promise.all([
      fetchOrderingHoursClient(),
      fetchOrderingHoursClient(),
    ]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(a?.ordering_open).toBe(true);
    expect(b?.support_close_time).toBe("23:00");
  });
});
