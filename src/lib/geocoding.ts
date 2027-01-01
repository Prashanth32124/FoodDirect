import {
  isIndianDoorNumber,
  stripDistanceSuffix,
} from "@/lib/address-form-helpers";
import { haversineDistanceMeters } from "@/lib/geo";
import {
  getCachedForwardGeocode,
  getCachedGeocode,
  getCachedSuggestions,
  setCachedForwardGeocode,
  setCachedGeocode,
  setCachedSuggestions,
  type CachedAddressSuggestion,
  type CachedForwardGeocodeResult,
  type CachedGeocodeResult,
  type GeocodeProviderTag,
} from "@/lib/geocode-cache";

export type { GeocodeProviderTag };

export type StructuredGeocodeResult = CachedGeocodeResult;
export type ForwardGeocodeResult = CachedForwardGeocodeResult;
export type AddressSuggestion = CachedAddressSuggestion;

export type AddressSuggestField = "building_street" | "landmark" | "area_locality" | "any";

export interface SuggestNearbyInput {
  query: string;
  lat: number;
  lng: number;
  field?: AddressSuggestField;
}

export interface GeocodingProvider {
  readonly name: string;
  isConfigured(): boolean;
  reverseGeocode(lat: number, lng: number): Promise<StructuredGeocodeResult | null>;
  forwardGeocode(query: string): Promise<ForwardGeocodeResult | null>;
  suggestNearby(input: SuggestNearbyInput): Promise<AddressSuggestion[]>;
}

const NOMINATIM_HEADERS = {
  "User-Agent": "FoodDirect/1.0 (https://food-direct-rosy.vercel.app)",
  "Accept-Language": "en",
  Accept: "application/json",
};

const MAX_SUGGESTIONS = 6;
// ~15 km viewbox bias covering all of Vijayawada around user's pin
const VIEWBOX_LAT_DELTA = 0.135;
const VIEWBOX_LNG_DELTA = 0.135;

const GENERIC_ROAD_NAMES = new Set([
  "road",
  "rd",
  "street",
  "st",
  "lane",
  "ln",
  "unnamed road",
  "unnamed",
]);

const STREET_OR_LOCALITY_REGEX =
  /\b(?:lane|road|rd|street|st|nagar|colony|avenue|ave|cross|circle|junction|enclave|puram|pet|peta|layout|market|highway|nh)\b/i;

/**
 * Returns true for bare generic road tokens like "Road", "Unnamed Road", "Street", or "Lane".
 */
export function isGenericRoadName(value: string | null | undefined): boolean {
  const clean = stripZoneLabels(value).toLowerCase().replace(/[^a-z0-9\s]+/g, "").trim();
  if (!clean) return false;
  return GENERIC_ROAD_NAMES.has(clean);
}

/**
 * Returns true when a token looks like a street or locality name rather than a door/house number
 * (e.g. "Lane Moghalrajpuram", "MG Road", "Revenue Colony").
 * Still allows door numbers like "No.40-6-3", "40-6/1-18", "34-2-79/A", "Plot No.6", "Block No. 4".
 */
export function isStreetOrLocalityName(value: string | null | undefined): boolean {
  const clean = stripZoneLabels(value);
  if (!clean) return false;
  return STREET_OR_LOCALITY_REGEX.test(clean);
}

function filterHouseNumberParts(parts: Array<string | undefined | null>): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of parts) {
    const cleaned = stripZoneLabels(raw);
    if (!cleaned) continue;
    // Handle comma-joined strings like "No.40-6-3, Lane Moghalrajpuram"
    const subParts = cleaned.split(",");
    for (const sub of subParts) {
      const val = stripZoneLabels(sub);
      if (!val || isStreetOrLocalityName(val)) continue;
      const key = val.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(val);
    }
  }
  return out.join(", ");
}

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

const PLACES_V1_FIELD_MASK =
  "places.id,places.displayName,places.formattedAddress,places.shortFormattedAddress,places.addressComponents,places.location";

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

function pickGoogleComponentFromResults(
  results: Array<{
    address_components?: Array<{ long_name?: string; short_name?: string; types?: string[] }>;
  }>,
  types: string[]
): string {
  for (const r of results) {
    const val = pickGoogleComponent(r.address_components, types);
    if (val) return val;
  }
  return "";
}

