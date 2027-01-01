import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { haversineDistanceMeters } from "@/lib/geo";
import {
  computeGst5Paise,
  computeGstInclusivePaise,
  splitCgstSgstPaise,
} from "@/lib/gst";
import { buildTaxInvoice } from "@/lib/orders/tax-invoice";
import { computeOrderSettlementSplit } from "@/lib/payments/payu-split";
import {
  calculateDeliveryFeePaise,
  computeRoadDistanceMeters,
  DELIVERY_BASE_FEE_PAISE,
  DELIVERY_BASE_MAX_METERS,
  DELIVERY_EXTRA_PER_KM_PAISE,
  getPilotConfig,
  getPlatformFeePaise,
  PLATFORM_FEE_PAISE,
} from "@/lib/pricing";
import { evaluatePickupProximity } from "@/lib/restaurant-qr";
import { isInsideServiceZone } from "@/lib/service-zone";

describe("pricing helpers", () => {
  beforeEach(() => {
    delete process.env.GOOGLE_MAPS_API_KEY;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("defaults to ₹0 platform fee and respects PLATFORM_FEE_PAISE env override", () => {
    delete process.env.PLATFORM_FEE_PAISE;
    expect(PLATFORM_FEE_PAISE).toBe(0);
    expect(getPlatformFeePaise()).toBe(0);

    vi.stubEnv("PLATFORM_FEE_PAISE", "600");
    expect(getPlatformFeePaise()).toBe(600);

    vi.stubEnv("PLATFORM_FEE_PAISE", "-50");
    expect(getPlatformFeePaise()).toBe(0);

    vi.stubEnv("PLATFORM_FEE_PAISE", "6.50");
    expect(getPlatformFeePaise()).toBe(0);
  });

  it("calculates exact Ownly km-based delivery fees (₹22 up to 3 km, +₹8/km pro-rated per meter) + 5% GST", () => {
    expect(DELIVERY_BASE_MAX_METERS).toBe(3000);
    expect(DELIVERY_BASE_FEE_PAISE).toBe(2200);
    expect(DELIVERY_EXTRA_PER_KM_PAISE).toBe(800);

    const tiers = [
      { meters: 1000, base: 2200, gst: 110, total: 2310 },
      { meters: 2000, base: 2200, gst: 110, total: 2310 },
      { meters: 3000, base: 2200, gst: 110, total: 2310 },
      { meters: 3001, base: 2201, gst: 110, total: 2311 },
      { meters: 3500, base: 2600, gst: 130, total: 2730 },
      { meters: 4000, base: 3000, gst: 150, total: 3150 },
      { meters: 5000, base: 3800, gst: 190, total: 3990 },
      { meters: 7000, base: 5400, gst: 270, total: 5670 },
      { meters: 7500, base: 5800, gst: 290, total: 6090 },
      { meters: 10000, base: 7800, gst: 390, total: 8190 },
      { meters: 15000, base: 11800, gst: 590, total: 12390 },
    ];
    for (const tier of tiers) {
      const base = calculateDeliveryFeePaise(tier.meters);
      const gst = computeGst5Paise(base);
      expect(base).toBe(tier.base);
      expect(gst).toBe(tier.gst);
      expect(base + gst).toBe(tier.total);
    }

    // Driver earnings = 100% of delivery base (excl. GST) + 100% of tip_paise
    const base3km = calculateDeliveryFeePaise(3000);
    const split3km = computeOrderSettlementSplit({
      food_base_paise: 10000,
      food_subtotal_paise: 10500,
      delivery_base_paise: base3km,
      delivery_fee_paise: computeGstInclusivePaise(base3km),
      platform_fee_paise: 0,
      tip_paise: 2000,
      total_paise: 10500 + 2310 + 2000,
    });
    expect(split3km.driver_delivery_paise).toBe(2200);
    expect(split3km.driver_tip_paise).toBe(2000);
    expect(split3km.driver_delivery_paise + split3km.driver_tip_paise).toBe(4200);

    const base10km = calculateDeliveryFeePaise(10000);
    const split10km = computeOrderSettlementSplit({
      food_base_paise: 10000,
      food_subtotal_paise: 10500,
      delivery_base_paise: base10km,
      delivery_fee_paise: computeGstInclusivePaise(base10km),
      platform_fee_paise: 0,
      tip_paise: 3000,
      total_paise: 10500 + 8190 + 3000,
    });
    expect(split10km.driver_delivery_paise).toBe(7800);
    expect(split10km.driver_tip_paise).toBe(3000);
    expect(split10km.driver_delivery_paise + split10km.driver_tip_paise).toBe(10800);
  });

  it("rejects non-finite distances and clamps/rounds finite distances cleanly", () => {
    expect(() => calculateDeliveryFeePaise(Number.NaN)).toThrow(RangeError);
    expect(() => calculateDeliveryFeePaise(Number.POSITIVE_INFINITY)).toThrow(
      RangeError
    );
    expect(calculateDeliveryFeePaise(-1)).toBe(2200);
    expect(calculateDeliveryFeePaise(3500.4)).toBe(2600);
  });

  it("falls back to Math.round(haversine * 1.25) when GOOGLE_MAPS_API_KEY is unset", async () => {
    const lat1 = 16.4971;
    const lng1 = 80.656;
    const lat2 = 16.5018;
    const lng2 = 80.6485;

    const expected = Math.round(
      haversineDistanceMeters(lat1, lng1, lat2, lng2) * 1.25
    );
    expect(await computeRoadDistanceMeters(lat1, lng1, lat2, lng2)).toBe(
      expected
    );
    expect(await computeRoadDistanceMeters(lat1, lng1, lat1, lng1)).toBe(0);
  });

  it("computes integer-paise 5% GST and exact CGST/SGST split with zero floats", () => {
    expect(computeGst5Paise(18000)).toBe(900);
    expect(computeGstInclusivePaise(18000)).toBe(18900);
    expect(computeGst5Paise(2500)).toBe(125);
    expect(computeGstInclusivePaise(2500)).toBe(2625);
    expect(computeGst5Paise(7500)).toBe(375);
    expect(computeGstInclusivePaise(7500)).toBe(7875);
    // Half-up integer rounding (190 * 5 = 950 -> (950 + 50)/100 = 10)
    expect(computeGst5Paise(190)).toBe(10);
    expect(computeGst5Paise(0)).toBe(0);

    // Odd paisa split always sums back exactly
    expect(splitCgstSgstPaise(125)).toEqual({ cgst_paise: 62, sgst_paise: 63 });
    expect(splitCgstSgstPaise(900)).toEqual({ cgst_paise: 450, sgst_paise: 450 });
  });

  it("builds Section 9(5) Tax Invoice where taxable + CGST + SGST === grand total", () => {
    const invoice = buildTaxInvoice(
      {
        order_code: "FD-INV001",
        delivery_address: "MG Road, Vijayawada",
        food_base_paise: 18000,
        food_gst_paise: 900,
        food_subtotal_paise: 18900,
        delivery_base_paise: 2500,
        delivery_gst_paise: 125,
        delivery_fee_paise: 2625,
        platform_fee_paise: 0,
        total_paise: 21525,
        created_at: "2026-12-25T10:00:00.000Z",
      },
      [
        {
          item_name_snapshot: "Masala Dosa",
          qty: 2,
          unit_base_price_paise: 9000,
          unit_gst_paise: 450,
          unit_price_paise: 9450,
        },
      ],
      { name: "Sri Lakshmi Tiffin Center", area: "Benz Circle" }
    );

    expect(invoice.invoice_number).toBe("INV-FD-INV001");
    expect(invoice.total_taxable_paise).toBe(20500);
    expect(invoice.total_gst_paise).toBe(1025);
    expect(invoice.cgst_paise + invoice.sgst_paise).toBe(1025);
    expect(
      invoice.total_taxable_paise + invoice.cgst_paise + invoice.sgst_paise
    ).toBe(21525);
    expect(invoice.grand_total_paise).toBe(21525);
    expect(invoice.section_9_5_note).toContain("Section 9(5)");
    expect(invoice.operator_legal_name).toBe("MUDUNURI PRASHANTH");
    expect(invoice.udyam_number).toBe("UDYAM-AP-20-0125704");
    expect(invoice.place_of_supply).toBe("Andhra Pradesh (37)");
    expect(invoice.food_sac_code).toBe("996331");
    expect(invoice.delivery_sac_code).toBe("996812");
    expect(invoice.platform_fee_sac_code).toBe("998599");
  });

  it("splits even total GST (375 + 125 = 500p) evenly as 250p CGST / 250p SGST and uses immutable issued_at", () => {
    const invoice = buildTaxInvoice(
      {
        order_code: "FD-EVEN500",
        delivery_address: "Labbipet, Vijayawada",
        food_base_paise: 7500,
        food_gst_paise: 375,
        food_subtotal_paise: 7875,
        delivery_base_paise: 2500,
        delivery_gst_paise: 125,
        delivery_fee_paise: 2625,
        platform_fee_paise: 0,
        total_paise: 10500,
        created_at: "2026-12-25T10:00:00.000Z",
        delivered_at: "2026-12-25T10:25:00.000Z",
        updated_at: "2026-12-26T05:00:00.000Z",
      },
      [
        {
          item_name_snapshot: "Masala Dosa",
          qty: 1,
          unit_base_price_paise: 7500,
          unit_gst_paise: 375,
          unit_price_paise: 7875,
        },
      ],
      { name: "Sri Lakshmi Tiffin Center", area: "Benz Circle" }
    );

    expect(invoice.total_gst_paise).toBe(500);
    expect(invoice.cgst_paise).toBe(250);
    expect(invoice.sgst_paise).toBe(250);
    expect(invoice.issued_at).toBe("2026-12-25T10:25:00.000Z");
  });

  it("defaults service zone to whole Vijayawada (16.5062, 80.6480, 15 km) and honors env overrides", () => {
    delete process.env.SERVICE_CENTER_LAT;
    delete process.env.SERVICE_CENTER_LNG;
    delete process.env.SERVICE_RADIUS_KM;
    delete process.env.PILOT_CENTER_LAT;
    delete process.env.PILOT_CENTER_LNG;
    delete process.env.PILOT_RADIUS_KM;

    const defaults = getPilotConfig();
    expect(defaults).toEqual({
      centerLat: 16.5062,
      centerLng: 80.648,
      radiusKm: 15,
      maxRadiusMeters: 15000,
    });

    // Inside Vijayawada passes
    expect(isInsideServiceZone(16.5003, 80.6481, defaults)).toBe(true); // Benz Circle
    expect(isInsideServiceZone(16.5269, 80.588, defaults)).toBe(true); // Bhavanipuram
    expect(isInsideServiceZone(16.475, 80.706, defaults)).toBe(true); // Poranki

    // Outside Vijayawada blocked
    expect(isInsideServiceZone(17.385, 78.4867, defaults)).toBe(false); // Hyderabad
    expect(isInsideServiceZone(17.6868, 83.2185, defaults)).toBe(false); // Visakhapatnam

    // Configurable via env
    vi.stubEnv("SERVICE_RADIUS_KM", "20");
    expect(getPilotConfig().radiusKm).toBe(20);
    expect(getPilotConfig().maxRadiusMeters).toBe(20000);
  });

  it("preserves FDQR1 200 m pickup QR proximity check and delivery fee math unchanged", () => {
    // 200 m FDQR1 check unchanged
    const inside = evaluatePickupProximity({
      driverLat: 16.5062,
      driverLng: 80.648,
      driverAccuracyM: 15,
      restaurantLat: 16.507,
      restaurantLng: 80.648,
    });
    expect(inside.maxMeters).toBe(200);
    expect(inside.blocked).toBe(false);

    const outside = evaluatePickupProximity({
      driverLat: 16.5062,
      driverLng: 80.648,
      driverAccuracyM: 15,
      restaurantLat: 16.5095,
      restaurantLng: 80.648,
    });
    expect(outside.maxMeters).toBe(200);
    expect(outside.blocked).toBe(true);

    // Ownly km-based fee formula: ₹22.00 up to 3.0 km, +₹8.00/km pro-rated per meter (+5% GST)
    expect(calculateDeliveryFeePaise(3000)).toBe(2200);
    expect(calculateDeliveryFeePaise(7000)).toBe(5400);
    expect(computeGst5Paise(calculateDeliveryFeePaise(7000))).toBe(270);
    expect(computeGstInclusivePaise(calculateDeliveryFeePaise(7000))).toBe(5670);
    expect(calculateDeliveryFeePaise(10000)).toBe(7800);
    expect(computeGst5Paise(calculateDeliveryFeePaise(10000))).toBe(390);
    expect(computeGstInclusivePaise(calculateDeliveryFeePaise(10000))).toBe(8190);
  });
});
