import { describe, expect, it } from "vitest";
import { haversineDistanceMeters, isWithinDistanceMeters } from "@/lib/geo";

const PILOT_CENTER = { lat: 16.4971, lng: 80.656 };

describe("haversineDistanceMeters", () => {
  it("returns 0 for identical coordinates", () => {
    expect(
      haversineDistanceMeters(
        PILOT_CENTER.lat,
        PILOT_CENTER.lng,
        PILOT_CENTER.lat,
        PILOT_CENTER.lng
      )
    ).toBe(0);
  });

  it("measures short-range pilot distances accurately around the 80m QR threshold", () => {
    const insideMeters = haversineDistanceMeters(
      PILOT_CENTER.lat,
      PILOT_CENTER.lng,
      16.49755,
      PILOT_CENTER.lng
    );
    expect(insideMeters).toBeGreaterThan(45);
    expect(insideMeters).toBeLessThan(55);

    const outsideMeters = haversineDistanceMeters(
      PILOT_CENTER.lat,
      PILOT_CENTER.lng,
      16.4981,
      PILOT_CENTER.lng
    );
    expect(outsideMeters).toBeGreaterThan(105);
    expect(outsideMeters).toBeLessThan(118);
  });

  it("computes accurate inter-city distance (Vijayawada to Hyderabad)", () => {
    const distance = haversineDistanceMeters(16.5062, 80.648, 17.385, 78.4867);
    expect(distance).toBeGreaterThan(249_000);
    expect(distance).toBeLessThan(253_000);
  });

  it("is symmetric", () => {
    const d1 = haversineDistanceMeters(16.4971, 80.656, 16.5062, 80.648);
    const d2 = haversineDistanceMeters(16.5062, 80.648, 16.4971, 80.656);
    expect(Math.abs(d1 - d2)).toBeLessThan(1e-9);
  });

  it("rejects out-of-range or non-finite coordinates", () => {
    expect(() => haversineDistanceMeters(91, 80, 16, 80)).toThrow(RangeError);
    expect(() => haversineDistanceMeters(-91, 80, 16, 80)).toThrow(RangeError);
    expect(() => haversineDistanceMeters(16, 181, 16, 80)).toThrow(RangeError);
    expect(() => haversineDistanceMeters(16, -181, 16, 80)).toThrow(RangeError);
    expect(() => haversineDistanceMeters(Number.NaN, 80, 16, 80)).toThrow(
      RangeError
    );
    expect(() =>
      haversineDistanceMeters(16, Number.POSITIVE_INFINITY, 16, 80)
    ).toThrow(RangeError);
  });
});

describe("isWithinDistanceMeters", () => {
  it("checks inclusive proximity against maxMeters", () => {
    expect(
      isWithinDistanceMeters(
        PILOT_CENTER.lat,
        PILOT_CENTER.lng,
        16.49755,
        PILOT_CENTER.lng,
        80
      )
    ).toBe(true);

    expect(
      isWithinDistanceMeters(
        PILOT_CENTER.lat,
        PILOT_CENTER.lng,
        16.4981,
        PILOT_CENTER.lng,
        80
      )
    ).toBe(false);

    expect(
      isWithinDistanceMeters(
        PILOT_CENTER.lat,
        PILOT_CENTER.lng,
        PILOT_CENTER.lat,
        PILOT_CENTER.lng,
        0
      )
    ).toBe(true);
  });

  it("rejects negative or non-finite maxMeters", () => {
    expect(() =>
      isWithinDistanceMeters(
        PILOT_CENTER.lat,
        PILOT_CENTER.lng,
        PILOT_CENTER.lat,
        PILOT_CENTER.lng,
        -1
      )
    ).toThrow(RangeError);
    expect(() =>
      isWithinDistanceMeters(
        PILOT_CENTER.lat,
        PILOT_CENTER.lng,
        PILOT_CENTER.lat,
        PILOT_CENTER.lng,
        Number.NaN
      )
    ).toThrow(RangeError);
  });
});
