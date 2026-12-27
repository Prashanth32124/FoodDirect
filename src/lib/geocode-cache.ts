export interface CachedGeocodeResult {
  area: string;
  formattedAddress: string;
  street: string;
  city: string;
  state: string;
  pincode: string;
  lat: number;
  lng: number;
}

const GEOCODE_CACHE_TTL_MS = 5 * 60_000;
const GEOCODE_CACHE_MAX_ENTRIES = 500;

const cache = new Map<
  string,
  { data: CachedGeocodeResult; expiresAt: number }
>();

export function buildGeocodeCacheKey(lat: number, lng: number): string {
  return `${lat.toFixed(4)},${lng.toFixed(4)}`;
}

export function getCachedGeocode(
  lat: number,
  lng: number
): CachedGeocodeResult | null {
  const key = buildGeocodeCacheKey(lat, lng);
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  return entry.data;
}

export function setCachedGeocode(
  lat: number,
  lng: number,
  data: CachedGeocodeResult
): void {
  const nowMs = Date.now();
  if (cache.size >= GEOCODE_CACHE_MAX_ENTRIES) {
    for (const [k, entry] of cache.entries()) {
      if (entry.expiresAt <= nowMs) {
        cache.delete(k);
      }
    }
    if (cache.size >= GEOCODE_CACHE_MAX_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey) cache.delete(oldestKey);
    }
  }
  cache.set(buildGeocodeCacheKey(lat, lng), {
    data,
    expiresAt: nowMs + GEOCODE_CACHE_TTL_MS,
  });
}

export function resetGeocodeCache(): void {
  cache.clear();
}
