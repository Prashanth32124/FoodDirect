import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as validateAddress } from "@/app/api/addresses/validate/route";
import { GET as suggestAddress } from "@/app/api/geocode/suggest/route";
import { resetGeocodeCache } from "@/lib/geocode-cache";
import { resetRateLimitStore } from "@/lib/rate-limit";

const BASE_ADDRESS = {
  house_flat_no: "Flat 302",
  building_street: "Sri Sai Residency, MG Road",
  landmark: "Opposite Joyalukkas",
  area_locality: "Benz Circle",
  city: "Vijayawada",
  pincode: "520010",
  delivery_lat: 16.4975,
  delivery_lng: 80.656,
  delivery_accuracy_m: 12,
  location_source: "GPS" as const,
};

describe("non-blocking address entry & location-biased suggestions", () => {
  beforeEach(() => {
    resetRateLimitStore();
    resetGeocodeCache();
    delete process.env.GOOGLE_MAPS_API_KEY;
    delete process.env.MAPPLS_API_KEY;
    delete process.env.OLA_MAPS_API_KEY;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("never blocks checkout validation when typed city, PIN code, or street differs from pin coordinates", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const res = await validateAddress(
      new Request("http://localhost/api/addresses/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...BASE_ADDRESS,
          city: "Hyderabad",
          pincode: "500001",
          building_street: "Totally Custom Apartment Name",
          pin_mismatch_confirmed: false,
        }),
      })
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      valid: boolean;
      db_pincode: string | null;
      verification: { match_status: string; requires_confirmation: boolean };
    };
    expect(body.valid).toBe(true);
    expect(body.db_pincode).toBe("500001");
    expect(body.verification.match_status).toBe("FREE_ENTRY");
    expect(body.verification.requires_confirmation).toBe(false);
    // Validation must be instant with zero blocking external geocoder calls
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns location-biased, deduplicated suggestions from Nominatim and strips Urban/Rural", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            lat: "16.4980",
            lon: "80.6562",
            name: "Sri Sai Towers",
            display_name: "Sri Sai Towers, MG Road, Vijayawada (Urban), 520010",
            address: {
              building: "Sri Sai Towers",
              road: "MG Road",
              neighbourhood: "Benz Circle",
              city: "Vijayawada (Urban)",
              postcode: "520010",
            },
          },
          // Duplicate label entry should be deduplicated
          {
            lat: "16.4980",
            lon: "80.6562",
            name: "Sri Sai Towers",
            display_name: "Sri Sai Towers, MG Road, Vijayawada Rural, 520010",
            address: {
              building: "Sri Sai Towers",
              road: "MG Road",
              neighbourhood: "Benz Circle",
              city: "Vijayawada Rural",
              postcode: "520010",
            },
          },
          {
            lat: "16.5120",
            lon: "80.6700",
            name: "Sri Sai Enclave",
            display_name: "Sri Sai Enclave, Patamata, Vijayawada, 520010",
            address: {
              building: "Sri Sai Enclave",
              road: "Bandar Road",
              neighbourhood: "Patamata",
              city: "Vijayawada",
              postcode: "520010",
            },
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const res = await suggestAddress(
      new Request(
        "http://localhost/api/geocode/suggest?lat=16.4975&lng=80.6560&q=Sri%20Sai&field=building_street"
      )
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      suggestions: Array<{
        label: string;
        city: string;
        distance_m: number | null;
      }>;
    };
    expect(json.suggestions.length).toBe(2);
    expect(json.suggestions[0].label).toContain("Sri Sai Towers");
    expect(json.suggestions[0].city).toBe("Vijayawada");
    expect(json.suggestions[0].label.toLowerCase()).not.toContain("urban");
    expect(json.suggestions[0].label.toLowerCase()).not.toContain("rural");
    // Sorted closer-first
    expect((json.suggestions[0].distance_m ?? 0)).toBeLessThan(
      json.suggestions[1].distance_m ?? Infinity
    );
  });

  it("returns empty suggestions gracefully when query is 1-2 chars or upstream fails", async () => {
    const shortRes = await suggestAddress(
      new Request("http://localhost/api/geocode/suggest?lat=16.4975&lng=80.6560&q=ab")
    );
    expect(shortRes.status).toBe(200);
    expect(((await shortRes.json()) as { suggestions: unknown[] }).suggestions).toEqual([]);

    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("timeout"));
    const failRes = await suggestAddress(
      new Request("http://localhost/api/geocode/suggest?lat=16.4975&lng=80.6560&q=MG%20Road")
    );
    expect(failRes.status).toBe(200);
    expect(((await failRes.json()) as { suggestions: unknown[] }).suggestions).toEqual([]);
  });

  it("returns nearby quick chips for empty query using reverse geocode and rejects (0, 0)", async () => {
    const badRes = await suggestAddress(
      new Request("http://localhost/api/geocode/suggest?lat=0&lng=0")
    );
    expect(badRes.status).toBe(400);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("nominatim.openstreetmap.org/reverse")) {
        return new Response(
          JSON.stringify({
            display_name: "MG Road, Benz Circle, Vijayawada, 520010",
            address: {
              building: "Trends Mall",
              road: "MG Road",
              neighbourhood: "Benz Circle",
              city: "Vijayawada Urban",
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

    const chipRes = await suggestAddress(
      new Request("http://localhost/api/geocode/suggest?lat=16.4975&lng=80.6560")
    );
    expect(chipRes.status).toBe(200);
    const body = (await chipRes.json()) as {
      suggestions: Array<{ label: string; city: string }>;
    };
    expect(body.suggestions.length).toBeGreaterThanOrEqual(2);
    expect(body.suggestions.some((s) => s.label.includes("Trends Mall"))).toBe(true);
    expect(body.suggestions.every((s) => !s.city.toLowerCase().includes("urban"))).toBe(true);
  });

  it("uses Google Places API (New) with Essentials/Pro-only X-Goog-FieldMask when GOOGLE_MAPS_API_KEY is set", async () => {
    process.env.GOOGLE_MAPS_API_KEY = "test-placeholder-key-not-real";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          places: [
            {
              id: "ChIJtest1",
              displayName: { text: "Trends Mall" },
              formattedAddress: "MG Road, Benz Circle, Vijayawada, 520010, India",
              shortFormattedAddress: "Trends Mall, MG Road, Benz Circle",
              location: { latitude: 16.4988, longitude: 80.654 },
              addressComponents: [
                { longText: "MG Road", types: ["route"] },
                { longText: "Benz Circle", types: ["sublocality_level_1", "sublocality"] },
                { longText: "Vijayawada", types: ["locality"] },
                { longText: "520010", types: ["postal_code"] },
              ],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const res = await suggestAddress(
      new Request("http://localhost/api/geocode/suggest?lat=16.5062&lng=80.6480&q=trends")
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      suggestions: Array<{ label: string; city: string; pincode: string }>;
    };
    expect(body.suggestions.length).toBe(1);
    expect(body.suggestions[0].label).toContain("Trends Mall");
    expect(body.suggestions[0].city).toBe("Vijayawada");
    expect(body.suggestions[0].pincode).toBe("520010");

    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toBe("https://places.googleapis.com/v1/places:searchText");
    const headers = init?.headers as Record<string, string>;
    expect(headers["X-Goog-FieldMask"]).toBe(
      "places.id,places.displayName,places.formattedAddress,places.shortFormattedAddress,places.addressComponents,places.location"
    );
    expect(headers["X-Goog-FieldMask"]).not.toMatch(/rating|reviews|photos|openingHours|websiteUri/);
    expect((body as { provider?: string }).provider).toBe("google");
  });

  it("filters out bare city names when Nominatim returns road='Vijayawada' (Kasturibaipet regression)", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("nominatim.openstreetmap.org/reverse")) {
        return new Response(
          JSON.stringify({
            display_name: "Vijayawada, Patamata Lanka, Andhra Pradesh, 520013",
            address: {
              road: "Vijayawada",
              neighbourhood: "Patamata Lanka",
              city: "Vijayawada",
              state: "Andhra Pradesh",
              postcode: "520013",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify([
          {
            lat: "16.5191",
            lon: "80.6238",
            name: "Vijayawada",
            display_name: "Vijayawada, 520001",
            address: { city: "Vijayawada", postcode: "520001" },
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const res = await suggestAddress(
      new Request("http://localhost/api/geocode/suggest?lat=16.5029&lng=80.6462")
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      provider: string;
      suggestions: Array<{ label: string; building_street: string }>;
    };
    expect(json.provider).toBe("nominatim");
    expect(json.suggestions.every((s) => s.label.toLowerCase() !== "vijayawada")).toBe(true);
    expect(json.suggestions.every((s) => s.label.toLowerCase() !== "vijayawada, 520001")).toBe(true);
    expect(json.suggestions.every((s) => s.building_street.toLowerCase() !== "vijayawada")).toBe(true);
  });

  it("filters out distant Nominatim results (> 25 km away) so local misses never show Hyderabad/Chennai", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            lat: "17.4599",
            lon: "78.5609",
            name: "Kasturibai Hyderabad",
            display_name: "Kasturibai, APHB Colony, Hyderabad, 500040",
            address: { suburb: "APHB Colony", city: "Hyderabad", postcode: "500040" },
          },
          {
            lat: "16.5040",
            lon: "80.6480",
            name: "Kasturibaipet Local",
            display_name: "Kasturibaipet, MG Road, Vijayawada, 520010",
            address: { road: "MG Road", suburb: "Kasturibaipet", city: "Vijayawada", postcode: "520010" },
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const res = await suggestAddress(
      new Request("http://localhost/api/geocode/suggest?lat=16.5029&lng=80.6462&q=kasturibai")
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      provider: string;
      suggestions: Array<{ label: string; distance_m: number }>;
    };
    expect(json.provider).toBe("nominatim");
    expect(json.suggestions.length).toBe(1);
    expect(json.suggestions[0].label).toContain("Kasturibaipet");
    expect(json.suggestions[0].distance_m).toBeLessThanOrEqual(25_000);
  });
});
