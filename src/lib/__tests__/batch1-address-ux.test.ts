import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as reverseGet } from "@/app/api/geocode/reverse/route";
import { GET as suggestGet } from "@/app/api/geocode/suggest/route";
import {
  applyAddressSuggestionToDraft,
  canConfirmBrowsingLocation,
  isIndianDoorNumber,
  seedCheckoutAddressDraft,
  shouldRenderCheckoutBillSummary,
  stripDistanceSuffix,
  type StructuredAddressDraft,
} from "@/lib/address-form-helpers";
import {
  clearSavedCustomerLocation,
  getLocationStorageKey,
  getSavedAddressesStorageKey,
  loadSavedCustomerLocation,
  loadSavedLabeledAddresses,
  saveCustomerLocation,
  upsertSavedLabeledAddress,
  PILOT_CENTER_LAT,
  PILOT_CENTER_LNG,
} from "@/lib/browser-geo";
import { resetGeocodeCache } from "@/lib/geocode-cache";
import { resetRateLimitStore } from "@/lib/rate-limit";

function emptyDraft(
  overrides: Partial<StructuredAddressDraft> = {}
): StructuredAddressDraft {
  return {
    house_flat_no: "",
    building_street: "",
    landmark: "",
    area_locality: "",
    city: "",
    pincode: "",
    lat: 16.5029,
    lng: 80.6462,
    accuracy_m: 15,
    location_source: "GPS",
    pin_mismatch_confirmed: false,
    ...overrides,
  };
}

