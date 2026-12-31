import crypto from "node:crypto";
import QRCode from "qrcode";
import { haversineDistanceMeters } from "@/lib/geo";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FDQR1_REGEX =
  /^FDQR1:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([1-9]\d{0,5}):([0-9a-f]{16})$/i;

export const MAX_PICKUP_QR_PROXIMITY_METERS = 200;
const ACCURATE_GPS_THRESHOLD_M = 80;

export function getMaxPickupQrProximityMeters(): number {
  const raw = Number(process.env.PICKUP_QR_PROXIMITY_METERS ?? "");
  return Number.isFinite(raw) && raw >= 20 && raw <= 5000
    ? Math.round(raw)
    : MAX_PICKUP_QR_PROXIMITY_METERS;
}

/**
 * Resolves the server-only secret used to sign FDQR1 restaurant pickup QR tokens.
 * NEVER uses PAYU_MERCHANT_SALT or SUPABASE_SERVICE_ROLE_KEY.
 */
function getRestaurantQrSigningSecret(): string {
  const primary = process.env.QR_SIGNING_SECRET?.trim();
  if (primary && primary.length >= 8) return primary;

  const secondary = process.env.QR_HMAC_SECRET?.trim();
  if (secondary && secondary.length >= 8) return secondary;

  // Domain-separated fallback only when neither secret is configured (dev/preview/bootstrap).
  const scope = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || "dev";
  return `fdqr1-fallback:${scope}`;
}

function computeFdqr1Sig16(restaurantId: string, version: number): string {
  const secret = getRestaurantQrSigningSecret();
  const message = `FDQR1:${restaurantId.toLowerCase()}:${version}`;
  return crypto
    .createHmac("sha256", secret)
    .update(message, "utf8")
    .digest("hex")
    .slice(0, 16);
}

function timingSafeEqualUtf8(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Generates a deterministic HMAC-SHA256 compact token unique to one restaurant & version:
 *   FDQR1:<restaurant_id>:<qr_token_version>:<sig16>
 */
export function generateRestaurantPickupQrToken(
  restaurantId: string,
  version: number
): string {
  if (!UUID_REGEX.test(restaurantId)) {
    throw new RangeError("restaurantId must be a valid UUID.");
  }
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new RangeError("version must be a positive integer.");
  }
  const normalizedId = restaurantId.toLowerCase();
  const sig16 = computeFdqr1Sig16(normalizedId, version);
  return `FDQR1:${normalizedId}:${version}:${sig16}`;
}

export interface RestaurantPickupQrVerificationResult {
  valid: boolean;
  restaurantId?: string;
  version?: number;
  reason?: string;
}

/**
 * Parses and constant-time verifies an FDQR1 restaurant pickup QR token.
 */
export function parseAndVerifyRestaurantPickupQr(
  token: string
): RestaurantPickupQrVerificationResult {
  if (typeof token !== "string") {
    return { valid: false, reason: "QR token must be a string." };
  }
  const trimmed = token.trim();
  const match = FDQR1_REGEX.exec(trimmed);
  if (!match) {
    return { valid: false, reason: "Invalid FDQR1 restaurant QR format." };
  }

  const restaurantId = match[1]!.toLowerCase();
  const version = Number(match[2]);
  const providedSig = match[3]!.toLowerCase();
  if (!Number.isSafeInteger(version) || version < 1) {
    return { valid: false, reason: "Invalid QR version number." };
  }

  const expectedSig = computeFdqr1Sig16(restaurantId, version);
  if (!timingSafeEqualUtf8(providedSig, expectedSig)) {
    return { valid: false, reason: "Invalid restaurant QR signature." };
  }

  return {
    valid: true,
    restaurantId,
    version,
  };
}

/**
 * Generates a crisp, high-contrast Food Direct emerald/charcoal QR PNG data URL
 * for printable restaurant pickup stickers.
 */
export async function generateRestaurantPickupQrDataUrl(
  token: string
): Promise<string> {
  return QRCode.toDataURL(token, {
    errorCorrectionLevel: "H",
    margin: 2,
    width: 512,
    color: {
      dark: "#111827",
      light: "#FFFFFF",
    },
  });
}

export interface PickupProximityResult {
  distanceM: number | null;
  flagged: boolean;
  blocked: boolean;
  maxMeters: number;
}

/**
 * Evaluates driver GPS distance against the restaurant location during pickup scan.
 * - Blocks ONLY when accurate GPS (accuracy <= 80m or omitted) is beyond maxMeters.
 * - Flags `qr_proximity_flagged = true` when distance exceeds maxMeters with coarse GPS
 *   or when GPS was unavailable.
 */
export function evaluatePickupProximity(params: {
  driverLat?: number | null;
  driverLng?: number | null;
  driverAccuracyM?: number | null;
  restaurantLat: number;
  restaurantLng: number;
  maxMeters?: number;
}): PickupProximityResult {
  const maxMeters = params.maxMeters ?? getMaxPickupQrProximityMeters();
  const hasCoords =
    typeof params.driverLat === "number" &&
    Number.isFinite(params.driverLat) &&
    typeof params.driverLng === "number" &&
    Number.isFinite(params.driverLng) &&
    !(params.driverLat === 0 && params.driverLng === 0);

  if (!hasCoords) {
    return {
      distanceM: null,
      flagged: true,
      blocked: false,
      maxMeters,
    };
  }

  const distanceM = Math.round(
    haversineDistanceMeters(
      params.driverLat!,
      params.driverLng!,
      params.restaurantLat,
      params.restaurantLng
    )
  );

  if (distanceM <= maxMeters) {
    return {
      distanceM,
      flagged: false,
      blocked: false,
      maxMeters,
    };
  }

  const acc = params.driverAccuracyM;
  const isAccurateGps =
    acc === undefined ||
    acc === null ||
    (Number.isFinite(acc) && acc >= 0 && acc <= ACCURATE_GPS_THRESHOLD_M);

  return {
    distanceM,
    flagged: true,
    blocked: isAccurateGps,
    maxMeters,
  };
}
