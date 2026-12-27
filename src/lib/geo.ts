/**
 * Geographic distance utilities (WGS-84 spherical Haversine formula).
 * Used for pilot geofence checks and 5-point QR payout GPS proximity verification.
 */

export const EARTH_RADIUS_METERS = 6_371_000;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

function assertValidLatitude(lat: number, label: string): void {
  if (typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90) {
    throw new RangeError(`${label} must be a finite number between -90 and 90.`);
  }
}

function assertValidLongitude(lng: number, label: string): void {
  if (typeof lng !== "number" || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    throw new RangeError(`${label} must be a finite number between -180 and 180.`);
  }
}

/**
 * Returns the great-circle distance in meters between two WGS-84 coordinates.
 */
export function haversineDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  assertValidLatitude(lat1, "lat1");
  assertValidLongitude(lng1, "lng1");
  assertValidLatitude(lat2, "lat2");
  assertValidLongitude(lng2, "lng2");

  if (lat1 === lat2 && lng1 === lng2) {
    return 0;
  }

  const phi1 = toRadians(lat1);
  const phi2 = toRadians(lat2);
  const deltaPhi = toRadians(lat2 - lat1);
  const deltaLambda = toRadians(lng2 - lng1);

  const sinHalfLat = Math.sin(deltaPhi / 2);
  const sinHalfLng = Math.sin(deltaLambda / 2);

  const a =
    sinHalfLat * sinHalfLat +
    Math.cos(phi1) * Math.cos(phi2) * sinHalfLng * sinHalfLng;
  const clampedA = Math.min(1, Math.max(0, a));
  const c = 2 * Math.atan2(Math.sqrt(clampedA), Math.sqrt(1 - clampedA));

  return EARTH_RADIUS_METERS * c;
}

/**
 * Returns true if the two coordinates are within `maxMeters` (inclusive).
 */
export function isWithinDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
  maxMeters: number
): boolean {
  if (typeof maxMeters !== "number" || !Number.isFinite(maxMeters) || maxMeters < 0) {
    throw new RangeError("maxMeters must be a non-negative finite number.");
  }

  return haversineDistanceMeters(lat1, lng1, lat2, lng2) <= maxMeters;
}
