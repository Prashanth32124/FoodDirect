import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as validateAddress } from "@/app/api/addresses/validate/route";
import { validateStructuredDeliveryAddress } from "@/lib/delivery-address";
import { resetGeocodeCache } from "@/lib/geocode-cache";
import { resetRateLimitStore } from "@/lib/rate-limit";

const VALID_BASE = {
  house_flat_no: "Flat 302",
  building_street: "Sri Sai Residency, MG Road",
  landmark: "Opposite Joyalukkas",
  area_locality: "Benz Circle",
  city: "Vijayawada",
  pincode: "520010",
  delivery_lat: 16.4975,
  delivery_lng: 80.656,
  delivery_accuracy_m: 14,
  location_source: "GPS" as const,
};

describe("strict structured delivery address validation", () => {
  beforeEach(() => {
    resetRateLimitStore();
    resetGeocodeCache();
    vi.restoreAllMocks();
  });

  it("accepts a complete, realistic Vijayawada doorstep address", () => {
    const res = validateStructuredDeliveryAddress(VALID_BASE);
    expect(res.valid).toBe(true);
    if (res.valid) {
      expect(res.formattedAddress).toContain("Flat 302");
      expect(res.formattedAddress).toContain("Vijayawada - 520010");
      expect(res.formattedAddress.toLowerCase()).not.toContain("urban");
      expect(res.formattedAddress.toLowerCase()).not.toContain("rural");
    }
  });

  it("rejects empty, whitespace, repeated-character, placeholder, and dummy inputs", () => {
    const badValues = [
      "",
      "   ",
      "aaaa",
      "----",
      "zzzz",
      "0000",
      "na",
      "n/a",
      "nil",
      "none",
      "test",
      "abc",
      "xxx",
      "flat",
      "house",
      "door",
      "landmark",
      "street",
      "road",
      "test street",
      "e.g. Flat 302",
      "Flat 302, Near Sai Baba Temple",
    ];

    for (const val of badValues) {
      const res = validateStructuredDeliveryAddress({
        ...VALID_BASE,
        building_street: val,
      });
      expect(res.valid, `expected "${val}" to be rejected`).toBe(false);
    }
  });

  it("rejects invalid PIN codes, non-Vijayawada cities, and (0, 0) coordinates with 400", async () => {
    const cases: Array<Record<string, unknown>> = [
      { ...VALID_BASE, pincode: "052001" },
      { ...VALID_BASE, pincode: "52001" },
      { ...VALID_BASE, pincode: "abc123" },
      { ...VALID_BASE, city: "Hyderabad" },
      { ...VALID_BASE, city: "Vijayawada Urban" },
      { ...VALID_BASE, delivery_lat: 0, delivery_lng: 0 },
      { ...VALID_BASE, house_flat_no: "a" },
      { ...VALID_BASE, landmark: "ab" },
      { ...VALID_BASE, area_locality: "xy" },
    ];

    for (const payload of cases) {
      const res = await validateAddress(
        new Request("http://localhost/api/addresses/validate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        })
      );
      expect(res.status).toBe(400);
      const body = (await res.json()) as {
        code: string;
        field_errors?: Record<string, string>;
      };
      expect(body.code).toBe("INVALID_ADDRESS");
      expect(Object.keys(body.field_errors ?? {}).length).toBeGreaterThan(0);
    }
  });
});
