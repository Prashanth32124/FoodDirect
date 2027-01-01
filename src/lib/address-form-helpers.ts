import { isNullIsland, type LocationSource } from "@/lib/delivery-address";
import {
  DEFAULT_SERVICE_CENTER_LAT,
  DEFAULT_SERVICE_CENTER_LNG,
} from "@/lib/service-zone";

export const DEFAULT_PILOT_CENTER_LAT = DEFAULT_SERVICE_CENTER_LAT;
export const DEFAULT_PILOT_CENTER_LNG = DEFAULT_SERVICE_CENTER_LNG;

export interface StructuredAddressDraft {
  house_flat_no: string;
  building_street: string;
  landmark: string;
  area_locality: string;
  city: string;
  pincode: string;
  lat: number | null;
  lng: number | null;
  accuracy_m: number | null;
  location_source: LocationSource;
  pin_mismatch_confirmed: boolean;
}

export interface AddressSuggestionItem {
  label: string;
  house_number?: string;
  building_street: string;
  landmark: string;
  area_locality: string;
  city: string;
  pincode: string;
  lat: number;
  lng: number;
  distance_m: number | null;
}

export type SuggestField = "building_street" | "landmark" | "area_locality";

export interface SeedableLocation {
  lat: number;
  lng: number;
  house_flat_no?: string;
  building_street?: string;
  landmark?: string;
  area_locality?: string;
  city?: string;
  pincode?: string;
  accuracy_m?: number | null;
  location_source?: LocationSource;
}

const PINCODE_SIX_DIGIT = /^[1-9]\d{5}$/;

/**
 * Strips trailing distance suffixes such as "16m", "19m", "• 16m", "- 1.2km", or "(250 m)".
 */
export function stripDistanceSuffix(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .replace(/\s*(?:[•·|\-–—]\s*)?\(\s*\d+(?:\.\d+)?\s*(?:m|km)\s*\)\s*$/i, "")
    .replace(/\s*(?:[•·|\-–—]\s*)+\d+(?:\.\d+)?\s*(?:m|km)\s*$/i, "")
    .replace(/\s+\d+(?:\.\d+)?\s*(?:m|km)\s*$/i, "")
    .replace(/\s+/g, " ")
    .replace(/^[\s,;-]+|[\s,;-]+$/g, "")
    .trim();
}

/**
 * Detects Indian door / house / plot numbers such as:
 * "34-2-79/A", "40-6/1-18", "12-4", "79/A", "D.No 12-4/1", "H.No. 45B".
 * Explicitly rejects 6-digit Indian PIN codes (e.g. "520010").
 */
