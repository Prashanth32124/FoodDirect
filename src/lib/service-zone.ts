/**
 * Shared configurable serviceability / geofence config for Food Direct.
 * Client-and-server safe (zero server-only imports).
 */

import { haversineDistanceMeters } from "@/lib/geo";

export const SERVICE_ZONE_CITY = "Vijayawada";
export const DEFAULT_SERVICE_CENTER_LAT = 16.5062;
export const DEFAULT_SERVICE_CENTER_LNG = 80.648;
export const DEFAULT_SERVICE_RADIUS_KM = 15;
export const DEFAULT_SERVICE_RADIUS_METERS = DEFAULT_SERVICE_RADIUS_KM * 1000;
export const DEFAULT_RESTAURANT_DELIVERY_RADIUS_KM = 15;

export interface ServiceZoneConfig {
  centerLat: number;
  centerLng: number;
  radiusKm: number;
  maxRadiusMeters: number;
}

export const DEFAULT_SERVICE_ZONE: ServiceZoneConfig = {
  centerLat: DEFAULT_SERVICE_CENTER_LAT,
  centerLng: DEFAULT_SERVICE_CENTER_LNG,
  radiusKm: DEFAULT_SERVICE_RADIUS_KM,
  maxRadiusMeters: DEFAULT_SERVICE_RADIUS_METERS,
};

/**
 * Returns true when `(lat, lng)` falls inside the configured circular service zone
 * (straight-line Haversine distance <= `zone.maxRadiusMeters`).
 */
export function isInsideServiceZone(
  lat: number,
  lng: number,
  zone: ServiceZoneConfig = DEFAULT_SERVICE_ZONE
): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return false;
  }
  return (
    haversineDistanceMeters(lat, lng, zone.centerLat, zone.centerLng) <=
    zone.maxRadiusMeters
  );
}

/**
 * Coerces a restaurant's `delivery_radius_km` column (numeric or string from PostgREST)
 * into meters, falling back cleanly to `fallbackMaxMeters` when unset or invalid.
 */
export function resolveRestaurantDeliveryRadiusMeters(
  deliveryRadiusKm: number | string | null | undefined,
  fallbackMaxMeters: number = DEFAULT_SERVICE_RADIUS_METERS
): number {
  if (deliveryRadiusKm === null || deliveryRadiusKm === undefined || deliveryRadiusKm === "") {
    return fallbackMaxMeters;
  }
  const parsed = Number(deliveryRadiusKm);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallbackMaxMeters;
  }
  return Math.round(parsed * 1000);
}
