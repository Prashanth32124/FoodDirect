export const FOOD_GST_RATE_PERCENT = 5;
export const DELIVERY_GST_RATE_PERCENT = 5;

function assertNonNegativeSafeInt(value: number, label: string): void {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    throw new RangeError(`${label} must be a non-negative safe integer.`);
  }
}

/**
 * Pure integer half-up 5% GST calculation (zero floating-point currency math).
 * Example: 18000 -> 900, 2500 -> 125, 190 -> Math.floor((950 + 50) / 100) = 10.
 */
export function computeGst5Paise(basePaise: number): number {
  assertNonNegativeSafeInt(basePaise, "basePaise");
  return Math.floor((basePaise * 5 + 50) / 100);
}

/**
 * Returns the customer-facing GST-inclusive price in integer paise.
 * Example: 18000 (₹180.00) -> 18900 (₹189.00).
 */
export function computeGstInclusivePaise(basePaise: number): number {
  return basePaise + computeGst5Paise(basePaise);
}

/**
 * Splits total 5% GST into CGST 2.5% and SGST 2.5% in integer paise,
 * guaranteeing `cgst_paise + sgst_paise === gstPaise` even for odd paise.
 */
export function splitCgstSgstPaise(gstPaise: number): {
  cgst_paise: number;
  sgst_paise: number;
} {
  assertNonNegativeSafeInt(gstPaise, "gstPaise");
  const cgstPaise = Math.floor(gstPaise / 2);
  const sgstPaise = gstPaise - cgstPaise;
  return {
    cgst_paise: cgstPaise,
    sgst_paise: sgstPaise,
  };
}
