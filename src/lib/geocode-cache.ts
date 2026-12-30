export type GeocodeProviderTag =
  | "google"
  | "mappls"
  | "ola_maps"
  | "nominatim"
  | "bigdatacloud"
  | "none";

export interface CachedGeocodeResult {
  house_number: string;
  building: string;
  road: string;
  neighbourhood: string;
  area: string;
  formattedAddress: string;
  street: string;
  city: string;
  state: string;
  postcode: string;
  pincode: string;
  lat: number;
  lng: number;
  provider?: GeocodeProviderTag;
}

export interface CachedForwardGeocodeResult {
  lat: number;
  lng: number;
  formattedAddress: string;
  city: string;
  pincode: string;
}

export interface CachedAddressSuggestion {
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

export interface CachedSuggestEnvelope {
  suggestions: CachedAddressSuggestion[];
  provider: GeocodeProviderTag;
}

const GEOCODE_CACHE_TTL_MS = 5 * 60_000;
const SUGGEST_CACHE_TTL_MS = 3 * 60_000;
const GEOCODE_CACHE_MAX_ENTRIES = 500;

const cache = new Map<
  string,
  { data: CachedGeocodeResult; expiresAt: number }
>();

const forwardCache = new Map<
  string,
  { data: CachedForwardGeocodeResult; expiresAt: number }
>();

const suggestCache = new Map<
  string,
  { data: CachedSuggestEnvelope; expiresAt: number }
>();

export function buildGeocodeCacheKey(lat: number, lng: number): string {
  return `${lat.toFixed(4)},${lng.toFixed(4)}`;
}

export function buildForwardGeocodeCacheKey(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, " ");
}

export function buildSuggestCacheKey(
  lat: number,
  lng: number,
  query: string,
  field: string
): string {
  const normQ = query.trim().toLowerCase().replace(/\s+/g, " ");
  const normField = field.trim().toLowerCase() || "any";
  return `${lat.toFixed(3)},${lng.toFixed(3)}|${normField}|${normQ}`;
}

function pruneCache<T>(map: Map<string, { data: T; expiresAt: number }>): void {
  const nowMs = Date.now();
  if (map.size < GEOCODE_CACHE_MAX_ENTRIES) return;
  for (const [k, entry] of map.entries()) {
    if (entry.expiresAt <= nowMs) {
      map.delete(k);
    }
  }
  if (map.size >= GEOCODE_CACHE_MAX_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey) map.delete(oldestKey);
  }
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
  pruneCache(cache);
  cache.set(buildGeocodeCacheKey(lat, lng), {
    data,
    expiresAt: Date.now() + GEOCODE_CACHE_TTL_MS,
  });
}

export function getCachedForwardGeocode(
  query: string
): CachedForwardGeocodeResult | null {
  const key = buildForwardGeocodeCacheKey(query);
  if (!key) return null;
  const entry = forwardCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    forwardCache.delete(key);
    return null;
  }
  return entry.data;
}

export function setCachedForwardGeocode(
  query: string,
  data: CachedForwardGeocodeResult
): void {
  const key = buildForwardGeocodeCacheKey(query);
  if (!key) return;
  pruneCache(forwardCache);
  forwardCache.set(key, {
    data,
    expiresAt: Date.now() + GEOCODE_CACHE_TTL_MS,
  });
}

export function getCachedSuggestions(
  lat: number,
  lng: number,
  query: string,
  field: string
): CachedSuggestEnvelope | null {
  const key = buildSuggestCacheKey(lat, lng, query, field);
  const entry = suggestCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    suggestCache.delete(key);
    return null;
  }
  return entry.data;
}

export function setCachedSuggestions(
  lat: number,
  lng: number,
  query: string,
  field: string,
  data: CachedSuggestEnvelope
): void {
  const key = buildSuggestCacheKey(lat, lng, query, field);
  pruneCache(suggestCache);
  suggestCache.set(key, {
    data,
    expiresAt: Date.now() + SUGGEST_CACHE_TTL_MS,
  });
}

export function resetGeocodeCache(): void {
  cache.clear();
  forwardCache.clear();
  suggestCache.clear();
}
