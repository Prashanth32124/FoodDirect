import { NextResponse } from "next/server";
import { isNullIsland } from "@/lib/delivery-address";
import { reverseGeocodeCoords } from "@/lib/geocoding";
import {
  checkRateLimit,
  getClientIp,
  rateLimitExceededResponse,
} from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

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

  if (lat === null || lng === null || isNullIsland(lat, lng)) {
    return NextResponse.json(
      {
        error: "Valid non-zero numeric lat (-90..90) and lng (-180..180) are required.",
        code: "INVALID_COORDS",
      },
      { status: 400 }
    );
  }

  const result = await reverseGeocodeCoords(lat, lng);
  if (result) {
    return NextResponse.json(result);
  }

  return NextResponse.json(
    {
      error: "Reverse geocoding is temporarily unavailable.",
      code: "GEOCODE_UNAVAILABLE",
    },
    { status: 502 }
  );
}
