import { NextResponse } from "next/server";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { haversineDistanceMeters } from "@/lib/geo";
import { checkRateLimit, rateLimitExceededResponse } from "@/lib/rate-limit";
import {
  getCachedDirections,
  setCachedDirections,
  type CachedDirectionsPayload,
} from "@/lib/routing-cache";

export const dynamic = "force-dynamic";

const CITY_SPEED_MPS = 22_000 / 3_600; // 22 km/h fallback average city speed

function roundToGrid(val: number): string {
  // ~50m grid bucket (0.0005 deg latitude ≈ 55m)
  return (Math.round(val * 2000) / 2000).toFixed(4);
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

export async function GET(request: Request) {
  try {
    const user = await requireRole(request, ["customer", "driver", "admin"]);

    const limit = checkRateLimit(`routing-directions:${user.id}`, {
      maxRequests: 60,
      windowMs: 60_000,
    });
    if (!limit.allowed) {
      return rateLimitExceededResponse(limit.retryAfterSeconds);
    }

    const url = new URL(request.url);
    const fromLat = parseStrictCoord(url.searchParams.get("fromLat"), -90, 90);
    const fromLng = parseStrictCoord(url.searchParams.get("fromLng"), -180, 180);
    const toLat = parseStrictCoord(url.searchParams.get("toLat"), -90, 90);
    const toLng = parseStrictCoord(url.searchParams.get("toLng"), -180, 180);

    if (
      fromLat === null ||
      fromLng === null ||
      toLat === null ||
      toLng === null
    ) {
      return NextResponse.json(
        {
          error: "Valid numeric fromLat, fromLng, toLat, and toLng are required.",
          code: "INVALID_COORDS",
        },
        { status: 400 }
      );
    }

    const cacheKey = `${roundToGrid(fromLat)},${roundToGrid(fromLng)}>${roundToGrid(toLat)},${roundToGrid(toLng)}`;
    const cached = getCachedDirections(cacheKey);
    if (cached) {
      return NextResponse.json(cached);
    }

    // OSRM strictly expects lng,lat order
    const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${fromLng},${fromLat};${toLng},${toLat}?overview=full&geometries=geojson`;

    try {
      const res = await fetch(osrmUrl, {
        headers: {
          Accept: "application/json",
          "User-Agent": "FoodDirect/1.0 (https://food-direct-rosy.vercel.app)",
        },
        signal: AbortSignal.timeout(3000),
        cache: "no-store",
      });

      if (res.ok) {
        const data = (await res.json()) as {
          code?: string;
          routes?: Array<{
            distance?: number;
            duration?: number;
            geometry?: {
              coordinates?: Array<[number, number]>;
            };
          }>;
        };

        const route = data.routes?.[0];
        const rawCoords = route?.geometry?.coordinates;
        if (
          data.code === "Ok" &&
          route &&
          Array.isArray(rawCoords) &&
          rawCoords.length >= 2 &&
          typeof route.distance === "number" &&
          typeof route.duration === "number"
        ) {
          // Flip OSRM [lng, lat] -> Leaflet [lat, lng]
          const coordinates: Array<[number, number]> = rawCoords.map(
            ([lng, lat]) => [lat, lng]
          );
          const distanceMeters = Math.round(route.distance);
          const durationSeconds = Math.max(60, Math.round(route.duration));
          const etaMinutes = Math.max(1, Math.ceil(durationSeconds / 60));

          const payload: CachedDirectionsPayload = {
            source: "osrm",
            distance_meters: distanceMeters,
            duration_seconds: durationSeconds,
            eta_minutes: etaMinutes,
            coordinates,
          };
          setCachedDirections(cacheKey, payload);
          return NextResponse.json(payload);
        }
      }
    } catch {
      // Graceful Haversine fallback below
    }

    const distanceMeters = Math.round(
      haversineDistanceMeters(fromLat, fromLng, toLat, toLng)
    );
    const durationSeconds = Math.max(60, Math.round(distanceMeters / CITY_SPEED_MPS));
    const etaMinutes = Math.max(1, Math.ceil(durationSeconds / 60));

    return NextResponse.json({
      source: "fallback",
      distance_meters: distanceMeters,
      duration_seconds: durationSeconds,
      eta_minutes: etaMinutes,
      coordinates: [
        [fromLat, fromLng],
        [toLat, toLng],
      ],
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
