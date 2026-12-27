import { describe, expect, it } from "vitest";
import {
  assertPositiveInt,
  formatINR,
  paiseToRupees,
  rupeesToPaise,
} from "@/lib/money";

describe("assertPositiveInt", () => {
  it("accepts positive safe integers", () => {
    expect(() => assertPositiveInt(1)).not.toThrow();
    expect(() => assertPositiveInt(18050)).not.toThrow();
    expect(() => assertPositiveInt(Number.MAX_SAFE_INTEGER)).not.toThrow();
  });

  it("rejects zero, negatives, floats, non-finite numbers, unsafe ints, and non-numbers", () => {
    const invalid: unknown[] = [
      0,
      -1,
      -18050,
      18.5,
      0.01,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      "100",
      null,
      undefined,
      {},
    ];

    for (const value of invalid) {
      expect(() => assertPositiveInt(value, "price")).toThrow(RangeError);
    }
  });
});

describe("paiseToRupees", () => {
  it("converts integer paise to fixed 2-decimal strings using integer math", () => {
    expect(paiseToRupees(18050)).toBe("180.50");
    expect(paiseToRupees(0)).toBe("0.00");
    expect(paiseToRupees(5)).toBe("0.05");
    expect(paiseToRupees(100)).toBe("1.00");
    expect(paiseToRupees(123456789)).toBe("1234567.89");
    expect(paiseToRupees(-105)).toBe("-1.05");
    expect(paiseToRupees(-5)).toBe("-0.05");
  });

  it("rejects floats, NaN, and unsafe integers", () => {
    expect(() => paiseToRupees(180.5)).toThrow(RangeError);
    expect(() => paiseToRupees(Number.NaN)).toThrow(RangeError);
    expect(() => paiseToRupees(Number.MAX_SAFE_INTEGER + 1)).toThrow(RangeError);
  });
});

describe("rupeesToPaise", () => {
  it("parses valid rupee strings into exact integer paise without float drift", () => {
    expect(rupeesToPaise("180.50")).toBe(18050);
    expect(rupeesToPaise("180.5")).toBe(18050);
    expect(rupeesToPaise("180")).toBe(18000);
    expect(rupeesToPaise("0")).toBe(0);
    expect(rupeesToPaise("0.00")).toBe(0);
    expect(rupeesToPaise("0.05")).toBe(5);
    expect(rupeesToPaise(".50")).toBe(50);
    expect(rupeesToPaise(".5")).toBe(50);
    expect(rupeesToPaise(" 42.10 ")).toBe(4210);
    expect(rupeesToPaise("19.99")).toBe(1999);
    expect(rupeesToPaise("0.1")).toBe(10);
    expect(rupeesToPaise("0.2")).toBe(20);
  });

  it("round-trips cleanly with paiseToRupees", () => {
    const samples = [0, 1, 5, 10, 99, 100, 1999, 18050, 12345678, 999999999];
    for (const paise of samples) {
      expect(rupeesToPaise(paiseToRupees(paise))).toBe(paise);
    }
  });

  it("rejects invalid formats, negatives, extra decimals, and overflows", () => {
    const invalid = [
      "",
      "   ",
      ".",
      "-5",
      "-0.01",
      "+5",
      "10.123",
      "1e2",
      "₹100",
      "1,000.00",
      "100.",
      "abc",
      "99999999999999999",
    ];

    for (const input of invalid) {
      expect(() => rupeesToPaise(input)).toThrow(RangeError);
    }

    expect(() => rupeesToPaise(100 as unknown as string)).toThrow(TypeError);
  });
});

describe("formatINR", () => {
  it("formats integer paise with INR symbol and en-IN digit grouping", () => {
    expect(formatINR(18050)).toBe("₹180.50");
    expect(formatINR(0)).toBe("₹0.00");
    expect(formatINR(5)).toBe("₹0.05");
    expect(formatINR(12345678)).toBe("₹1,23,456.78");
    expect(formatINR(1000000000)).toBe("₹1,00,00,000.00");
    expect(formatINR(-18050)).toBe("-₹180.50");
    expect(formatINR(-5)).toBe("-₹0.05");
  });

  it("rejects non-integers", () => {
    expect(() => formatINR(18.5)).toThrow(RangeError);
    expect(() => formatINR(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});
