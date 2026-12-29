import {
  getCachedForwardGeocode,
  getCachedGeocode,
  setCachedForwardGeocode,
  setCachedGeocode,
  type CachedForwardGeocodeResult,
  type CachedGeocodeResult,
} from "@/lib/geocode-cache";

export type StructuredGeocodeResult = CachedGeocodeResult;
export type ForwardGeocodeResult = CachedForwardGeocodeResult;

export interface GeocodingProvider {
  readonly name: string;
  isConfigured(): boolean;
  reverseGeocode(lat: number, lng: number): Promise<StructuredGeocodeResult | null>;
  forwardGeocode(query: string): Promise<ForwardGeocodeResult | null>;
}

const NOMINATIM_HEADERS = {
  "User-Agent": "FoodDirect/1.0 (https://food-direct-rosy.vercel.app)",
  "Accept-Language": "en",
  Accept: "application/json",
};

/**
 * Strips administrative zone suffixes such as "(Urban)", "(Rural)",
 * "Urban", or "Rural" so they are never injected into customer addresses.
 */
export function stripZoneLabels(value: string | undefined | null): string {
  if (!value) return "";
  return value
    .replace(/\(\s*(?:urban|rural)\s*\)/gi, " ")
    .replace(/\b(?:urban|rural)\b/gi, " ")
    .replace(/\s*,\s*,+/g, ", ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,;-]+|[\s,;-]+$/g, "")
    .trim();
}

function dedupeJoin(parts: Array<string | undefined | null>): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of parts) {
    const val = stripZoneLabels(raw);
    if (!val) continue;
    const key = val.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(val);
  }
  return out.join(", ");
}

function pickGoogleComponent(
  components: Array<{ long_name?: string; short_name?: string; types?: string[] }> | undefined,
  types: string[]
): string {
  if (!components) return "";
  for (const t of types) {
    const found = components.find((c) => Array.isArray(c.types) && c.types.includes(t));
    if (found?.long_name?.trim()) {
      return stripZoneLabels(found.long_name);
    }
  }
  return "";
}

class GoogleMapsGeocodingProvider implements GeocodingProvider {
  readonly name = "google_maps";

  private getApiKey(): string {
    return process.env.GOOGLE_MAPS_API_KEY?.trim() ?? "";
  }

  isConfigured(): boolean {
    return this.getApiKey().length > 0;
  }

  async reverseGeocode(lat: number, lng: number): Promise<StructuredGeocodeResult | null> {
    const key = this.getApiKey();
    if (!key) return null;

    const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${encodeURIComponent(
      `${lat},${lng}`
    )}&language=en&key=${encodeURIComponent(key)}`;

    const res = await fetch(url, {
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    if (!res.ok) return null;

    const data = (await res.json()) as {
      status?: string;
      results?: Array<{
        formatted_address?: string;
        address_components?: Array<{ long_name?: string; short_name?: string; types?: string[] }>;
      }>;
    };
    const first = data.status === "OK" ? data.results?.[0] : undefined;
    if (!first) return null;

    const comps = first.address_components;
    const house_number = pickGoogleComponent(comps, ["street_number", "subpremise"]);
    const building = pickGoogleComponent(comps, ["premise", "establishment"]);
    const road = pickGoogleComponent(comps, ["route"]);
    const neighbourhood = pickGoogleComponent(comps, [
      "sublocality_level_2",
      "sublocality_level_1",
      "neighborhood",
      "sublocality",
    ]);
    const city = pickGoogleComponent(comps, ["locality", "administrative_area_level_2"]);
    const state = pickGoogleComponent(comps, ["administrative_area_level_1"]);
    const postcode = pickGoogleComponent(comps, ["postal_code"]);
    const street = dedupeJoin([house_number, building, road]);
    const area = neighbourhood || city || "Current Location";
    const formattedAddress =
      dedupeJoin([street, area, city, state, postcode]) ||
      stripZoneLabels(first.formatted_address);

    if (!formattedAddress) return null;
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
      postcode,
      pincode: postcode,
      lat,
      lng,
    };
  }

  async forwardGeocode(query: string): Promise<ForwardGeocodeResult | null> {
    const key = this.getApiKey();
    if (!key) return null;

    const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(
      query
    )}&region=in&language=en&key=${encodeURIComponent(key)}`;

    const res = await fetch(url, {
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    if (!res.ok) return null;

    const data = (await res.json()) as {
      status?: string;
      results?: Array<{
        formatted_address?: string;
        geometry?: { location?: { lat?: number; lng?: number } };
        address_components?: Array<{ long_name?: string; types?: string[] }>;
      }>;
    };
    const first = data.status === "OK" ? data.results?.[0] : undefined;
    const lat = first?.geometry?.location?.lat;
    const lng = first?.geometry?.location?.lng;
    if (
      !first ||
      typeof lat !== "number" ||
      typeof lng !== "number" ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lng)
    ) {
      return null;
    }

    return {
      lat,
      lng,
      formattedAddress: stripZoneLabels(first.formatted_address),
      city: pickGoogleComponent(first.address_components, ["locality", "administrative_area_level_2"]),
      pincode: pickGoogleComponent(first.address_components, ["postal_code"]),
    };
  }
}

/**
 * Adapter slot for Mappls (MapmyIndia) Geocoding API.
 * Configure MAPPLS_API_KEY in server env to activate once provisioned.
 */
class MapplsGeocodingProvider implements GeocodingProvider {
  readonly name = "mappls";

