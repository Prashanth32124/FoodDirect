import { NextResponse } from "next/server";
import {
  getCachedGeocode,
  setCachedGeocode,
  type CachedGeocodeResult,
} from "@/lib/geocode-cache";
import {
  checkRateLimit,
  getClientIp,
  rateLimitExceededResponse,
} from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

type ReverseGeocodeResult = CachedGeocodeResult;

function dedupeJoin(parts: Array<string | undefined | null>): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of parts) {
    const val = raw?.trim();
    if (!val) continue;
    const key = val.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(val);
  }
  return out.join(", ");
}

function parseStrictCoord(
  raw: string | null,
  min: number,
  max: number
): number | null {
  if (raw === null || raw.trim() === "") return null;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < min || num > max) return null;
  return num;
}

async function fetchNominatim(
  lat: number,
  lng: number
): Promise<ReverseGeocodeResult | null> {
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
    String(lat)
  )}&lon=${encodeURIComponent(String(lng))}&addressdetails=1`;

  const res = await fetch(url, {
    headers: {
      "User-Agent": "FoodDirect/1.0 (https://food-direct-rosy.vercel.app)",
      "Accept-Language": "en",
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(6000),
    cache: "no-store",
  });

  if (!res.ok) return null;

  const data = (await res.json()) as {
    display_name?: string;
    address?: {
      house_number?: string;
      road?: string;
      pedestrian?: string;
      footway?: string;
      residential?: string;
      path?: string;
      suburb?: string;
      neighbourhood?: string;
      quarter?: string;
      city_district?: string;
      village?: string;
      town?: string;
      hamlet?: string;
      city?: string;
      state_district?: string;
      county?: string;
      state?: string;
      postcode?: string;
    };
  };

  const addr = data.address;
  if (!addr && !data.display_name) return null;

  const road =
    addr?.road ||
    addr?.pedestrian ||
    addr?.footway ||
    addr?.residential ||
    addr?.path ||
    "";
  const street = [addr?.house_number, road].filter(Boolean).join(" ").trim();
  const city =
    addr?.city ||
    addr?.town ||
    addr?.village ||
    addr?.state_district ||
    addr?.county ||
    "";
  const area =
    addr?.suburb ||
    addr?.neighbourhood ||
    addr?.quarter ||
    addr?.city_district ||
    addr?.village ||
    addr?.town ||
    addr?.hamlet ||
    city ||
    addr?.county ||
    "Current Location";
  const state = addr?.state || "";
  const pincode = addr?.postcode || "";

  const formattedAddress =
    dedupeJoin([street, area, city, state, pincode]) ||
    data.display_name?.trim() ||
    "";

  if (!formattedAddress) return null;

  return {
    area,
    formattedAddress,
    street,
    city,
    state,
    pincode,
    lat,
    lng,
  };
}

async function fetchBigDataCloud(
  lat: number,
  lng: number
): Promise<ReverseGeocodeResult | null> {
  const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(
    String(lat)
  )}&longitude=${encodeURIComponent(String(lng))}&localityLanguage=en`;

  const res = await fetch(url, {
    headers: {
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(6000),
    cache: "no-store",
  });

  if (!res.ok) return null;

  const data = (await res.json()) as {
    locality?: string;
    city?: string;
    principalSubdivision?: string;
    postcode?: string;
    localityInfo?: {
      informative?: Array<{ name?: string; order?: number }>;
    };
  };

  const city = data.city?.trim() || data.locality?.trim() || "";
  const state = data.principalSubdivision?.trim() || "";
  const pincode = data.postcode?.trim() || "";
  const area =
    data.locality?.trim() || city || state || "Current Location";
  const street = "";

  const formattedAddress = dedupeJoin([area, city, state, pincode]);
  if (!formattedAddress) return null;

  return {
    area,
    formattedAddress,
    street,
    city,
    state,
    pincode,
    lat,
    lng,
  };
}

export async function GET(request: Request) {
  const limit = checkRateLimit(`geocode-reverse:${getClientIp(request)}`, {
    maxRequests: 20,
    windowMs: 60_000,
  });
  if (!limit.allowed) {
    return rateLimitExceededResponse(limit.retryAfterSeconds);
  }

  const url = new URL(request.url);
  const lat = parseStrictCoord(url.searchParams.get("lat"), -90, 90);
  const lng = parseStrictCoord(url.searchParams.get("lng"), -180, 180);

  if (lat === null || lng === null) {
    return NextResponse.json(
      {
        error: "Valid numeric lat (-90..90) and lng (-180..180) are required.",
        code: "INVALID_COORDS",
      },
      { status: 400 }
    );
  }

  const cached = getCachedGeocode(lat, lng);
  if (cached) {
    return NextResponse.json(cached);
  }

  try {
    const primary = await fetchNominatim(lat, lng);
    if (primary) {
      setCachedGeocode(lat, lng, primary);
      return NextResponse.json(primary);
    }
  } catch {
    // Fall back to BigDataCloud below
  }

  try {
    const fallback = await fetchBigDataCloud(lat, lng);
    if (fallback) {
      setCachedGeocode(lat, lng, fallback);
      return NextResponse.json(fallback);
    }
  } catch {
    // Both providers failed
  }

  return NextResponse.json(
    {
      error: "Reverse geocoding is temporarily unavailable.",
      code: "GEOCODE_UNAVAILABLE",
    },
    { status: 502 }
  );
}