export function isIndianDoorNumber(value: string | null | undefined): boolean {
  const raw = stripDistanceSuffix(value);
  if (!raw) return false;
  if (raw.length > 32) return false;

  const prefixRegex =
    /^(?:d\.?\s*no\.?|h\.?\s*no\.?|door\s*no\.?|house\s*no\.?|plot\s*no\.?|flat\s*no\.?|#)\s*/i;
  const hadPrefix = prefixRegex.test(raw);
  const body = raw.replace(prefixRegex, "").trim();
  if (!body) return false;
  if (PINCODE_SIX_DIGIT.test(body)) return false;

  // Reject anything containing multi-word prose / street words
  if (/\s/.test(body)) return false;

  // e.g. 34-2-79/A, 40-6/1-18, 12-4, 40-1-12/B
  if (/^\d+(?:[/-]\d+)+(?:[/-]?[A-Za-z0-9]{1,4})?$/.test(body)) return true;
  // e.g. 79/A, 12/B2
  if (/^\d+\/[A-Za-z0-9-]{1,6}$/.test(body)) return true;
  // e.g. "D.No 42", "H.No 12A"
  if (hadPrefix && /^\d+[A-Za-z]?$/.test(body)) return true;

  return false;
}

function normText(value: string | null | undefined): string {
  return stripDistanceSuffix(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function isBareCityText(value: string | null | undefined, city?: string | null): boolean {
  const clean = normText(value);
  if (!clean) return false;
  const cleanCity = normText(city);
  if (cleanCity && clean === cleanCity) return true;
  return (
    clean === "vijayawada" ||
    clean === "hyderabad" ||
    clean === "chennai" ||
    clean === "bengaluru" ||
    clean === "bangalore" ||
    clean === "guntur"
  );
}

/**
 * Checks whether a browsing location draft has valid non-zero pin coordinates.
 * Browsing mode never blocks on doorstep flat/street details.
 */
export function canConfirmBrowsingLocation(
  draft: Pick<StructuredAddressDraft, "lat" | "lng">
): boolean {
  return (
    typeof draft.lat === "number" &&
    typeof draft.lng === "number" &&
    Number.isFinite(draft.lat) &&
    Number.isFinite(draft.lng) &&
    !isNullIsland(draft.lat, draft.lng)
  );
}

/**
 * Ensures Checkout always opens with valid pin coordinates so `AddressPinMap`
 * renders immediately (keeps draft coordinates if already valid, otherwise seeds
 * from `detectedLocation`, or falls back to the pilot center).
 */
export function seedCheckoutAddressDraft(
  draft: StructuredAddressDraft,
  detectedLocation: SeedableLocation | null,
  fallbackLat = DEFAULT_PILOT_CENTER_LAT,
  fallbackLng = DEFAULT_PILOT_CENTER_LNG
): StructuredAddressDraft {
  if (canConfirmBrowsingLocation(draft)) {
    return draft;
  }

  if (
    detectedLocation &&
    Number.isFinite(detectedLocation.lat) &&
    Number.isFinite(detectedLocation.lng) &&
    !isNullIsland(detectedLocation.lat, detectedLocation.lng)
  ) {
    return {
      ...draft,
      house_flat_no: draft.house_flat_no || detectedLocation.house_flat_no || "",
      building_street:
        draft.building_street || detectedLocation.building_street || "",
      landmark: draft.landmark || detectedLocation.landmark || "",
      area_locality: draft.area_locality || detectedLocation.area_locality || "",
      city: draft.city || detectedLocation.city || "",
      pincode: draft.pincode || detectedLocation.pincode || "",
      lat: detectedLocation.lat,
      lng: detectedLocation.lng,
      accuracy_m: detectedLocation.accuracy_m ?? null,
      location_source: detectedLocation.location_source ?? "MAP_PIN",
      pin_mismatch_confirmed: false,
    };
  }

  return {
    ...draft,
    lat: fallbackLat,
    lng: fallbackLng,
    accuracy_m: null,
    location_source: "MAP_PIN",
    pin_mismatch_confirmed: false,
  };
}

/**
 * Determines whether the Checkout Bill Summary should render (based on active
 * pin coordinates, not whether `detectedLocation` was previously confirmed).
 */
export function shouldRenderCheckoutBillSummary(
  activeDeliveryLat: number | null,
  activeDeliveryLng: number | null
): boolean {
  return (
    activeDeliveryLat !== null &&
    activeDeliveryLng !== null &&
    Number.isFinite(activeDeliveryLat) &&
    Number.isFinite(activeDeliveryLng) &&
    !isNullIsland(activeDeliveryLat, activeDeliveryLng)
  );
}

/**
 * Builds a deterministic key for highlighting the currently selected quick chip.
 */
export function getSuggestionChipKey(item: AddressSuggestionItem): string {
  const cleanLabel = stripDistanceSuffix(item.label).toLowerCase();
  const latKey = Number.isFinite(item.lat) ? item.lat.toFixed(5) : "0";
  const lngKey = Number.isFinite(item.lng) ? item.lng.toFixed(5) : "0";
  return `${cleanLabel}|${latKey},${lngKey}`;
}

/**
 * Pure helper that applies a selected suggestion or quick chip to the address
 * draft:
 * - Atomically moves `(lat, lng)` to the suggestion's coordinates when valid.
 * - Strips trailing distance suffixes (`16m`, `19m`, etc.).
 * - Routes Indian door numbers (e.g. `34-2-79/A`) into `house_flat_no` (only
 *   when empty) and NEVER into `landmark`.
 * - Never duplicates the same string into both `building_street` and `landmark`.
 * - Preserves typed door/building fields when tapping locality-only chips or
 *   top-level area search results.
 */
export function applyAddressSuggestionToDraft(
  current: StructuredAddressDraft,
  item: AddressSuggestionItem,
  targetField: SuggestField | "chip" | "search"
): {
  next: StructuredAddressDraft;
  movedPin: boolean;
  chipKey: string;
} {
  const cleanCity = stripDistanceSuffix(item.city);
  const cleanLabel = stripDistanceSuffix(item.label);
  const rawHouse = stripDistanceSuffix(item.house_number);
  const rawStreet = stripDistanceSuffix(item.building_street);
  const rawLandmark = stripDistanceSuffix(item.landmark);
  const rawArea = stripDistanceSuffix(item.area_locality);
  const cleanPin = stripDistanceSuffix(item.pincode).replace(/\D/g, "").slice(0, 6);

  const safeArea = isBareCityText(rawArea, cleanCity) ? "" : rawArea;
  const labelFirstPart = stripDistanceSuffix(cleanLabel.split(",")[0] ?? "");

  // Detect any door number carried in house_number, building_street, or label
  let doorNum = rawHouse;
  let safeStreet = isBareCityText(rawStreet, cleanCity) ? "" : rawStreet;
  if (safeStreet && isIndianDoorNumber(safeStreet)) {
    if (!doorNum) doorNum = safeStreet;
    safeStreet = "";
  }
  if (!doorNum && isIndianDoorNumber(labelFirstPart)) {
    doorNum = labelFirstPart;
  }

  // Filter landmark so it is never a bare city, door number, or duplicate of building/street/area
  let safeLandmark = isBareCityText(rawLandmark, cleanCity) ? "" : rawLandmark;
  if (safeLandmark && isIndianDoorNumber(safeLandmark)) {
    if (!doorNum) doorNum = safeLandmark;
    safeLandmark = "";
  }
  const normStreet = normText(safeStreet);
  const normArea = normText(safeArea);
  const normLandmark = normText(safeLandmark);
  if (
    safeLandmark &&
    (normLandmark === normStreet ||
      normLandmark === normArea ||
      normLandmark === normText(cleanCity))
  ) {
    safeLandmark = "";
  }

  // Check if item carries valid non-(0,0) coordinates to move the pin
  const itemHasCoords =
    typeof item.lat === "number" &&
    typeof item.lng === "number" &&
    Number.isFinite(item.lat) &&
    Number.isFinite(item.lng) &&
    !isNullIsland(item.lat, item.lng);

  let movedPin = false;
  const next: StructuredAddressDraft = { ...current };

  if (itemHasCoords) {
    const prevLat = current.lat;
    const prevLng = current.lng;
    if (
      prevLat === null ||
      prevLng === null ||
      Math.abs(prevLat - item.lat) > 0.00001 ||
      Math.abs(prevLng - item.lng) > 0.00001
    ) {
      movedPin = true;
    }
    next.lat = item.lat;
    next.lng = item.lng;
    next.location_source = "MAP_PIN";
    next.accuracy_m = null;
    next.pin_mismatch_confirmed = false;
  }

  // Route detected door number into house_flat_no only when currently empty
  if (doorNum && !next.house_flat_no.trim()) {
    next.house_flat_no = doorNum;
  }

  const isLocalityOnly = !safeStreet && !safeLandmark && !doorNum && Boolean(safeArea);

  if (targetField === "building_street") {
    if (safeStreet) {
      next.building_street = safeStreet;
    } else if (safeLandmark && !isIndianDoorNumber(safeLandmark)) {
      next.building_street = safeLandmark;
    }
    // Keep landmark clean if it duplicates the chosen building/street
    if (
      next.landmark.trim() &&
      normText(next.landmark) === normText(next.building_street)
    ) {
      next.landmark = "";
    }
  } else if (targetField === "landmark") {
    const candidate = safeLandmark || (safeStreet && normText(safeStreet) !== normText(next.building_street) ? safeStreet : "");
    if (candidate && !isIndianDoorNumber(candidate)) {
      next.landmark = candidate;
    } else if (!isIndianDoorNumber(labelFirstPart) && !isBareCityText(labelFirstPart, cleanCity)) {
      if (normText(labelFirstPart) !== normText(next.building_street)) {
        next.landmark = labelFirstPart;
      }
    }
  } else if (targetField === "area_locality") {
    const chosenArea =
      safeArea ||
      (!isBareCityText(labelFirstPart, cleanCity) && !isIndianDoorNumber(labelFirstPart)
        ? labelFirstPart
        : "");
    if (chosenArea) {
      next.area_locality = chosenArea;
    }
  } else if (targetField === "search") {
    // Top-level search: move pin & update area/city/pin; fill door/building only if empty
    if (safeArea) next.area_locality = safeArea;
    if (cleanCity) next.city = cleanCity;
    if (cleanPin) next.pincode = cleanPin;
    if (!next.building_street.trim() && safeStreet) {
      next.building_street = safeStreet;
    }
    if (
      !next.landmark.trim() &&
      safeLandmark &&
      normText(safeLandmark) !== normText(next.building_street)
    ) {
      next.landmark = safeLandmark;
    }
  } else {
    // Quick chip tap
    if (isLocalityOnly) {
      // Locality-only chips never erase typed door/building fields
      next.area_locality = safeArea;
    } else if (safeStreet) {
      next.building_street = safeStreet;
      if (
        next.landmark.trim() &&
        normText(next.landmark) === normText(safeStreet)
      ) {
        next.landmark = "";
      }
    } else if (safeLandmark && !isIndianDoorNumber(safeLandmark)) {
      if (!next.landmark.trim() && normText(safeLandmark) !== normText(next.building_street)) {
        next.landmark = safeLandmark;
      }
    }
  }

  // Final safety: never duplicate building_street inside landmark or put door numbers in landmark
  if (
    next.landmark.trim() &&
    (isIndianDoorNumber(next.landmark) ||
      normText(next.landmark) === normText(next.building_street))
  ) {
    next.landmark = "";
  }

  // Fill OTHER fields only when currently empty — never overwrite user input
  if (!next.area_locality.trim() && safeArea) {
    next.area_locality = safeArea;
  }
  if (!next.city.trim() && cleanCity) {
    next.city = cleanCity;
  }
  if (!next.pincode.trim() && cleanPin) {
    next.pincode = cleanPin;
  }

  return {
    next,
    movedPin,
    chipKey: getSuggestionChipKey(item),
  };
}
