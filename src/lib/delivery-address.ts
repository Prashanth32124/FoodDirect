import { z } from "zod";

export const LAUNCH_CITY = "Vijayawada";
export const PINCODE_REGEX = /^[1-9][0-9]{5}$/;
export const COARSE_GPS_ACCURACY_METERS = 150;
export const PIN_MATCH_VERIFIED_MAX_METERS = 500;
export const PIN_MATCH_CONFIRM_MAX_METERS = 1500;

export const DUMMY_ADDRESS_TOKENS = new Set([
  "na",
  "n/a",
  "nil",
  "none",
  "null",
  "undefined",
  "test",
  "testing",
  "abc",
  "abcd",
  "xyz",
  "xxx",
  "xxxx",
  "asdf",
  "qwerty",
  "dummy",
  "sample",
  "temp",
  "flat",
  "house",
  "door",
  "landmark",
  "street",
  "road",
  "area",
  "locality",
  "city",
  "home",
  "office",
  "building",
  "no",
  "nothing",
  "same",
  "ok",
  "idk",
]);

const PLACEHOLDER_PHRASES = [
  "flat 302, near sai baba temple",
  "flat/house no., street, landmark",
  "house / street / landmark",
  "enter house",
  "enter flat",
  "enter landmark",
  "enter street",
  "enter building",
  "enter area",
  "gps pin",
  "current location",
  "your address",
  "delivery address",
];

export type LocationSource = "GPS" | "MAP_PIN";

export interface StructuredDeliveryAddressInput {
  house_flat_no: string;
  building_street: string;
  landmark: string;
  area_locality: string;
  city: string;
  pincode: string;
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

function cleanZoneText(value: string): string {
  return value
    .replace(/\(\s*(?:urban|rural)\s*\)/gi, " ")
    .replace(/\b(?:urban|rural)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isJunkOrDummyAddressValue(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "This field is required.";
  }

  const lower = trimmed.toLowerCase();

  // Reject placeholder prefixes or literal placeholder copy
  if (/^(?:e\.?\s?g\.?|example)\b/i.test(lower)) {
    return "Please enter your real address, not example text.";
  }
  if (PLACEHOLDER_PHRASES.some((phrase) => lower.includes(phrase))) {
    return "Please replace placeholder text with your real doorstep details.";
  }

  // Reject punctuation-only junk
  const alnum = lower.replace(/[^a-z0-9]/g, "");
  if (alnum.length < 2) {
    return "Please enter valid letters or numbers.";
  }

  // Reject repeated-character junk (e.g., "aaaa", "----", "zzzz", "0000")
  if (new Set(alnum.split("")).size === 1 && alnum.length >= 2) {
    return "Please enter a real address (repeated characters are not allowed).";
  }
  if (/([^0-9\s])\1{3,}/i.test(lower)) {
    return "Please enter a real address (repeated characters are not allowed).";
  }

  // Reject exact dummy tokens like "n/a", "na", "test", "flat"
  if (DUMMY_ADDRESS_TOKENS.has(lower)) {
    return "Please enter specific doorstep details instead of dummy text.";
  }

  // Reject values where every token is a generic/dummy word (e.g., "test street", "flat door")
  const tokens = lower
    .split(/[\s,.;:#()'-]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length > 0 && tokens.every((t) => DUMMY_ADDRESS_TOKENS.has(t))) {
    return "Please provide real, specific doorstep details.";
  }

  return null;
}

const houseFlatSchema = z
  .string()
  .trim()
  .min(2, "Enter house/flat/door number (min 2 characters).")
  .max(60, "House/flat number is too long (max 60 characters).")
  .regex(
    /^[A-Za-z0-9\s/.,#&()'-]+$/,
    "Use only letters, numbers, and common address symbols."
  )
  .superRefine((val, ctx) => {
    const alnumCount = (val.match(/[A-Za-z0-9]/g) ?? []).length;
    if (alnumCount < 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "House/flat number must include at least 2 letters or numbers.",
      });
      return;
    }
    const junk = isJunkOrDummyAddressValue(val);
    if (junk) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: junk });
    }
  });

const buildingStreetSchema = z
  .string()
  .trim()
  .min(4, "Enter apartment/building/street name (min 4 characters).")
  .max(120, "Building/street name is too long (max 120 characters).")
  .superRefine((val, ctx) => {
    const junk = isJunkOrDummyAddressValue(val);
    if (junk) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: junk });
    }
  });

const landmarkSchema = z
  .string()
  .trim()
  .min(4, "Enter a clear nearby landmark (min 4 characters).")
  .max(120, "Landmark is too long (max 120 characters).")
  .superRefine((val, ctx) => {
    const junk = isJunkOrDummyAddressValue(val);
    if (junk) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: junk });
    }
  });

const areaLocalitySchema = z
  .string()
  .trim()
  .min(3, "Enter area or locality (min 3 characters).")
  .max(80, "Area/locality is too long (max 80 characters).")
  .superRefine((val, ctx) => {
    const letterCount = (val.match(/[A-Za-z]/g) ?? []).length;
    if (letterCount < 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Area/locality must contain at least 2 letters.",
      });
      return;
    }
    const junk = isJunkOrDummyAddressValue(val);
    if (junk) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: junk });
    }
  });

const citySchema = z
  .string()
  .trim()
  .min(3, "City is required.")
  .max(60, "City name is too long.")
  .refine((val) => val.toLowerCase() === LAUNCH_CITY.toLowerCase(), {
    message: `Delivery is currently available only in ${LAUNCH_CITY}.`,
  });

const pincodeSchema = z
  .string()
  .trim()
  .regex(PINCODE_REGEX, "Enter a valid 6-digit Indian PIN code (e.g. 520010).");

export const structuredDeliveryAddressSchema = z
  .object({
    house_flat_no: houseFlatSchema,
    building_street: buildingStreetSchema,
    landmark: landmarkSchema,
    area_locality: areaLocalitySchema,
    city: citySchema,
    pincode: pincodeSchema,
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
  >
): string {
  const parts = [
    cleanZoneText(addr.house_flat_no),
    cleanZoneText(addr.building_street),
    addr.landmark?.trim() ? `Near ${cleanZoneText(addr.landmark).replace(/^near\s+/i, "")}` : "",
    cleanZoneText(addr.area_locality),
    `${cleanZoneText(addr.city)} - ${addr.pincode.trim()}`,
  ].filter(Boolean);
  return parts.join(", ");
}

export function validateStructuredDeliveryAddress(input: unknown):
  | {
      valid: true;
      data: ValidatedDeliveryAddress;
      formattedAddress: string;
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
      Object.values(fieldErrors)[0] ?? "Please complete all required delivery address fields.";
    return { valid: false, fieldErrors, message: firstMessage };
  }

  return {
    valid: true,
    data: {
      ...parsed.data,
      city: LAUNCH_CITY,
    },
    formattedAddress: formatStructuredDeliveryAddress({
      ...parsed.data,
      city: LAUNCH_CITY,
    }),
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
