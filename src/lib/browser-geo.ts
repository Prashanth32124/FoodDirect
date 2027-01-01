import { isIndianDoorNumber } from "@/lib/address-form-helpers";
import type { LocationSource } from "@/lib/delivery-address";
import {
  DEFAULT_SERVICE_CENTER_LAT,
  DEFAULT_SERVICE_CENTER_LNG,
  DEFAULT_SERVICE_RADIUS_METERS,
} from "@/lib/service-zone";

export interface CustomerLocation {
  area: string;
  formattedAddress: string;
  street: string;
  house_flat_no?: string;
  building_street?: string;
  area_locality?: string;
  city: string;
  state: string;
  pincode: string;
  landmark: string;
  lat: number;
  lng: number;
  accuracy_m?: number | null;
  location_source?: LocationSource;
  isGpsVerified: boolean;
  geocodeFailed?: boolean;
}

export const PILOT_CENTER_LAT = DEFAULT_SERVICE_CENTER_LAT;
export const PILOT_CENTER_LNG = DEFAULT_SERVICE_CENTER_LNG;
export const PILOT_RADIUS_METERS = DEFAULT_SERVICE_RADIUS_METERS;
export const LOCATION_STORAGE_KEY = "fd_customer_location_v1";
export const LOCATION_STORAGE_PREFIX = "fd_customer_location_v2:";
export const SAVED_ADDRESSES_PREFIX = "fd_saved_addresses_v1:";

export type SavedAddressLabel = "Home" | "Work" | "Other";

export interface SavedLabeledAddress extends CustomerLocation {
  id: string;
  tag: SavedAddressLabel;
  customLabel?: string;
  updatedAt: string;
}

export function getLocationStorageKey(userId?: string | null): string {
  const scope = userId?.trim() || "guest";
  return `${LOCATION_STORAGE_PREFIX}${scope}`;
}

export function getSavedAddressesStorageKey(userId?: string | null): string {
  const scope = userId?.trim() || "guest";
  return `${SAVED_ADDRESSES_PREFIX}${scope}`;
}

export type GeoErrorResult = {
  ok: false;
  code:
    | "INSECURE_CONTEXT"
    | "UNSUPPORTED"
    | "PERMISSION_DENIED"
    | "POSITION_UNAVAILABLE"
    | "TIMEOUT"
    | "UNKNOWN";
  message: string;
};

export type GeoSuccessResult = {
  ok: true;
  lat: number;
  lng: number;
  accuracy?: number;
};

function stripZoneLabelsClient(value: string | undefined | null): string {
  if (!value) return "";
  return value
    .replace(/\(\s*(?:urban|rural)\s*\)/gi, " ")
    .replace(/\b(?:urban|rural)\b/gi, " ")
    .replace(/\s*,\s*,+/g, ", ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,;-]+|[\s,;-]+$/g, "")
    .trim();
}

function mapGeoError(
  err: GeolocationPositionError,
  context: "customer" | "driver" = "customer"
): GeoErrorResult {
  if (err.code === 1) {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message:
        "Location permission was blocked. Enable Location in your browser site settings and try again.",
    };
  }
  if (err.code === 2) {
    return {
      ok: false,
      code: "POSITION_UNAVAILABLE",
      message:
        context === "driver"
          ? "Couldn't get a fresh GPS fix. Turn on device location or tap Retry GPS."
          : "Your device could not determine its position right now. Turn on Wi-Fi or Location Services and try again.",
    };
  }
  if (err.code === 3) {
    return {
      ok: false,
      code: "TIMEOUT",
      message:
        context === "driver"
          ? "Couldn't get a fresh GPS fix. Turn on device location or tap Retry GPS."
          : "Location detection timed out. Please try again or adjust the pin on the map below.",
    };
  }
  return {
    ok: false,
    code: "UNKNOWN",
    message:
      context === "driver"
        ? "Couldn't get a fresh GPS fix. Turn on device location or tap Retry GPS."
        : err.message || "Could not detect your current location.",
  };
}

function getPositionOnce(
  options: PositionOptions
): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, options);
  });
}

