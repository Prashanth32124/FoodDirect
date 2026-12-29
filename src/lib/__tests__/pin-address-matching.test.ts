import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as validateAddress } from "@/app/api/addresses/validate/route";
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

function mockGeocoder(opts: {
  revCity?: string;
  revPostcode?: string;
  revStatus?: number;
  fwdLat?: number;
  fwdLng?: number;
  fwdStatus?: number;
}) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes("nominatim.openstreetmap.org/reverse")) {
      if (opts.revStatus && opts.revStatus >= 400) {
        return new Response("error", { status: opts.revStatus });
      }
      return new Response(
        JSON.stringify({
          display_name: `MG Road, Benz Circle, ${opts.revCity ?? "Vijayawada"}, Andhra Pradesh, ${opts.revPostcode ?? "520010"}`,
          address: {
            road: "MG Road",
            neighbourhood: "Benz Circle",
            city: opts.revCity ?? "Vijayawada",
            state: "Andhra Pradesh",
            postcode: opts.revPostcode ?? "520010",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.includes("nominatim.openstreetmap.org/search")) {
      if (opts.fwdStatus && opts.fwdStatus >= 400) {
        return new Response("error", { status: opts.fwdStatus });
      }
      if (opts.fwdLat === undefined || opts.fwdLng === undefined) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify([
          {
            lat: String(opts.fwdLat),
            lon: String(opts.fwdLng),
            display_name: "MG Road, Benz Circle, Vijayawada, 520010",
            address: { city: "Vijayawada", postcode: "520010" },
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response("fallback down", { status: 503 });
  });
}

describe("strict pin-to-address matching", () => {
  beforeEach(() => {
    resetRateLimitStore();
    resetGeocodeCache();
    delete process.env.GOOGLE_MAPS_API_KEY;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("blocks with 400 PIN_CITY_MISMATCH when reverse-geocoded pin is outside Vijayawada", async () => {
    mockGeocoder({ revCity: "Hyderabad", revPostcode: "500001" });
    const res = await validateAddress(
      new Request("http://localhost/api/addresses/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(BASE_ADDRESS),
      })
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("PIN_CITY_MISMATCH");
  });

  it("blocks with 400 PIN_PINCODE_MISMATCH when typed PIN code differs from reverse-geocoded pin", async () => {
    mockGeocoder({ revCity: "Vijayawada", revPostcode: "520001" });
    const res = await validateAddress(
      new Request("http://localhost/api/addresses/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(BASE_ADDRESS),
      })
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("PIN_PINCODE_MISMATCH");
  });

  it("blocks with 400 PIN_ADDRESS_MISMATCH when forward-geocoded address is > 1.5 km from pin", async () => {
    // ~2.2 km north of pin
    mockGeocoder({
      revCity: "Vijayawada",
      revPostcode: "520010",
      fwdLat: 16.5175,
      fwdLng: 80.656,
    });
    const res = await validateAddress(
      new Request("http://localhost/api/addresses/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(BASE_ADDRESS),
      })
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("PIN_ADDRESS_MISMATCH");
  });

  it("requires explicit pin confirmation between 500 m and 1.5 km", async () => {
    // ~0.9 km north of pin
    mockGeocoder({
      revCity: "Vijayawada",
      revPostcode: "520010",
      fwdLat: 16.5055,
      fwdLng: 80.656,
    });
    const unconfirmed = await validateAddress(
      new Request("http://localhost/api/addresses/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...BASE_ADDRESS, pin_mismatch_confirmed: false }),
      })
    );
    expect(unconfirmed.status).toBe(200);
    const uJson = (await unconfirmed.json()) as {
      valid: boolean;
      verification: { match_status: string };
    };
    expect(uJson.valid).toBe(false);
    expect(uJson.verification.match_status).toBe("CONFIRM_REQUIRED");

    const confirmed = await validateAddress(
      new Request("http://localhost/api/addresses/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...BASE_ADDRESS, pin_mismatch_confirmed: true }),
      })
    );
    expect(confirmed.status).toBe(200);
    const cJson = (await confirmed.json()) as {
      valid: boolean;
      verification: { match_status: string };
    };
    expect(cJson.valid).toBe(true);
    expect(cJson.verification.match_status).toBe("CONFIRM_REQUIRED");
  });

  it("returns VERIFIED match when pin is within 500 m of typed address", async () => {
    mockGeocoder({
      revCity: "Vijayawada",
      revPostcode: "520010",
      fwdLat: 16.4985,
      fwdLng: 80.6565,
    });
    const res = await validateAddress(
      new Request("http://localhost/api/addresses/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(BASE_ADDRESS),
      })
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      valid: boolean;
      verification: { match_status: string; distance_meters: number };
    };
    expect(json.valid).toBe(true);
    expect(json.verification.match_status).toBe("VERIFIED");
    expect(json.verification.distance_meters).toBeLessThanOrEqual(500);
  });

  it("gracefully warns GEOCODER_UNAVAILABLE when external geocoder fails without bypassing validation", async () => {
    mockGeocoder({ revStatus: 503, fwdStatus: 503 });
    const res = await validateAddress(
      new Request("http://localhost/api/addresses/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(BASE_ADDRESS),
      })
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      valid: boolean;
      verification: { match_status: string };
    };
    expect(json.valid).toBe(true);
    expect(json.verification.match_status).toBe("GEOCODER_UNAVAILABLE");
  });
});
