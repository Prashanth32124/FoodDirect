/**
 * Integer-paise-only currency utilities for Food Direct.
 *
 * Non-negotiable rule (AGENTS.md #1):
 * Store and compute all money in integer PAISE (e.g. ₹180.50 = 18050).
 * Never use floating-point arithmetic for currency.
 */

const RUPEE_INPUT_REGEX = /^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/;
const MAX_SAFE_PAISE = BigInt(Number.MAX_SAFE_INTEGER);
const INDIAN_NUMBER_FORMAT = new Intl.NumberFormat("en-IN");

function assertSafeInteger(value: unknown, label: string): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new RangeError(`${label} must be a safe integer in paise.`);
  }
}

function splitPaise(paise: number): {
  isNegative: boolean;
  wholeRupees: bigint;
  fracStr: string;
} {
  assertSafeInteger(paise, "paise");
  const isNegative = paise < 0;
  const absPaise = isNegative ? -BigInt(paise) : BigInt(paise);
  const wholeRupees = absPaise / BigInt(100);
  const fracPaise = absPaise % BigInt(100);
  return {
    isNegative,
    wholeRupees,
    fracStr: fracPaise.toString().padStart(2, "0"),
  };
}

/**
 * Asserts that `value` is a strictly positive safe integer (in paise).
 */
export function assertPositiveInt(
  value: unknown,
  label = "amount"
): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive safe integer in paise.`);
  }
}

/**
 * Converts integer paise to a fixed 2-decimal rupee string using pure integer math.
 * Example: 18050 -> "180.50", 5 -> "0.05", -105 -> "-1.05"
 */
export function paiseToRupees(paise: number): string {
  const { isNegative, wholeRupees, fracStr } = splitPaise(paise);
  const sign = isNegative ? "-" : "";
  return `${sign}${wholeRupees.toString()}.${fracStr}`;
}

/**
 * Parses a non-negative rupee string into exact integer paise without floating-point math.
 * Example: "180.50" -> 18050, "180.5" -> 18050, "180" -> 18000, ".50" -> 50
 */
export function rupeesToPaise(rupees: string): number {
  if (typeof rupees !== "string") {
    throw new TypeError("rupees must be a string.");
  }

  const trimmed = rupees.trim();
  if (!RUPEE_INPUT_REGEX.test(trimmed)) {
    throw new RangeError(
      `Invalid rupee amount "${rupees}". Expected a non-negative number with up to 2 decimal places.`
    );
  }

  const [wholePart = "0", fracPart = ""] = trimmed.split(".");
  const whole = wholePart.length > 0 ? wholePart : "0";
  const frac = fracPart.padEnd(2, "0");

  const paiseBigInt = BigInt(whole) * BigInt(100) + BigInt(frac);
  if (paiseBigInt > MAX_SAFE_PAISE) {
    throw new RangeError(`Rupee amount "${rupees}" exceeds safe integer paise range.`);
  }

  return Number(paiseBigInt);
}

/**
 * Formats integer paise as Indian Rupees (INR) with en-IN digit grouping.
 * Example: 18050 -> "₹180.50", 12345678 -> "₹1,23,456.78", -505 -> "-₹5.05"
 */
export function formatINR(paise: number): string {
  const { isNegative, wholeRupees, fracStr } = splitPaise(paise);
  const sign = isNegative ? "-" : "";
  return `${sign}₹${INDIAN_NUMBER_FORMAT.format(wholeRupees)}.${fracStr}`;
}
