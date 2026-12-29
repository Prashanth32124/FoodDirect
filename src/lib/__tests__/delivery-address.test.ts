import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as validateAddress } from "@/app/api/addresses/validate/route";
import {
  normalizeDbPincode,
  validateStructuredDeliveryAddress,
} from "@/lib/delivery-address";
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

describe("free manual delivery address validation", () => {
  beforeEach(() => {
    resetRateLimitStore();
    resetGeocodeCache();
    vi.restoreAllMocks();
  });

  it("accepts a complete Vijayawada doorstep address and strips Urban/Rural suffixes", () => {
    const res = validateStructuredDeliveryAddress({
      ...VALID_BASE,
      city: "Vijayawada Urban",
    });
    expect(res.valid).toBe(true);
    if (res.valid) {
      expect(res.formattedAddress).toContain("Flat 302");
      expect(res.formattedAddress).toContain("Vijayawada - 520010");
      expect(res.formattedAddress.toLowerCase()).not.toContain("urban");
      expect(res.formattedAddress.toLowerCase()).not.toContain("rural");
      expect(res.dbPincode).toBe("520010");
    }
  });

  it("allows free-form local names, short names, and non-matching cities/areas", () => {
    const customCases = [
      { ...VALID_BASE, house_flat_no: "3", building_street: "" },
      { ...VALID_BASE, house_flat_no: "", building_street: "ABC" },
      { ...VALID_BASE, building_street: "G1", landmark: "" },
      { ...VALID_BASE, city: "Hyderabad", area_locality: "Madhapur" },
      { ...VALID_BASE, city: "Guntur", pincode: "522001" },
      {
        ...VALID_BASE,
        house_flat_no: "",
        building_street: "",
        delivery_address: "Near blue water tank, 2nd lane",
      },
    ];

    for (const payload of customCases) {
      const res = validateStructuredDeliveryAddress(payload);
      expect(res.valid, `expected payload to pass: ${JSON.stringify(payload)}`).toBe(true);
    }
  });

  it("stores valid 6-digit Indian PIN codes and converts blank/non-6-digit pincode to NULL while preserving text in delivery_address", async () => {
    expect(normalizeDbPincode("520010")).toBe("520010");
    expect(normalizeDbPincode("")).toBeNull();
    expect(normalizeDbPincode("   ")).toBeNull();
    expect(normalizeDbPincode("052001")).toBeNull();
    expect(normalizeDbPincode("52001")).toBeNull();
    expect(normalizeDbPincode("abc123")).toBeNull();

    const res = await validateAddress(
      new Request("http://localhost/api/addresses/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...VALID_BASE, pincode: "52001" }),
      })
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      valid: boolean;
      db_pincode: string | null;
      formatted_address: string;
    };
    expect(body.valid).toBe(true);
    expect(body.db_pincode).toBeNull();
    expect(body.formatted_address).toContain("52001");
  });

  it("rejects missing/whitespace-only address text and (0, 0) coordinates with 400", async () => {
    const cases: Array<Record<string, unknown>> = [
      { ...VALID_BASE, house_flat_no: "", building_street: "", delivery_address: "" },
      { ...VALID_BASE, house_flat_no: "   ", building_street: "   ", delivery_address: "   " },
      { ...VALID_BASE, delivery_lat: 0, delivery_lng: 0 },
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