  isConfigured(): boolean {
    return Boolean(process.env.MAPPLS_API_KEY?.trim());
  }

  async reverseGeocode(): Promise<StructuredGeocodeResult | null> {
    return null;
  }

  async forwardGeocode(): Promise<ForwardGeocodeResult | null> {
    return null;
  }
}

/**
 * Adapter slot for Ola Maps Geocoding API.
 * Configure OLA_MAPS_API_KEY in server env to activate once provisioned.
 */
class OlaMapsGeocodingProvider implements GeocodingProvider {
  readonly name = "ola_maps";

  isConfigured(): boolean {
    return Boolean(process.env.OLA_MAPS_API_KEY?.trim());
  }

  async reverseGeocode(): Promise<StructuredGeocodeResult | null> {
    return null;
  }

  async forwardGeocode(): Promise<ForwardGeocodeResult | null> {
    return null;
  }
}

class NominatimGeocodingProvider implements GeocodingProvider {
  readonly name = "nominatim";

  isConfigured(): boolean {
    return true;
  }

  async reverseGeocode(lat: number, lng: number): Promise<StructuredGeocodeResult | null> {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
      String(lat)
    )}&lon=${encodeURIComponent(String(lng))}&zoom=18&addressdetails=1`;

    const res = await fetch(url, {
      headers: NOMINATIM_HEADERS,
      signal: AbortSignal.timeout(6000),
      cache: "no-store",
    });

    if (!res.ok) return null;

    const data = (await res.json()) as {
      display_name?: string;
      address?: {
        house_number?: string;
        building?: string;
        house_name?: string;
        amenity?: string;
        shop?: string;
        office?: string;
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

    const house_number = stripZoneLabels(addr?.house_number);
    const building = stripZoneLabels(
      addr?.building || addr?.house_name || addr?.amenity || addr?.shop || addr?.office
    );
    const road = stripZoneLabels(
      addr?.road || addr?.pedestrian || addr?.footway || addr?.residential || addr?.path
    );
    const neighbourhood = stripZoneLabels(
      addr?.neighbourhood ||
        addr?.suburb ||
        addr?.quarter ||
        addr?.city_district ||
        addr?.hamlet
    );
    const city = stripZoneLabels(
      addr?.city ||
        addr?.town ||
        addr?.village ||
        addr?.state_district ||
        addr?.county
    );
    const state = stripZoneLabels(addr?.state);
    const postcode = stripZoneLabels(addr?.postcode);
    const street = [house_number, building, road].filter(Boolean).join(" ").trim();
    const area =
      neighbourhood ||
      stripZoneLabels(addr?.village || addr?.town || addr?.hamlet) ||
      city ||
      "Current Location";

    const formattedAddress =
      dedupeJoin([street, area, city, state, postcode]) ||
      stripZoneLabels(data.display_name);

    if (!formattedAddress) return null;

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
      postcode,
      pincode: postcode,
      lat,
      lng,
    };
  }

  async forwardGeocode(query: string): Promise<ForwardGeocodeResult | null> {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(
      query
    )}&countrycodes=in&addressdetails=1&limit=1`;

