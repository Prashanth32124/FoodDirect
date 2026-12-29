import { z } from "zod";

export const LAUNCH_CITY = "Vijayawada";
export const PINCODE_REGEX = /^[1-9][0-9]{5}$/;
export const COARSE_GPS_ACCURACY_METERS = 150;

export type LocationSource = "GPS" | "MAP_PIN";

export interface StructuredDeliveryAddressInput {
  house_flat_no?: string;
  building_street?: string;
  landmark?: string;
  area_locality?: string;
  city?: string;
  pincode?: string;
  delivery_address?: string;
  delivery_lat: number;
  delivery_lng: number;
  delivery_accuracy_m?: number | null;
  location_source?: LocationSource;
  pin_mismatch_confirmed?: boolean;
}

export interface StructuredAddressFieldsOnly {
  house_flat_no?: string | null;
  building_street?: string | null;
  landmark?: string | null;
  area_locality?: string | null;
  city?: string | null;
  pincode?: string | null;
  delivery_accuracy_m?: number | null;
  location_source?: LocationSource | null;
  delivery_address?: string | null;
}

export function isNullIsland(lat: number, lng: number): boolean {
  return Math.abs(lat) < 1e-6 && Math.abs(lng) < 1e-6;
}

/**
 * Normalizes a free-text pincode for `public.orders.pincode` which enforces
 * `CHECK (pincode IS NULL OR pincode ~ '^[1-9][0-9]{5}$')` (migration 016).
 * Preserves whatever the user typed inside `delivery_address` separately.
 */
export function normalizeDbPincode(raw: string | null | undefined): string | null {
  const cleaned = (raw ?? "").trim();
  if (!cleaned) return null;
  return PINCODE_REGEX.test(cleaned) ? cleaned : null;
}

function cleanZoneText(value: string): string {
  return value
    .replace(/\(\s*(?:urban|rural)\s*\)/gi, " ")
    .replace(/\b(?:urban|rural)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function nullableTrimmed(value: string | undefined | null): string | null {
  const cleaned = cleanZoneText(value ?? "");
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Free manual entry schema:
 * - Always requires valid non-zero GPS/map pin coordinates for driver navigation.
 * - Requires basic non-empty delivery text (`house_flat_no`, `building_street`,
 *   or `delivery_address` non-empty after `.trim()`).
 * - Never blocks on local/custom names, short names, city mismatch, or pincode format.
 */
export const structuredDeliveryAddressSchema = z
  .object({
    house_flat_no: z.string().trim().max(120).optional().default(""),
    building_street: z.string().trim().max(200).optional().default(""),
    landmark: z.string().trim().max(200).optional().default(""),
    area_locality: z.string().trim().max(120).optional().default(""),
    city: z.string().trim().max(80).optional().default(""),
    pincode: z.string().trim().max(20).optional().default(""),
    delivery_address: z.string().trim().max(400).optional().default(""),
    delivery_lat: z
      .number()
      .finite("Valid latitude is required.")
      .min(-90, "Latitude must be between -90 and 90.")
      .max(90, "Latitude must be between -90 and 90."),
    delivery_lng: z
      .number()
      .finite("Valid longitude is required.")
      .min(-180, "Longitude must be between -180 and 180.")
      .max(180, "Longitude must be between -180 and 180."),
    delivery_accuracy_m: z
      .number()
      .finite()
      .min(0)
      .max(100_000)
      .nullable()
      .optional(),
    location_source: z.enum(["GPS", "MAP_PIN"]).optional().default("MAP_PIN"),
    pin_mismatch_confirmed: z.boolean().optional().default(false),
  })
  .superRefine((data, ctx) => {
    if (isNullIsland(data.delivery_lat, data.delivery_lng)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["delivery_lat"],
        message: "Please pin your real delivery location on the map (cannot be 0, 0).",
      });
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["delivery_lng"],
        message: "Please pin your real delivery location on the map (cannot be 0, 0).",
      });
    }

    const hasBasicText = Boolean(
      data.house_flat_no.trim() ||
        data.building_street.trim() ||
        data.delivery_address.trim()
    );
    if (!hasBasicText) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["house_flat_no"],
        message: "Enter your flat/house number or building/street name so your rider can find you.",
      });
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["building_street"],
        message: "Enter your flat/house number or building/street name so your rider can find you.",
      });
    }
  });

