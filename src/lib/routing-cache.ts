const DIRECTIONS_CACHE_TTL_MS = 20_000;
const DIRECTIONS_CACHE_MAX_ENTRIES = 500;

export interface CachedDirectionsPayload {
  source: "osrm";
  distance_meters: number;
  duration_seconds: number;
  eta_minutes: number;
  coordinates: Array<[number, number]>;
}

const directionsCache = new Map<
  string,
  { payload: CachedDirectionsPayload; expiresAt: number }
>();

export function resetDirectionsCache(): void {
  directionsCache.clear();
}

export function getCachedDirections(
  key: string
): CachedDirectionsPayload | null {
  const entry = directionsCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    directionsCache.delete(key);
    return null;
  }
  return entry.payload;
}

export function setCachedDirections(
  key: string,
  payload: CachedDirectionsPayload
): void {
  const now = Date.now();
  if (directionsCache.size >= DIRECTIONS_CACHE_MAX_ENTRIES) {
    for (const [k, v] of directionsCache) {
      if (now > v.expiresAt) {
        directionsCache.delete(k);
      }
    }
    if (directionsCache.size >= DIRECTIONS_CACHE_MAX_ENTRIES) {
      const oldestKey = directionsCache.keys().next().value;
      if (oldestKey !== undefined) {
        directionsCache.delete(oldestKey);
      }
    }
  }
  directionsCache.set(key, {
    payload,
    expiresAt: now + DIRECTIONS_CACHE_TTL_MS,
  });
}
