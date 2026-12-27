export interface CustomerLocation {
  area: string;
  formattedAddress: string;
  street: string;
  city: string;
  state: string;
  pincode: string;
  landmark: string;
  lat: number;
  lng: number;
  isGpsVerified: boolean;
  geocodeFailed?: boolean;
}

export const PILOT_CENTER_LAT = 16.4971;
export const PILOT_CENTER_LNG = 80.656;
export const PILOT_RADIUS_METERS = 2500;
export const LOCATION_STORAGE_KEY = "fd_customer_location_v1";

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
          : "Location detection timed out. Please try again or pick a nearby area below.",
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
 * 2-step browser geolocation helper hardened for both mobile GPS and laptops:
 * Attempt 1: high accuracy (10s timeout, 30s cache or 0ms if freshOnly)
 * Attempt 2 (on TIMEOUT or POSITION_UNAVAILABLE): Wi-Fi / low accuracy (18s timeout)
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

  const freshOnly = Boolean(options?.freshOnly);
  const context = options?.context ?? "customer";
  const extractAccuracy = (pos: GeolocationPosition): number | undefined =>
    typeof pos.coords.accuracy === "number" &&
    Number.isFinite(pos.coords.accuracy)
      ? Math.round(pos.coords.accuracy)
      : undefined;

  try {
    const pos = await getPositionOnce({
      enableHighAccuracy: true,
      timeout: 10_000,
      maximumAge: freshOnly ? 0 : 30_000,
    });
    return {
      ok: true,
      lat: pos.coords.latitude,
      lng: pos.coords.longitude,
      accuracy: extractAccuracy(pos),
    };
  } catch (err) {
    const geoErr = err as GeolocationPositionError;
    // Retry with Wi-Fi / network positioning on TIMEOUT (3) or POSITION_UNAVAILABLE (2)
    if (geoErr?.code === 2 || geoErr?.code === 3) {
      try {
        const pos = await getPositionOnce({
          enableHighAccuracy: false,
          timeout: 18_000,
          maximumAge: freshOnly ? 15_000 : 120_000,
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

export async function detectPresentAddress(): Promise<
  { ok: true; location: CustomerLocation } | GeoErrorResult
> {
  const posResult = await getCurrentPositionWithFallback();
  if (!posResult.ok) return posResult;

  const { lat, lng } = posResult;
  try {
    const res = await fetch(
      `/api/geocode/reverse?lat=${encodeURIComponent(
        String(lat)
      )}&lng=${encodeURIComponent(String(lng))}`,
      { cache: "no-store" }
    );
    if (res.ok) {
      const data = (await res.json()) as {
        area?: string;
        formattedAddress?: string;
        street?: string;
        city?: string;
        state?: string;
        pincode?: string;
      };
      if (data.formattedAddress?.trim()) {
        return {
          ok: true,
          location: {
            area: data.area?.trim() || data.city?.trim() || "Current Location",
            formattedAddress: data.formattedAddress.trim(),
            street: data.street?.trim() || "",
            city: data.city?.trim() || "",
            state: data.state?.trim() || "",
            pincode: data.pincode?.trim() || "",
            landmark: "",
            lat,
            lng,
            isGpsVerified: true,
            geocodeFailed: false,
          },
        };
      }
    }
  } catch {
    // Graceful fallback below preserving real coordinates
  }

  return {
    ok: true,
    location: {
      area: "Current Location",
      formattedAddress: `Current Location (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
      street: "",
      city: "",
      state: "",
      pincode: "",
      landmark: "",
      lat,
      lng,
      isGpsVerified: true,
      geocodeFailed: true,
    },
  };
}

export function composeFullAddress(loc: CustomerLocation): string {
  const lm = loc.landmark?.trim();
  const base = loc.formattedAddress?.trim();
  if (lm && base && !base.toLowerCase().includes(lm.toLowerCase())) {
    return `${lm}, ${base}`;
  }
  return base || lm || "";
}

export function loadSavedCustomerLocation(): CustomerLocation | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LOCATION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CustomerLocation>;
    if (
      typeof parsed.lat !== "number" ||
      !Number.isFinite(parsed.lat) ||
      typeof parsed.lng !== "number" ||
      !Number.isFinite(parsed.lng) ||
      typeof parsed.formattedAddress !== "string" ||
      !parsed.formattedAddress.trim()
    ) {
      return null;
    }
    return {
      area: typeof parsed.area === "string" && parsed.area.trim() ? parsed.area : "Current Location",
      formattedAddress: parsed.formattedAddress.trim(),
      street: typeof parsed.street === "string" ? parsed.street : "",
      city: typeof parsed.city === "string" ? parsed.city : "",
      state: typeof parsed.state === "string" ? parsed.state : "",
      pincode: typeof parsed.pincode === "string" ? parsed.pincode : "",
      landmark: typeof parsed.landmark === "string" ? parsed.landmark : "",
      lat: parsed.lat,
      lng: parsed.lng,
      isGpsVerified: Boolean(parsed.isGpsVerified),
      geocodeFailed: Boolean(parsed.geocodeFailed),
    };
  } catch {
    return null;
  }
}

export function saveCustomerLocation(loc: CustomerLocation): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCATION_STORAGE_KEY, JSON.stringify(loc));
  } catch {
    // Ignore storage quota errors
  }
}