    const res = await fetch(url, {
      headers: NOMINATIM_HEADERS,
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });

    if (!res.ok) return null;

    const list = (await res.json()) as Array<{
      lat?: string;
      lon?: string;
      display_name?: string;
      address?: {
        city?: string;
        town?: string;
        village?: string;
        state_district?: string;
        postcode?: string;
      };
    }>;

    const first = Array.isArray(list) ? list[0] : undefined;
    if (!first) return null;
    const lat = Number(first.lat);
    const lng = Number(first.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

    return {
      lat,
      lng,
      formattedAddress: stripZoneLabels(first.display_name),
      city: stripZoneLabels(
        first.address?.city ||
          first.address?.town ||
          first.address?.village ||
          first.address?.state_district
      ),
      pincode: stripZoneLabels(first.address?.postcode),
    };
  }
}

class BigDataCloudReverseProvider implements GeocodingProvider {
  readonly name = "bigdatacloud";

  isConfigured(): boolean {
    return true;
  }

  async reverseGeocode(lat: number, lng: number): Promise<StructuredGeocodeResult | null> {
    const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(
      String(lat)
    )}&longitude=${encodeURIComponent(String(lng))}&localityLanguage=en`;

    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(6000),
      cache: "no-store",
    });

    if (!res.ok) return null;

    const data = (await res.json()) as {
      locality?: string;
      city?: string;
      principalSubdivision?: string;
      postcode?: string;
    };

    const city = stripZoneLabels(data.city || data.locality);
    const state = stripZoneLabels(data.principalSubdivision);
    const postcode = stripZoneLabels(data.postcode);
    const neighbourhood = stripZoneLabels(data.locality);
    const area = neighbourhood || city || state || "Current Location";

    const formattedAddress = dedupeJoin([area, city, state, postcode]);
    if (!formattedAddress) return null;

    return {
      house_number: "",
      building: "",
      road: "",
      neighbourhood,
      area,
      formattedAddress,
      street: "",
      city,
      state,
      postcode,
      pincode: postcode,
      lat,
      lng,
    };
  }

  async forwardGeocode(): Promise<ForwardGeocodeResult | null> {
    return null;
  }
}

export function getGeocodingProviders(): GeocodingProvider[] {
  return [
    new GoogleMapsGeocodingProvider(),
    new MapplsGeocodingProvider(),
    new OlaMapsGeocodingProvider(),
    new NominatimGeocodingProvider(),
    new BigDataCloudReverseProvider(),
  ];
}

export async function reverseGeocodeCoords(
  lat: number,
  lng: number
): Promise<StructuredGeocodeResult | null> {
  const cached = getCachedGeocode(lat, lng);
  if (cached) return cached;

  for (const provider of getGeocodingProviders()) {
    if (!provider.isConfigured()) continue;
    try {
      const result = await provider.reverseGeocode(lat, lng);
      if (result) {
        setCachedGeocode(lat, lng, result);
        return result;
      }
    } catch {
      // Try next provider in chain
    }
  }

  return null;
}

export async function forwardGeocodeAddress(
  query: string
): Promise<ForwardGeocodeResult | null> {
  const cleaned = stripZoneLabels(query);
  if (!cleaned) return null;

  const cached = getCachedForwardGeocode(cleaned);
  if (cached) return cached;

  for (const provider of getGeocodingProviders()) {
    if (!provider.isConfigured()) continue;
    try {
      const result = await provider.forwardGeocode(cleaned);
      if (result) {
        setCachedForwardGeocode(cleaned, result);
        return result;
      }
    } catch {
      // Try next provider in chain
    }
  }

  return null;
}