describe("Batch 1: address helpers, door-number routing & checkout sync", () => {
  beforeEach(() => {
    resetRateLimitStore();
    resetGeocodeCache();
    delete process.env.GOOGLE_MAPS_API_KEY;
    delete process.env.MAPPLS_API_KEY;
    delete process.env.OLA_MAPS_API_KEY;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("detects Indian door/plot numbers and rejects 6-digit pincodes and street prose", () => {
    expect(isIndianDoorNumber("34-2-79/A")).toBe(true);
    expect(isIndianDoorNumber("40-6/1-18")).toBe(true);
    expect(isIndianDoorNumber("12-4")).toBe(true);
    expect(isIndianDoorNumber("79/A")).toBe(true);
    expect(isIndianDoorNumber("D.No 12-4/1")).toBe(true);
    expect(isIndianDoorNumber("H.No. 45B")).toBe(true);

    expect(isIndianDoorNumber("520010")).toBe(false);
    expect(isIndianDoorNumber("MG Road")).toBe(false);
    expect(isIndianDoorNumber("Sri Sai Towers")).toBe(false);
    expect(isIndianDoorNumber("Benz Circle")).toBe(false);
  });

  it("strips trailing distance suffixes cleanly", () => {
    expect(stripDistanceSuffix("Trends Mall 16m")).toBe("Trends Mall");
    expect(stripDistanceSuffix("Sri Sai Towers • 19m")).toBe("Sri Sai Towers");
    expect(stripDistanceSuffix("Kasturibaipet - 1.2km")).toBe("Kasturibaipet");
    expect(stripDistanceSuffix("MG Road (250 m)")).toBe("MG Road");
  });

  it("moves (lat, lng) atomically on applyAddressSuggestionToDraft and strips distance suffixes", () => {
    const start = emptyDraft({
      lat: 16.5029,
      lng: 80.6462,
      accuracy_m: 14,
      location_source: "GPS",
    });

    const { next, movedPin, chipKey } = applyAddressSuggestionToDraft(
      start,
      {
        label: "Sri Sai Residency • 16m",
        building_street: "Sri Sai Residency 16m",
        landmark: "Sri Sai Residency", // duplicate — must NOT copy into landmark
        area_locality: "Kasturibaipet",
        city: "Vijayawada",
        pincode: "520010",
        lat: 16.5048,
        lng: 80.6495,
        distance_m: 16,
      },
      "chip"
    );

    expect(movedPin).toBe(true);
    expect(next.lat).toBe(16.5048);
    expect(next.lng).toBe(80.6495);
    expect(next.location_source).toBe("MAP_PIN");
    expect(next.accuracy_m).toBeNull();
    expect(next.building_street).toBe("Sri Sai Residency");
    expect(next.landmark).toBe("");
    expect(next.area_locality).toBe("Kasturibaipet");
    expect(next.city).toBe("Vijayawada");
    expect(next.pincode).toBe("520010");
    expect(chipKey).toContain("sri sai residency");
  });

  it("routes 34-2-79/A into house_flat_no only when empty and never duplicates into landmark", () => {
    const fromEmpty = applyAddressSuggestionToDraft(
      emptyDraft({ house_flat_no: "", building_street: "", landmark: "" }),
      {
        label: "34-2-79/A • 19m",
        house_number: "34-2-79/A",
        building_street: "34-2-79/A",
        landmark: "34-2-79/A",
        area_locality: "Kasturibaipet",
        city: "Vijayawada",
        pincode: "520010",
        lat: 16.5029,
        lng: 80.6462,
        distance_m: 19,
      },
      "chip"
    );

    expect(fromEmpty.next.house_flat_no).toBe("34-2-79/A");
    expect(fromEmpty.next.landmark).toBe("");
    expect(fromEmpty.next.building_street).toBe("");

    // When user already typed a flat number, suggestion must NOT overwrite it
    const withExisting = applyAddressSuggestionToDraft(
      emptyDraft({ house_flat_no: "Flat 302", building_street: "Lotus Towers" }),
      {
        label: "34-2-79/A",
        house_number: "34-2-79/A",
        building_street: "34-2-79/A",
        landmark: "34-2-79/A",
        area_locality: "Kasturibaipet",
        city: "Vijayawada",
        pincode: "520010",
        lat: 16.5029,
        lng: 80.6462,
        distance_m: 19,
      },
      "chip"
    );

    expect(withExisting.next.house_flat_no).toBe("Flat 302");
    expect(withExisting.next.building_street).toBe("Lotus Towers");
    expect(withExisting.next.landmark).toBe("");
  });

  it("locality-only chips do not erase typed door or building fields", () => {
    const start = emptyDraft({
      house_flat_no: "Flat 401",
      building_street: "Green Valley Apartments",
      landmark: "Opposite Park",
      area_locality: "Patamata",
    });

    const { next } = applyAddressSuggestionToDraft(
      start,
      {
        label: "Kasturibaipet, Vijayawada",
        building_street: "",
        landmark: "",
        area_locality: "Kasturibaipet",
        city: "Vijayawada",
        pincode: "520010",
        lat: 16.5029,
        lng: 80.6462,
        distance_m: 120,
      },
      "chip"
    );

    expect(next.house_flat_no).toBe("Flat 401");
    expect(next.building_street).toBe("Green Valley Apartments");
    expect(next.landmark).toBe("Opposite Park");
    expect(next.area_locality).toBe("Kasturibaipet");
  });

  it("reverse and suggest APIs route Indian door numbers to house_number and never duplicate into landmark", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("nominatim.openstreetmap.org/reverse")) {
        return new Response(
          JSON.stringify({
            display_name: "34-2-79/A, Kasturibaipet, Vijayawada, 520010",
            address: {
              building: "34-2-79/A",
              road: "Eluru Road",
              neighbourhood: "Kasturibaipet",
              city: "Vijayawada",
              state: "Andhra Pradesh",
              postcode: "520010",
            },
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
      building: string;
      road: string;
      provider: string;
    };
    expect(revJson.house_number).toBe("34-2-79/A");
    expect(revJson.building).toBe("");
    expect(revJson.road).toBe("Eluru Road");
    expect(revJson.provider).toBe("nominatim");

    const sugRes = await suggestGet(
      new Request("http://localhost/api/geocode/suggest?lat=16.5029&lng=80.6462")
    );
    expect(sugRes.status).toBe(200);
    const sugJson = (await sugRes.json()) as {
      suggestions: Array<{
        house_number?: string;
        building_street: string;
        landmark: string;
      }>;
    };
    expect(sugJson.suggestions.length).toBeGreaterThanOrEqual(1);
    for (const s of sugJson.suggestions) {
      expect(s.landmark).not.toBe("34-2-79/A");
      if (s.building_street) {
        expect(s.landmark.toLowerCase()).not.toBe(s.building_street.toLowerCase());
      }
    }
    expect(sugJson.suggestions.some((s) => s.house_number === "34-2-79/A")).toBe(true);
  });

  it("seeds Checkout coordinates so AddressPinMap and Bill Summary render even when detectedLocation is null", () => {
    const empty = emptyDraft({ lat: null, lng: null });
    expect(canConfirmBrowsingLocation(empty)).toBe(false);
    expect(shouldRenderCheckoutBillSummary(empty.lat, empty.lng)).toBe(false);

    const seeded = seedCheckoutAddressDraft(empty, null);
    expect(seeded.lat).toBe(PILOT_CENTER_LAT);
    expect(seeded.lng).toBe(PILOT_CENTER_LNG);
    expect(seeded.location_source).toBe("MAP_PIN");
    expect(canConfirmBrowsingLocation(seeded)).toBe(true);
    expect(shouldRenderCheckoutBillSummary(seeded.lat, seeded.lng)).toBe(true);
  });

  it("scopes persisted location and saved labeled addresses by userId and clears on sign-out", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });

    const locA = {
      area: "Benz Circle",
      formattedAddress: "Flat 101, Benz Circle, Vijayawada",
      street: "MG Road",
      house_flat_no: "Flat 101",
      building_street: "MG Road",
      area_locality: "Benz Circle",
      city: "Vijayawada",
      state: "Andhra Pradesh",
      pincode: "520010",
      landmark: "",
      lat: 16.4971,
      lng: 80.656,
      accuracy_m: 10,
      location_source: "GPS" as const,
      isGpsVerified: true,
    };

    saveCustomerLocation(locA, "user-a");
    upsertSavedLabeledAddress({ ...locA, id: "home", tag: "Home" }, "user-a");

    expect(getLocationStorageKey("user-a")).not.toBe(getLocationStorageKey("user-b"));
    expect(getSavedAddressesStorageKey("user-a")).not.toBe(
      getSavedAddressesStorageKey("user-b")
    );
    expect(loadSavedCustomerLocation("user-a")?.area).toBe("Benz Circle");
    expect(loadSavedCustomerLocation("user-b")).toBeNull();
    expect(loadSavedLabeledAddresses("user-a")).toHaveLength(1);
    expect(loadSavedLabeledAddresses("user-b")).toHaveLength(0);

    clearSavedCustomerLocation("user-a");
    expect(loadSavedCustomerLocation("user-a")).toBeNull();
    expect(loadSavedLabeledAddresses("user-a")).toHaveLength(0);
  });
});