/**
 * 2-step browser geolocation helper hardened for exact doorstep capture:
 * Attempt 1: high accuracy (15s timeout, 0ms cache)
 * Attempt 2 (on TIMEOUT or POSITION_UNAVAILABLE): Wi-Fi / network (15s timeout, 0ms cache)
 */
export async function getCurrentPositionWithFallback(options?: {
  freshOnly?: boolean;
  context?: "customer" | "driver";
}): Promise<GeoSuccessResult | GeoErrorResult> {
  if (typeof window === "undefined") {
    return {
      ok: false,
      code: "UNSUPPORTED",
      message: "Geolocation is only available in the browser.",
    };
  }

  if (!window.isSecureContext) {
    return {
      ok: false,
      code: "INSECURE_CONTEXT",
      message:
        "Location detection requires HTTPS (or localhost). Open the site over HTTPS to use GPS.",
    };
  }

  if (!("geolocation" in navigator)) {
    return {
      ok: false,
      code: "UNSUPPORTED",
      message: "Your browser does not support location detection.",
    };
  }

  const context = options?.context ?? "customer";
  const extractAccuracy = (pos: GeolocationPosition): number | undefined =>
    typeof pos.coords.accuracy === "number" &&
    Number.isFinite(pos.coords.accuracy)
      ? Math.round(pos.coords.accuracy)
      : undefined;

  try {
    const pos = await getPositionOnce({
      enableHighAccuracy: true,
      timeout: 15_000,
      maximumAge: 0,
    });
    return {
      ok: true,
      lat: pos.coords.latitude,
      lng: pos.coords.longitude,
      accuracy: extractAccuracy(pos),
    };
  } catch (err) {
    const geoErr = err as GeolocationPositionError;
    if (geoErr?.code === 2 || geoErr?.code === 3) {
      try {
        const pos = await getPositionOnce({
          enableHighAccuracy: false,
          timeout: 15_000,
          maximumAge: 0,
        });
        return {
          ok: true,
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: extractAccuracy(pos),
        };
      } catch (fallbackErr) {
        return mapGeoError(fallbackErr as GeolocationPositionError, context);
      }
    }
    return mapGeoError(geoErr, context);
  }
}

export async function reverseGeocodeInBrowser(
  lat: number,
  lng: number
): Promise<{
  house_number: string;
  building: string;
  road: string;
  neighbourhood: string;
  area: string;
  formattedAddress: string;
  street: string;
  city: string;
  state: string;
  pincode: string;
} | null> {
  try {
    const res = await fetch(
      `/api/geocode/reverse?lat=${encodeURIComponent(
        String(lat)
      )}&lng=${encodeURIComponent(String(lng))}`,
      { cache: "no-store" }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      house_number?: string;
      building?: string;
      road?: string;
      neighbourhood?: string;
      area?: string;
      formattedAddress?: string;
      street?: string;
      city?: string;
      state?: string;
      pincode?: string;
      postcode?: string;
    };
    const city = stripZoneLabelsClient(data.city);
    const neighbourhood = stripZoneLabelsClient(data.neighbourhood);
    const area = stripZoneLabelsClient(data.area) || neighbourhood || city;
    const road = stripZoneLabelsClient(data.road);
    const building = stripZoneLabelsClient(data.building);
    const house_number = stripZoneLabelsClient(data.house_number);
    const street =
      stripZoneLabelsClient(data.street) ||
      [building, road].filter(Boolean).join(", ");
    const pincode = stripZoneLabelsClient(data.pincode || data.postcode);
    const state = stripZoneLabelsClient(data.state);
    const formattedAddress = stripZoneLabelsClient(data.formattedAddress);

    return {
      house_number,
      building,
      road,
      neighbourhood,
      area,
      formattedAddress,
      street,
      city,
      state,
      pincode,
    };
  } catch {
    return null;
  }
}

export async function detectPresentAddress(): Promise<
  { ok: true; location: CustomerLocation } | GeoErrorResult
