import { haversineDistanceMeters } from "@/lib/geo";

export const DEFAULT_DRIVER_ACCEPT_RADIUS_KM = 2.5;
export const DEFAULT_DRIVER_PREVIEW_RADIUS_KM = 5.0;
export const DEFAULT_ROAD_DISTANCE_FACTOR = 1.3;
export const MAX_ACCEPT_ACCURACY_BUFFER_METERS = 150;

function readPositiveEnvNumber(key: string, fallback: number): number {
  if (typeof process === "undefined" || !process.env) {
    return fallback;
  }
  const raw = process.env[key];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function getDriverAcceptRadiusKm(): number {
  return readPositiveEnvNumber(
    "DRIVER_ACCEPT_RADIUS_KM",
    DEFAULT_DRIVER_ACCEPT_RADIUS_KM
  );
}

export function getDriverPreviewRadiusKm(): number {
  const acceptRadius = getDriverAcceptRadiusKm();
  const configured = readPositiveEnvNumber(
    "DRIVER_PREVIEW_RADIUS_KM",
    DEFAULT_DRIVER_PREVIEW_RADIUS_KM
  );
  return Math.max(acceptRadius, configured);
}

export function getRoadDistanceFactor(): number {
  const configured = readPositiveEnvNumber(
    "ROAD_DISTANCE_FACTOR",
    DEFAULT_ROAD_DISTANCE_FACTOR
  );
  return configured >= 1 ? configured : DEFAULT_ROAD_DISTANCE_FACTOR;
}

export function roundKm1(km: number): number {
  return Math.round(km * 10) / 10;
}

export function roundKm2(km: number): number {
  return Math.round(km * 100) / 100;
}

export interface DriverJobMetricsInput {
  driverLat: number | null;
  driverLng: number | null;
  restaurantLat: number;
  restaurantLng: number;
  customerLat: number;
  customerLng: number;
  acceptRadiusKm?: number;
  previewRadiusKm?: number;
  roadDistanceFactor?: number;
}

export interface DriverJobMetrics {
  pickup_distance_km: number | null;
  drop_distance_km: number;
  total_distance_km: number | null;
  straight_line_pickup_km: number | null;
  can_accept: boolean;
  within_preview_radius: boolean;
  accept_radius_km: number;
  preview_radius_km: number;
  distance_to_zone_km: number | null;
}

/**
 * Computes estimated road pickup/drop/total distances and strict straight-line
 * accept/preview radius status for a driver job card.
 */
export function computeDriverJobMetrics(
  params: DriverJobMetricsInput
): DriverJobMetrics {
  const acceptRadiusKm = params.acceptRadiusKm ?? getDriverAcceptRadiusKm();
  const previewRadiusKm = Math.max(
    acceptRadiusKm,
    params.previewRadiusKm ?? getDriverPreviewRadiusKm()
  );
  const roadFactor = params.roadDistanceFactor ?? getRoadDistanceFactor();

  const straightDropKm =
    haversineDistanceMeters(
      params.restaurantLat,
      params.restaurantLng,
      params.customerLat,
      params.customerLng
    ) / 1000;
  const drop_distance_km = roundKm1(straightDropKm * roadFactor);

  const hasDriverCoords =
    typeof params.driverLat === "number" &&
    Number.isFinite(params.driverLat) &&
    typeof params.driverLng === "number" &&
    Number.isFinite(params.driverLng);

  if (!hasDriverCoords) {
    return {
      pickup_distance_km: null,
      drop_distance_km,
      total_distance_km: null,
      straight_line_pickup_km: null,
      can_accept: false,
      within_preview_radius: true,
      accept_radius_km: acceptRadiusKm,
      preview_radius_km: previewRadiusKm,
      distance_to_zone_km: null,
    };
  }

  const rawStraightPickupKm =
    haversineDistanceMeters(
      params.driverLat as number,
      params.driverLng as number,
      params.restaurantLat,
      params.restaurantLng
    ) / 1000;
  const straight_line_pickup_km = roundKm2(rawStraightPickupKm);
  const pickup_distance_km = roundKm1(rawStraightPickupKm * roadFactor);
  const total_distance_km = roundKm1(pickup_distance_km + drop_distance_km);
  const can_accept = rawStraightPickupKm <= acceptRadiusKm;
  const within_preview_radius = rawStraightPickupKm <= previewRadiusKm;
  const distance_to_zone_km = can_accept
    ? 0
    : roundKm1(Math.max(0.1, rawStraightPickupKm - acceptRadiusKm));

  return {
    pickup_distance_km,
    drop_distance_km,
    total_distance_km,
    straight_line_pickup_km,
    can_accept,
    within_preview_radius,
    accept_radius_km: acceptRadiusKm,
    preview_radius_km: previewRadiusKm,
    distance_to_zone_km,
  };
}

export interface DriverAcceptRadiusCheck {
  allowed: boolean;
  straightLinePickupKm: number;
  acceptRadiusKm: number;
  effectiveLimitKm: number;
  accuracyMeters: number;
  errorMessage: string | null;
}

/**
 * Validates whether a driver is inside the accept geofence around the restaurant
 * (accept radius + capped GPS accuracy buffer up to 150m).
 */
export function evaluateDriverAcceptRadius(params: {
  driverLat: number;
  driverLng: number;
  restaurantLat: number;
  restaurantLng: number;
  restaurantName: string;
  accuracyMeters?: number | null;
}): DriverAcceptRadiusCheck {
  const acceptRadiusKm = getDriverAcceptRadiusKm();
  const safeAccuracyMeters =
    typeof params.accuracyMeters === "number" &&
    Number.isFinite(params.accuracyMeters) &&
    params.accuracyMeters > 0
      ? Math.round(params.accuracyMeters)
      : 0;
  const accuracyBufferKm =
    Math.min(safeAccuracyMeters, MAX_ACCEPT_ACCURACY_BUFFER_METERS) / 1000;
  const effectiveLimitKm = acceptRadiusKm + accuracyBufferKm;
  const rawStraightPickupKm =
    haversineDistanceMeters(
      params.driverLat,
      params.driverLng,
      params.restaurantLat,
      params.restaurantLng
    ) / 1000;

  const bypassGps =
    typeof process !== "undefined" &&
    process.env?.BYPASS_GPS_FOR_LOCAL_DEV === "true" &&
    process.env?.NODE_ENV !== "production";

  const allowed = bypassGps || rawStraightPickupKm <= effectiveLimitKm;

  return {
    allowed,
    straightLinePickupKm: roundKm2(rawStraightPickupKm),
    acceptRadiusKm,
    effectiveLimitKm: roundKm2(effectiveLimitKm),
    accuracyMeters: safeAccuracyMeters,
    errorMessage: allowed
      ? null
      : `Move within ${acceptRadiusKm} km of ${params.restaurantName} to accept this order (you are ${rawStraightPickupKm.toFixed(1)} km away).`,
  };
}

/**
 * Returns the exact locked driver payout in integer paise.
 * Never exceeds the customer's locked delivery_fee_paise.
 */
export function resolveLockedDriverPayoutPaise(order: {
  delivery_base_paise?: number | null;
  delivery_fee_paise: number;
}): number {
  if (
    typeof order.delivery_base_paise === "number" &&
    Number.isFinite(order.delivery_base_paise) &&
    order.delivery_base_paise >= 0
  ) {
    return Math.min(order.delivery_base_paise, order.delivery_fee_paise);
  }
  return order.delivery_fee_paise;
}