export type ValidatedDeliveryAddress = z.infer<
  typeof structuredDeliveryAddressSchema
>;

export function formatStructuredDeliveryAddress(
  addr: Pick<
    StructuredDeliveryAddressInput,
    | "house_flat_no"
    | "building_street"
    | "landmark"
    | "area_locality"
    | "city"
    | "pincode"
    | "delivery_address"
  >
): string {
  const house = cleanZoneText(addr.house_flat_no ?? "");
  const street = cleanZoneText(addr.building_street ?? "");
  const rawLandmark = cleanZoneText(addr.landmark ?? "");
  const landmark = rawLandmark
    ? `Near ${rawLandmark.replace(/^near\s+/i, "")}`
    : "";
  const area = cleanZoneText(addr.area_locality ?? "");
  const city = cleanZoneText(addr.city ?? "");
  const pincode = (addr.pincode ?? "").trim();

  const cityPin = [city, pincode].filter(Boolean).join(" - ");
  const parts = [house, street, landmark, area, cityPin].filter(Boolean);

  if (parts.length > 0) {
    return parts.join(", ");
  }
  return cleanZoneText(addr.delivery_address ?? "");
}

export function toNullableOrderAddressColumns(addr: ValidatedDeliveryAddress) {
  return {
    house_flat_no: nullableTrimmed(addr.house_flat_no),
    building_street: nullableTrimmed(addr.building_street),
    landmark: nullableTrimmed(addr.landmark),
    area_locality: nullableTrimmed(addr.area_locality),
    city: nullableTrimmed(addr.city),
    pincode: normalizeDbPincode(addr.pincode),
    delivery_accuracy_m: addr.delivery_accuracy_m ?? null,
    location_source: addr.location_source ?? "MAP_PIN",
  };
}

export function validateStructuredDeliveryAddress(input: unknown):
  | {
      valid: true;
      data: ValidatedDeliveryAddress;
      formattedAddress: string;
      dbPincode: string | null;
    }
  | {
      valid: false;
      fieldErrors: Record<string, string>;
      message: string;
    } {
  const parsed = structuredDeliveryAddressSchema.safeParse(input);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] ? String(issue.path[0]) : "address";
      if (!fieldErrors[key]) {
        fieldErrors[key] = issue.message;
      }
    }
    const firstMessage =
      Object.values(fieldErrors)[0] ??
      "Please drop a valid map pin and enter your flat/house or building details.";
    return { valid: false, fieldErrors, message: firstMessage };
  }

  return {
    valid: true,
    data: parsed.data,
    formattedAddress: formatStructuredDeliveryAddress(parsed.data),
    dbPincode: normalizeDbPincode(parsed.data.pincode),
  };
}

export function hasStructuredAddress(
  addr: StructuredAddressFieldsOnly
): boolean {
  return Boolean(
    addr.house_flat_no?.trim() ||
      addr.building_street?.trim() ||
      addr.landmark?.trim() ||
      addr.area_locality?.trim() ||
      addr.pincode?.trim()
  );
}

export function buildGoogleMapsTwoWheelerUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
    `${lat},${lng}`
  )}&travelmode=two-wheeler`;
}

export function formatAccuracyBadge(
  accuracyM: number | null | undefined,
  source: LocationSource | null | undefined
): string {
  if (typeof accuracyM === "number" && Number.isFinite(accuracyM) && accuracyM >= 0) {
    const rounded = Math.round(accuracyM);
    if (source === "MAP_PIN") {
      return `Map Pin (GPS ±${rounded}m)`;
    }
    return `GPS ±${rounded}m`;
  }
  return source === "GPS" ? "GPS Pin" : "Map Pin";
}