> {
  const posResult = await getCurrentPositionWithFallback({ freshOnly: true });
  if (!posResult.ok) return posResult;

  const { lat, lng, accuracy } = posResult;
  const rev = await reverseGeocodeInBrowser(lat, lng);

  if (rev && (rev.formattedAddress || rev.area || rev.city)) {
    const buildingIsDoor = Boolean(rev.building && isIndianDoorNumber(rev.building));
    const houseFlatNo = [rev.house_number, buildingIsDoor ? rev.building : ""]
      .filter(Boolean)
      .join(", ")
      .trim();
    const cleanBuilding = buildingIsDoor ? "" : rev.building;
    const buildingStreet = [cleanBuilding, rev.road]
      .filter(Boolean)
      .join(", ")
      .trim();
    const areaLocality = rev.neighbourhood || rev.area || "";
    const normalizedCity = rev.city.toLowerCase().includes("vijayawada")
      ? "Vijayawada"
      : rev.city;

    return {
      ok: true,
      location: {
        area: areaLocality || normalizedCity || "Pinned Location",
        formattedAddress:
          rev.formattedAddress ||
          [houseFlatNo, buildingStreet, areaLocality, normalizedCity, rev.pincode]
            .filter(Boolean)
            .join(", "),
        street: buildingStreet || rev.street,
        house_flat_no: houseFlatNo,
        building_street: buildingStreet,
        area_locality: areaLocality,
        city: normalizedCity,
        state: rev.state,
        pincode: rev.pincode,
        landmark: "",
        lat,
        lng,
        accuracy_m: typeof accuracy === "number" ? accuracy : null,
        location_source: "GPS",
        isGpsVerified: true,
        geocodeFailed: false,
      },
    };
  }

  return {
    ok: true,
    location: {
      area: "Pinned Location",
      formattedAddress: "",
      street: "",
      house_flat_no: "",
      building_street: "",
      area_locality: "",
      city: "",
      state: "",
      pincode: "",
      landmark: "",
      lat,
      lng,
      accuracy_m: typeof accuracy === "number" ? accuracy : null,
      location_source: "GPS",
      isGpsVerified: true,
      geocodeFailed: true,
    },
  };
}

export function composeFullAddress(loc: CustomerLocation): string {
  const parts = [
    loc.house_flat_no?.trim() || "",
    loc.building_street?.trim() || "",
    loc.landmark?.trim() ? `Near ${loc.landmark.trim().replace(/^near\s+/i, "")}` : "",
    loc.area_locality?.trim() || "",
    loc.city?.trim()
      ? `${stripZoneLabelsClient(loc.city)}${loc.pincode?.trim() ? ` - ${loc.pincode.trim()}` : ""}`
      : "",
  ].filter(Boolean);
  if (parts.length > 0) {
    return parts.join(", ");
  }
  return stripZoneLabelsClient(loc.formattedAddress);
}

function parseStoredLocation(
  parsed: Partial<CustomerLocation>
): CustomerLocation | null {
  if (
    typeof parsed.lat !== "number" ||
    !Number.isFinite(parsed.lat) ||
    typeof parsed.lng !== "number" ||
    !Number.isFinite(parsed.lng) ||
    (Math.abs(parsed.lat) < 1e-6 && Math.abs(parsed.lng) < 1e-6)
  ) {
    return null;
  }
  return {
    area:
      typeof parsed.area === "string" && parsed.area.trim()
        ? stripZoneLabelsClient(parsed.area)
        : "Pinned Location",
    formattedAddress:
      typeof parsed.formattedAddress === "string"
        ? stripZoneLabelsClient(parsed.formattedAddress)
        : "",
    street:
      typeof parsed.street === "string"
        ? stripZoneLabelsClient(parsed.street)
        : "",
    house_flat_no:
      typeof parsed.house_flat_no === "string" ? parsed.house_flat_no : "",
    building_street:
      typeof parsed.building_street === "string"
        ? stripZoneLabelsClient(parsed.building_street)
        : "",
    area_locality:
      typeof parsed.area_locality === "string"
        ? stripZoneLabelsClient(parsed.area_locality)
        : "",
    city:
      typeof parsed.city === "string"
        ? stripZoneLabelsClient(parsed.city)
        : "",
    state:
      typeof parsed.state === "string"
        ? stripZoneLabelsClient(parsed.state)
        : "",
    pincode: typeof parsed.pincode === "string" ? parsed.pincode : "",
    landmark: typeof parsed.landmark === "string" ? parsed.landmark : "",
    lat: parsed.lat,
    lng: parsed.lng,
    accuracy_m:
      typeof parsed.accuracy_m === "number" && Number.isFinite(parsed.accuracy_m)
        ? parsed.accuracy_m
        : null,
    location_source: parsed.location_source === "GPS" ? "GPS" : "MAP_PIN",
    isGpsVerified: Boolean(parsed.isGpsVerified),
    geocodeFailed: Boolean(parsed.geocodeFailed),
  };
}

