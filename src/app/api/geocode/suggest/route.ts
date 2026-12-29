import { NextResponse } from "next/server";
import { isNullIsland } from "@/lib/delivery-address";
import {
  suggestNearbyAddressesWithMeta,
  type AddressSuggestField,
} from "@/lib/geocoding";
import {
  checkRateLimit,
  getClientIp,
  rateLimitExceededResponse,
} from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const ALLOWED_FIELDS = new Set<AddressSuggestField>([
  "building_street",
  "landmark",
  "area_locality",
  "any",
]);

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
  const limit = checkRateLimit(`geocode-suggest:${getClientIp(request)}`, {
    maxRequests: 40,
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
        error:
          "Valid non-zero numeric lat (-90..90) and lng (-180..180) are required.",
        code: "INVALID_COORDS",
      },
      { status: 400 }
    );
  }

  const rawQuery = (url.searchParams.get("q") ?? url.searchParams.get("query") ?? "").trim();
  const rawField = (url.searchParams.get("field") ?? "any").trim() as AddressSuggestField;
  const field: AddressSuggestField = ALLOWED_FIELDS.has(rawField) ? rawField : "any";

  // Min 3 chars when actively searching; empty query returns nearby quick chips.
  if (rawQuery.length > 0 && rawQuery.length < 3) {
    return NextResponse.json({ suggestions: [], provider: "none" }, { status: 200 });
  }

  try {
    const { suggestions, provider } = await suggestNearbyAddressesWithMeta({
      query: rawQuery,
      lat,
      lng,
      field,
    });
    return NextResponse.json({ suggestions, provider }, { status: 200 });
  } catch {
    // Gracefully return empty list so users are never blocked from typing
    return NextResponse.json({ suggestions: [], provider: "none" }, { status: 200 });
  }
}