interface PlacesV1AddressComponent {
  longText?: string;
  shortText?: string;
  types?: string[];
}

interface PlacesV1Place {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  shortFormattedAddress?: string;
  addressComponents?: PlacesV1AddressComponent[];
  location?: { latitude?: number; longitude?: number };
}

function pickPlacesV1Component(
  components: PlacesV1AddressComponent[] | undefined,
  types: string[]
): string {
  if (!components) return "";
  for (const t of types) {
    const found = components.find((c) => Array.isArray(c.types) && c.types.includes(t));
    if (found?.longText?.trim()) {
      return stripZoneLabels(found.longText);
    }
  }
  return "";
}

function cleanPlaceText(value: string | undefined | null): string {
  return stripDistanceSuffix(stripZoneLabels(value));
}

function normCompare(value: string | undefined | null): string {
  return cleanPlaceText(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function mapPlacesV1ToSuggestion(
  place: PlacesV1Place,
  input: SuggestNearbyInput
): AddressSuggestion {
  const comps = place.addressComponents;
  const displayName = cleanPlaceText(place.displayName?.text);
  const subpremise = cleanPlaceText(pickPlacesV1Component(comps, ["subpremise"]));
  const streetNumber = cleanPlaceText(pickPlacesV1Component(comps, ["street_number"]));
  let house_number = filterHouseNumberParts([subpremise, streetNumber]);
  const rawPremise = cleanPlaceText(pickPlacesV1Component(comps, ["premise"]));
  const poi = cleanPlaceText(
    pickPlacesV1Component(comps, ["point_of_interest", "establishment"])
  );
  const rawRoute = cleanPlaceText(pickPlacesV1Component(comps, ["route"]));
  const route = isGenericRoadName(rawRoute) ? "" : rawRoute;
  const area = cleanPlaceText(
    pickPlacesV1Component(comps, [
      "sublocality_level_2",
      "sublocality_level_1",
      "neighborhood",
      "sublocality",
    ])
  );
  const city = cleanPlaceText(
    pickPlacesV1Component(comps, ["locality", "administrative_area_level_2"])
  );
  const pincode = pickPlacesV1Component(comps, ["postal_code"])
    .replace(/\D/g, "")
    .slice(0, 6);

  // Route Indian door numbers (e.g. "34-2-79/A") into house_number rather than building/landmark
  let premise = rawPremise;
  if (premise && isIndianDoorNumber(premise)) {
    house_number = filterHouseNumberParts([house_number, premise]);
    premise = "";
  }
  const cleanDisplayName = isIndianDoorNumber(displayName) ? "" : displayName;
  if (displayName && isIndianDoorNumber(displayName)) {
    house_number = filterHouseNumberParts([house_number, displayName]);
  }

  const buildingStreet =
    cleanDisplayName || dedupeJoin([premise || poi, route]);

  // Only populate landmark with a DISTINCT named POI/establishment (never a door number or duplicate)
  const rawLandmarkCandidate =
    poi &&
    !isIndianDoorNumber(poi) &&
    normCompare(poi) !== normCompare(buildingStreet) &&
    normCompare(poi) !== normCompare(area) &&
    normCompare(poi) !== normCompare(city)
      ? poi
      : "";

  const areaLocality =
    input.field === "area_locality" ? area || cleanDisplayName : area;
  const label =
    displayName ||
    cleanPlaceText(place.shortFormattedAddress) ||
    cleanPlaceText(place.formattedAddress) ||
    dedupeJoin([house_number, buildingStreet, areaLocality, city, pincode]);
  const lat = place.location?.latitude;
  const lng = place.location?.longitude;

  return {
    label,
    ...(house_number ? { house_number } : {}),
    building_street: buildingStreet,
    landmark: rawLandmarkCandidate,
    area_locality: areaLocality,
    city,
    pincode,
    lat: typeof lat === "number" && Number.isFinite(lat) ? lat : input.lat,
    lng: typeof lng === "number" && Number.isFinite(lng) ? lng : input.lng,
    distance_m: null,
  };
}

function isBareCityName(value: string | undefined | null, city?: string | null): boolean {
  const clean = stripZoneLabels(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (!clean) return false;
  const cleanCity = stripZoneLabels(city).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (cleanCity && clean === cleanCity) return true;
  // Common bare city names returned by OSM road/polygon tags
  return clean === "vijayawada" || clean === "hyderabad" || clean === "chennai" || clean === "bengaluru" || clean === "bangalore" || clean === "guntur";
}

function dedupeAndRankSuggestions(
  items: AddressSuggestion[],
  originLat: number,
  originLng: number
): AddressSuggestion[] {
  const seen = new Set<string>();
  const out: AddressSuggestion[] = [];

  for (const raw of items) {
    const city = cleanPlaceText(raw.city);
    let house_number = filterHouseNumberParts([cleanPlaceText(raw.house_number)]);
    const area_locality = isBareCityName(raw.area_locality, city)
      ? ""
      : cleanPlaceText(raw.area_locality);
    let building_street =
      isBareCityName(raw.building_street, city) ||
      isGenericRoadName(raw.building_street)
        ? ""
        : cleanPlaceText(raw.building_street);
    let landmark =
      isBareCityName(raw.landmark, city) || isGenericRoadName(raw.landmark)
        ? ""
        : cleanPlaceText(raw.landmark);
    const rawLabel = cleanPlaceText(raw.label);
    const pincode = stripZoneLabels(raw.pincode).replace(/\D/g, "").slice(0, 6);

    // Route Indian door numbers into house_number and keep them out of landmark
    if (building_street && isIndianDoorNumber(building_street)) {
      house_number = filterHouseNumberParts([house_number, building_street]);
      building_street = "";
    }
    if (landmark && isIndianDoorNumber(landmark)) {
      house_number = filterHouseNumberParts([house_number, landmark]);
      landmark = "";
    }
    // Never duplicate building_street, area_locality, or city inside landmark
    if (
      landmark &&
      (normCompare(landmark) === normCompare(building_street) ||
        normCompare(landmark) === normCompare(area_locality) ||
        normCompare(landmark) === normCompare(city))
    ) {
      landmark = "";
    }

    // Skip city-only entries when house/building/street/landmark/area are all empty
    if (!house_number && !building_street && !landmark && !area_locality) continue;
    if (isBareCityName(rawLabel, city)) continue;

    // Prefer building/place/road name first in chip labels (never "Vijayawada • 2.0km")
    const effectiveLabel =
      (rawLabel && !isBareCityName(rawLabel.split(",")[0], city) ? rawLabel : "") ||
      dedupeJoin([house_number, building_street || landmark, area_locality, city]);
    if (!effectiveLabel || isBareCityName(effectiveLabel, city)) continue;

    const key = effectiveLabel.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const hasCoords =
      Number.isFinite(raw.lat) &&
      Number.isFinite(raw.lng) &&
      (Math.abs(raw.lat) > 1e-6 || Math.abs(raw.lng) > 1e-6);

    const distance_m = hasCoords
      ? Math.round(haversineDistanceMeters(originLat, originLng, raw.lat, raw.lng))
      : null;

    out.push({
      label: effectiveLabel,
      ...(house_number ? { house_number } : {}),
      building_street,
      landmark,
      area_locality,
      city,
      pincode,
      lat: hasCoords ? raw.lat : originLat,
      lng: hasCoords ? raw.lng : originLng,
      distance_m,
    });
  }

  // Sort closer results first when distances are available
  out.sort((a, b) => {
    const da = a.distance_m ?? Number.MAX_SAFE_INTEGER;
    const db = b.distance_m ?? Number.MAX_SAFE_INTEGER;
    return da - db;
  });

  return out.slice(0, MAX_SUGGESTIONS);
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
    const results = data.status === "OK" && Array.isArray(data.results) ? data.results : [];
    const first = results[0];
    if (!first) return null;

    // Scan top results so exact Vijayawada premise / subpremise / POI / establishment names are preserved
    const topResults = results.slice(0, 4);
    const subpremise = pickGoogleComponentFromResults(topResults, ["subpremise"]);
    const streetNumber = pickGoogleComponentFromResults(topResults, ["street_number"]);
    let house_number = filterHouseNumberParts([subpremise, streetNumber]);
    let building = pickGoogleComponentFromResults(topResults, [
      "premise",
      "point_of_interest",
      "establishment",
    ]);
    if (building && isIndianDoorNumber(building)) {
      house_number = filterHouseNumberParts([house_number, building]);
      building = "";
    }
    const rawRoad = pickGoogleComponentFromResults(topResults, ["route"]);
    const road = isGenericRoadName(rawRoad) ? "" : rawRoad;
    const neighbourhood = pickGoogleComponentFromResults(topResults, [
      "sublocality_level_2",
      "sublocality_level_1",
      "neighborhood",
      "sublocality",
    ]);
    const city = pickGoogleComponentFromResults(topResults, [
      "locality",
      "administrative_area_level_2",
    ]);
    const state = pickGoogleComponentFromResults(topResults, [
      "administrative_area_level_1",
    ]);
    const postcode = pickGoogleComponentFromResults(topResults, ["postal_code"]);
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

  async suggestNearby(input: SuggestNearbyInput): Promise<AddressSuggestion[]> {
    const key = this.getApiKey();
    if (!key) return [];

    const trimmedQuery = input.query.trim();
    const headers = {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask": PLACES_V1_FIELD_MASK,
    };

    if (!trimmedQuery) {
      // Places API (New): Nearby Search (Essentials/Pro field mask only — zero Enterprise fields)
      const res = await fetch("https://places.googleapis.com/v1/places:searchNearby", {
        method: "POST",
        headers,
        body: JSON.stringify({
          maxResultCount: MAX_SUGGESTIONS,
          rankPreference: "DISTANCE",
          languageCode: "en",
          locationRestriction: {
            circle: {
              center: { latitude: input.lat, longitude: input.lng },
              radius: 500,
            },
          },
        }),
        signal: AbortSignal.timeout(4500),
        cache: "no-store",
      });
      if (!res.ok) {
        console.warn("[geocode][google:searchNearby] HTTP", res.status);
        return [];
      }
      const data = (await res.json()) as { places?: PlacesV1Place[] };
      if (!Array.isArray(data.places)) return [];
      return data.places
        .slice(0, MAX_SUGGESTIONS)
        .map((place) => mapPlacesV1ToSuggestion(place, input));
    }

    // Places API (New): Text Search with location bias (Essentials/Pro field mask only)
    const res = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers,
      body: JSON.stringify({
        textQuery: trimmedQuery,
        pageSize: MAX_SUGGESTIONS,
        languageCode: "en",
        regionCode: "IN",
        locationBias: {
          circle: {
            center: { latitude: input.lat, longitude: input.lng },
            radius: 15000,
          },
        },
      }),
      signal: AbortSignal.timeout(4500),
      cache: "no-store",
    });
    if (!res.ok) {
      console.warn("[geocode][google:searchText] HTTP", res.status);
      return [];
    }
    const data = (await res.json()) as { places?: PlacesV1Place[] };
    if (!Array.isArray(data.places)) return [];
    return data.places
      .slice(0, MAX_SUGGESTIONS)
      .map((place) => mapPlacesV1ToSuggestion(place, input));
  }
}

/**
 * Adapter slot for Mappls (MapmyIndia) Geocoding & Autosuggest API.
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

  async suggestNearby(): Promise<AddressSuggestion[]> {
    return [];
  }
}

/**
 * Adapter slot for Ola Maps Geocoding & Autocomplete API.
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

  async suggestNearby(): Promise<AddressSuggestion[]> {
    return [];
  }
}

interface NominatimAddress {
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
}

interface NominatimPlaceItem {
  lat?: string;
  lon?: string;
  name?: string;
  display_name?: string;
  namedetails?: { name?: string };
  address?: NominatimAddress;
}

function mapNominatimPlaceToSuggestion(
  item: NominatimPlaceItem,
  fallbackLat: number,
  fallbackLng: number
): AddressSuggestion {
  const addr = item.address;
  const named = cleanPlaceText(item.namedetails?.name || item.name);
  let houseNumber = filterHouseNumberParts([cleanPlaceText(addr?.house_number)]);
  const rawCity = cleanPlaceText(
    addr?.city || addr?.town || addr?.village || addr?.state_district || addr?.county
  );
  const rawBuilding = cleanPlaceText(
    addr?.building || addr?.house_name || addr?.amenity || addr?.shop || addr?.office || named
  );
  let building = isBareCityName(rawBuilding, rawCity) ? "" : rawBuilding;
  if (building && isIndianDoorNumber(building)) {
    houseNumber = filterHouseNumberParts([houseNumber, building]);
    building = "";
  }
  const roadRaw = cleanPlaceText(
    addr?.road || addr?.pedestrian || addr?.footway || addr?.residential || addr?.path
  );
  const road =
    isBareCityName(roadRaw, rawCity) || isGenericRoadName(roadRaw) ? "" : roadRaw;
  const areaRaw = cleanPlaceText(
    addr?.neighbourhood ||
      addr?.suburb ||
      addr?.quarter ||
      addr?.city_district ||
      addr?.hamlet ||
      addr?.village ||
      addr?.town
  );
  const area = isBareCityName(areaRaw, rawCity) ? "" : areaRaw;
  const city = rawCity;
  const pincode = stripZoneLabels(addr?.postcode).replace(/\D/g, "").slice(0, 6);
  const buildingStreet = dedupeJoin([building, road]);

  // Only set landmark when there is a DISTINCT named amenity/shop/office POI
  const distinctPoi = cleanPlaceText(addr?.amenity || addr?.shop || addr?.office);
  const landmark =
    distinctPoi &&
    !isBareCityName(distinctPoi, rawCity) &&
    !isIndianDoorNumber(distinctPoi) &&
    normCompare(distinctPoi) !== normCompare(buildingStreet) &&
    normCompare(distinctPoi) !== normCompare(area)
      ? distinctPoi
      : "";

  const lat = Number(item.lat);
  const lng = Number(item.lon);

  return {
    label: dedupeJoin([
      houseNumber,
      buildingStreet || (isBareCityName(named, city) ? "" : named),
      area,
      city,
      pincode,
    ]),
    ...(houseNumber ? { house_number: houseNumber } : {}),
    building_street: buildingStreet,
    landmark,
    area_locality: area,
    city,
    pincode,
    lat: Number.isFinite(lat) ? lat : fallbackLat,
    lng: Number.isFinite(lng) ? lng : fallbackLng,
    distance_m: null,
  };
}

class NominatimGeocodingProvider implements GeocodingProvider {
  readonly name = "nominatim";

  isConfigured(): boolean {
    return true;
  }

  async reverseGeocode(lat: number, lng: number): Promise<StructuredGeocodeResult | null> {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
      String(lat)
    )}&lon=${encodeURIComponent(String(lng))}&zoom=18&addressdetails=1&extratags=1&namedetails=1`;

    const res = await fetch(url, {
      headers: NOMINATIM_HEADERS,
      signal: AbortSignal.timeout(6000),
      cache: "no-store",
    });

    if (!res.ok) return null;

    const data = (await res.json()) as {
      display_name?: string;
      address?: NominatimAddress;
    };

    const addr = data.address;
    if (!addr && !data.display_name) return null;

    const city = stripZoneLabels(
      addr?.city ||
        addr?.town ||
        addr?.village ||
        addr?.state_district ||
        addr?.county
    );
    let house_number = filterHouseNumberParts([stripZoneLabels(addr?.house_number)]);
    const buildingRaw = stripZoneLabels(
      addr?.building || addr?.house_name || addr?.amenity || addr?.shop || addr?.office
    );
    let building = isBareCityName(buildingRaw, city) ? "" : buildingRaw;
    if (building && isIndianDoorNumber(building)) {
      house_number = filterHouseNumberParts([house_number, building]);
      building = "";
    }
    const roadRaw = stripZoneLabels(
      addr?.road || addr?.pedestrian || addr?.footway || addr?.residential || addr?.path
    );
    // OSM occasionally labels unnamed regional polygons with the bare city name or generic "Road".
    const road =
      isBareCityName(roadRaw, city) || isGenericRoadName(roadRaw) ? "" : roadRaw;
    const neighbourhoodRaw = stripZoneLabels(
      addr?.neighbourhood ||
        addr?.suburb ||
        addr?.quarter ||
        addr?.city_district ||
        addr?.hamlet
    );
    const neighbourhood = isBareCityName(neighbourhoodRaw, city)
      ? ""
      : neighbourhoodRaw;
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

  async suggestNearby(input: SuggestNearbyInput): Promise<AddressSuggestion[]> {
    const trimmed = stripZoneLabels(input.query);
    if (!trimmed) return [];

    // Biased viewbox around the customer's GPS / map pin with bounded=0 so results stay India-wide if needed
    const left = (input.lng - VIEWBOX_LNG_DELTA).toFixed(5);
    const top = (input.lat + VIEWBOX_LAT_DELTA).toFixed(5);
    const right = (input.lng + VIEWBOX_LNG_DELTA).toFixed(5);
    const bottom = (input.lat - VIEWBOX_LAT_DELTA).toFixed(5);

    const url =
      `https://nominatim.openstreetmap.org/search?format=jsonv2` +
      `&q=${encodeURIComponent(trimmed)}` +
      `&countrycodes=in` +
      `&viewbox=${encodeURIComponent(`${left},${top},${right},${bottom}`)}` +
      `&bounded=0&addressdetails=1&extratags=1&namedetails=1&limit=${MAX_SUGGESTIONS}`;

    const res = await fetch(url, {
      headers: NOMINATIM_HEADERS,
      signal: AbortSignal.timeout(4500),
      cache: "no-store",
    });

    if (!res.ok) return [];
    const list = (await res.json()) as NominatimPlaceItem[];
    if (!Array.isArray(list)) return [];

    return list.map((item) => mapNominatimPlaceToSuggestion(item, input.lat, input.lng));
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

  async suggestNearby(): Promise<AddressSuggestion[]> {
    return [];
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

function toProviderTag(name: string): GeocodeProviderTag {
  if (name === "google_maps") return "google";
  if (name === "mappls") return "mappls";
  if (name === "ola_maps") return "ola_maps";
  if (name === "nominatim") return "nominatim";
  if (name === "bigdatacloud") return "bigdatacloud";
  return "none";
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
        const tagged: StructuredGeocodeResult = {
          ...result,
          provider: toProviderTag(provider.name),
        };
        setCachedGeocode(lat, lng, tagged);
        return tagged;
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

/**
 * Builds quick one-tap chips from the pin's reverse-geocode components
 * (plus nearby provider suggestions when available).
 */
function buildQuickChipsFromReverse(
  rev: StructuredGeocodeResult | null,
  lat: number,
  lng: number
): AddressSuggestion[] {
  if (!rev) return [];
  const chips: AddressSuggestion[] = [];
  const city = stripZoneLabels(rev.city);
  const rawArea = stripZoneLabels(rev.neighbourhood || rev.area);
  const area = isBareCityName(rawArea, city) ? "" : rawArea;
  const rawHouse = filterHouseNumberParts([cleanPlaceText(rev.house_number)]);
  const rawBuilding = isBareCityName(rev.building, city) ? "" : cleanPlaceText(rev.building);
  const houseIsDoor = rawBuilding && isIndianDoorNumber(rawBuilding);
  const house_number = houseIsDoor ? filterHouseNumberParts([rawHouse, rawBuilding]) : rawHouse;
  const building = houseIsDoor ? "" : rawBuilding;
  const road =
    isBareCityName(rev.road, city) || isGenericRoadName(rev.road)
      ? ""
      : cleanPlaceText(rev.road);
  const pincode = stripZoneLabels(rev.pincode || rev.postcode)
    .replace(/\D/g, "")
    .slice(0, 6);

  if (building) {
    chips.push({
      label: dedupeJoin([building, area]),
      ...(house_number ? { house_number } : {}),
      building_street: dedupeJoin([building, road]),
      landmark: "",
      area_locality: area,
      city,
      pincode,
      lat,
      lng,
      distance_m: 0,
    });
  }
  if (road) {
    chips.push({
      label: dedupeJoin([road, area]),
      ...(house_number ? { house_number } : {}),
      building_street: road,
      landmark: "",
      area_locality: area,
      city,
      pincode,
      lat,
      lng,
      distance_m: 0,
    });
  }
  if (area) {
    chips.push({
      label: dedupeJoin([area, city]),
      building_street: "",
      landmark: "",
      area_locality: area,
      city,
      pincode,
      lat,
      lng,
      distance_m: 0,
    });
  }
  return chips;
}

/**
 * Returns up to 6 deduplicated, location-biased address/landmark suggestions
 * around `(lat, lng)` along with the non-secret provider name that answered.
 */
export async function suggestNearbyAddressesWithMeta(
  input: SuggestNearbyInput
): Promise<{ suggestions: AddressSuggestion[]; provider: GeocodeProviderTag }> {
  const field: AddressSuggestField = input.field ?? "any";
  const cleanedQuery = stripZoneLabels(input.query);

  const cached = getCachedSuggestions(input.lat, input.lng, cleanedQuery, field);
  if (cached) return cached;

  const collected: AddressSuggestion[] = [];
  let activeProvider: GeocodeProviderTag = "none";

  if (!cleanedQuery) {
    try {
      const rev = await reverseGeocodeCoords(input.lat, input.lng);
      if (rev?.provider) activeProvider = rev.provider;

      // Ask configured providers with empty query first (e.g. Google Places v1 Nearby Search)
      for (const provider of getGeocodingProviders()) {
        if (!provider.isConfigured()) continue;
        try {
          const items = await provider.suggestNearby({
            query: "",
            lat: input.lat,
            lng: input.lng,
            field,
          });
          if (items.length > 0) {
            collected.push(...items);
            activeProvider = toProviderTag(provider.name);
            break;
          }
        } catch {
          // Try next provider gracefully
        }
      }

      collected.push(...buildQuickChipsFromReverse(rev, input.lat, input.lng));

      // If we still only have a few chips and have a REAL road/area (never bare city!), seed Nominatim
      const revRoad = rev && !isBareCityName(rev.road, rev.city) ? rev.road : "";
      const revArea = rev && !isBareCityName(rev.area, rev.city) ? rev.area : "";
      if (collected.length < 3 && (revRoad || revArea)) {
        const seedQuery = dedupeJoin([revRoad || revArea, rev?.city]);
        if (seedQuery.length >= 3) {
          const nom = new NominatimGeocodingProvider();
          try {
            const extra = await nom.suggestNearby({
              query: seedQuery,
              lat: input.lat,
              lng: input.lng,
              field,
            });
            if (extra.length > 0 && activeProvider === "none") {
              activeProvider = "nominatim";
            }
            collected.push(...extra);
          } catch {
            // Ignore upstream failure gracefully
          }
        }
      }
    } catch {
      // Never block user on suggestion lookup failure
    }
  } else if (cleanedQuery.length >= 3) {
    for (const provider of getGeocodingProviders()) {
      if (!provider.isConfigured()) continue;
      try {
        const items = await provider.suggestNearby({
          query: cleanedQuery,
          lat: input.lat,
          lng: input.lng,
          field,
        });
        if (items.length > 0) {
          collected.push(...items);
          activeProvider = toProviderTag(provider.name);
          break;
        }
      } catch {
        // Try next provider gracefully
      }
    }
  }

const NOMINATIM_MAX_DISTANCE_METERS = 25_000;

  let ranked = dedupeAndRankSuggestions(collected, input.lat, input.lng);
  if (activeProvider === "nominatim") {
    ranked = ranked.filter(
      (s) => s.distance_m === null || s.distance_m <= NOMINATIM_MAX_DISTANCE_METERS
    );
  }
  const envelope = {
    suggestions: ranked,
    provider: activeProvider,
  };
  setCachedSuggestions(input.lat, input.lng, cleanedQuery, field, envelope);
  return envelope;
}

export async function suggestNearbyAddresses(
  input: SuggestNearbyInput
): Promise<AddressSuggestion[]> {
  const { suggestions } = await suggestNearbyAddressesWithMeta(input);
  return suggestions;
}