export function loadSavedCustomerLocation(
  userId?: string | null
): CustomerLocation | null {
  if (typeof window === "undefined") return null;
  try {
    const scopedKey = getLocationStorageKey(userId);
    let raw = window.localStorage.getItem(scopedKey);
    // Legacy v1 fallback strictly for guest sessions so signed-in users never inherit another account's address
    if (!raw && !userId) {
      raw = window.localStorage.getItem(LOCATION_STORAGE_KEY);
    }
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CustomerLocation>;
    return parseStoredLocation(parsed);
  } catch {
    return null;
  }
}

export function saveCustomerLocation(
  loc: CustomerLocation,
  userId?: string | null
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      getLocationStorageKey(userId),
      JSON.stringify(loc)
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function clearSavedCustomerLocation(userId?: string | null): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(LOCATION_STORAGE_KEY);
    window.localStorage.removeItem(getLocationStorageKey(null));
    window.localStorage.removeItem(getSavedAddressesStorageKey(null));
    if (userId) {
      window.localStorage.removeItem(getLocationStorageKey(userId));
      window.localStorage.removeItem(getSavedAddressesStorageKey(userId));
    }
  } catch {
    // Ignore storage errors
  }
}

export function loadSavedLabeledAddresses(
  userId?: string | null
): SavedLabeledAddress[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(getSavedAddressesStorageKey(userId));
    if (!raw) return [];
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    const out: SavedLabeledAddress[] = [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const loc = parseStoredLocation(item as Partial<CustomerLocation>);
      if (!loc) continue;
      const tagRaw = (item as Partial<SavedLabeledAddress>).tag;
      const tag: SavedAddressLabel =
        tagRaw === "Home" || tagRaw === "Work" ? tagRaw : "Other";
      const id =
        typeof (item as Partial<SavedLabeledAddress>).id === "string" &&
        (item as Partial<SavedLabeledAddress>).id!.trim()
          ? (item as Partial<SavedLabeledAddress>).id!
          : `${tag.toLowerCase()}-${out.length}`;
      const customLabel =
        typeof (item as Partial<SavedLabeledAddress>).customLabel === "string"
          ? (item as Partial<SavedLabeledAddress>).customLabel
          : undefined;
      const updatedAt =
        typeof (item as Partial<SavedLabeledAddress>).updatedAt === "string"
          ? (item as Partial<SavedLabeledAddress>).updatedAt!
          : new Date(0).toISOString();
      out.push({ ...loc, id, tag, customLabel, updatedAt });
    }
    return out;
  } catch {
    return [];
  }
}

export function upsertSavedLabeledAddress(
  entry: Omit<SavedLabeledAddress, "updatedAt">,
  userId?: string | null
): SavedLabeledAddress[] {
  if (typeof window === "undefined") return [];
  const nextItem: SavedLabeledAddress = {
    ...entry,
    updatedAt: new Date().toISOString(),
  };
  const existing = loadSavedLabeledAddresses(userId);
  const filtered = existing.filter(
    (item) => item.id !== nextItem.id && (nextItem.tag === "Other" || item.tag !== nextItem.tag)
  );
  const updated = [nextItem, ...filtered].slice(0, 6);
  try {
    window.localStorage.setItem(
      getSavedAddressesStorageKey(userId),
      JSON.stringify(updated)
    );
  } catch {
    // Ignore storage quota errors
  }
  return updated;
}

export function deleteSavedLabeledAddress(
  id: string,
  userId?: string | null
): SavedLabeledAddress[] {
  if (typeof window === "undefined") return [];
  const updated = loadSavedLabeledAddresses(userId).filter(
    (item) => item.id !== id
  );
  try {
    window.localStorage.setItem(
      getSavedAddressesStorageKey(userId),
      JSON.stringify(updated)
    );
  } catch {
    // Ignore storage quota errors
  }
  return updated;
}
