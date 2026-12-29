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

export function isNullIsland(lat: number, lng: number): boolean {
  return Math.abs(lat) < 1e-6 && Math.abs(lng) < 1e-6;
}

export function normalizeDbPincode(raw: string | null | undefined): string | null {
  const cleaned = (raw ?? "").trim();
  if (!cleaned) return null;
  return PINCODE_REGEX.test(cleaned) ? cleaned : null;
}

export function stripZoneLabels(value: string | undefined | null): string {
  if (!value) return "";
  return value
    .replace(/\(\s*(?:urban|rural)\s*\)/gi, " ")
    .replace(/\b(?:urban|rural)\b/gi, " ")
    .replace(/\s*,\s*,+/g, ", ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,;-]+|[\s,;-]+$/g, "")
    .trim();
}

export const structuredDeliveryAddressSchema = z
  .object({
    house_flat_no: z.string().trim().max(120).optional().default(""),
    building_street: z.string().trim().max(200).optional().default(""),
    landmark: z.string().trim().max(200).optional().default(""),
    area_locality: z.string().trim().max(120).optional().default(""),
    city: z.string().trim().max(80).optional().default(""),
    pincode: z.string().trim().max(20).optional().default(""),
    delivery_address: z.string().trim().max(400).optional().default(""),
    delivery_lat: z.number().finite().min(-90).max(90),
    delivery_lng: z.number().finite().min(-180).max(180),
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
  const house = stripZoneLabels(addr.house_flat_no);
  const street = stripZoneLabels(addr.building_street);
  const rawLandmark = stripZoneLabels(addr.landmark);
  const landmark = rawLandmark
    ? `Near ${rawLandmark.replace(/^near\s+/i, "")}`
    : "";
  const area = stripZoneLabels(addr.area_locality);
  const city = stripZoneLabels(addr.city);
  const pincode = (addr.pincode ?? "").trim();

  const cityPin = [city, pincode].filter(Boolean).join(" - ");
  const parts = [house, street, landmark, area, cityPin].filter(Boolean);

  if (parts.length > 0) {
    return parts.join(", ");
  }
  return stripZoneLabels(addr.delivery_address);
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
    return source === "MAP_PIN"
      ? `Map Pin (GPS ±${rounded}m)`
      : `GPS ±${rounded}m`;
  }
  return source === "GPS" ? "GPS Pin" : "Map Pin";
}
