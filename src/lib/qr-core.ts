import crypto from "node:crypto";
import QRCode from "qrcode";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIG_HEX_24_REGEX = /^[0-9a-f]{24}$/;
const NONCE_HEX_REGEX = /^[0-9a-f]{6,32}$/i;

export interface QrVerificationResult {
  valid: boolean;
  restaurantId?: string;
  nonce?: string;
  reason?: string;
}

function getQrHmacSecret(): string {
  const secret = process.env.QR_HMAC_SECRET;
  if (!secret || secret.trim().length < 8) {
    throw new Error(
      "Missing or too-short QR_HMAC_SECRET environment variable (minimum 8 characters)."
    );
  }
  return secret;
}

function computeSignature(restaurantId: string, nonce?: string): string {
  const secret = getQrHmacSecret();
  const message = nonce ? `v1:${restaurantId}:${nonce}` : `v1:${restaurantId}`;
  return crypto
    .createHmac("sha256", secret)
    .update(message, "utf8")
    .digest("hex")
    .slice(0, 24);
}

function timingSafeEqualUtf8(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function generateQrNonce(): string {
  return crypto.randomBytes(4).toString("hex");
}

/**
 * Generates an HMAC-SHA256 signed Food Direct Counter QR payload:
 *   fd://pay?mid=<restaurantId>&v=1&sig=<hmac_sha256_hex_24>
 * When an optional `nonce` is supplied (e.g. rotating a lost/compromised standee),
 * it is included in both the URL and HMAC input:
 *   fd://pay?mid=<restaurantId>&v=1&n=<nonce>&sig=<hmac_sha256_hex_24>
 */
export function generateSignedQrPayload(
  restaurantId: string,
  nonce?: string
): string {
  if (!UUID_REGEX.test(restaurantId)) {
    throw new RangeError("restaurantId must be a valid UUID.");
  }
  if (nonce !== undefined && !NONCE_HEX_REGEX.test(nonce)) {
    throw new RangeError("nonce must be a 6–32 character hex string.");
  }

  const normalizedId = restaurantId.toLowerCase();
  const normalizedNonce = nonce?.toLowerCase();
  const sig = computeSignature(normalizedId, normalizedNonce);

  if (normalizedNonce) {
    return `fd://pay?mid=${normalizedId}&v=1&n=${normalizedNonce}&sig=${sig}`;
  }
  return `fd://pay?mid=${normalizedId}&v=1&sig=${sig}`;
}

/**
 * Verifies a signed Food Direct Counter QR payload using constant-time comparison.
 * When `expectedToken` is provided (from `restaurants.qr_secret_token`), also performs
 * a constant-time equality check against the active database token so rotated/revoked
 * standees are rejected immediately.
 */
export function verifySignedQrPayload(
  qrString: string,
  expectedToken?: string
): QrVerificationResult {
  if (typeof qrString !== "string") {
    return { valid: false, reason: "QR payload must be a string" };
  }

  const trimmed = qrString.trim();
  if (!trimmed.startsWith("fd://pay?")) {
    return { valid: false, reason: "Invalid QR scheme or path" };
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { valid: false, reason: "Malformed QR URL" };
  }

  if (url.protocol !== "fd:" || url.hostname !== "pay") {
    return { valid: false, reason: "Invalid QR scheme or host" };
  }

  const version = url.searchParams.get("v");
  if (version !== "1") {
    return { valid: false, reason: "Unsupported QR version" };
  }

  const mid = url.searchParams.get("mid");
  if (!mid || !UUID_REGEX.test(mid)) {
    return { valid: false, reason: "Invalid or missing merchant restaurant ID" };
  }

  const sig = url.searchParams.get("sig");
  if (!sig || !SIG_HEX_24_REGEX.test(sig)) {
    return { valid: false, reason: "Invalid or missing HMAC signature" };
  }

  const nonceParam = url.searchParams.get("n");
  if (nonceParam !== null && !NONCE_HEX_REGEX.test(nonceParam)) {
    return { valid: false, reason: "Invalid QR nonce parameter" };
  }

  const normalizedId = mid.toLowerCase();
  const normalizedNonce = nonceParam?.toLowerCase();

  let expectedSig: string;
  try {
    expectedSig = computeSignature(normalizedId, normalizedNonce);
  } catch (err) {
    return {
      valid: false,
      reason: err instanceof Error ? err.message : "QR signing secret unavailable",
    };
  }

  if (!timingSafeEqualUtf8(sig, expectedSig)) {
    return { valid: false, reason: "Invalid HMAC signature" };
  }

  if (expectedToken !== undefined) {
    if (!timingSafeEqualUtf8(trimmed, expectedToken.trim())) {
      return { valid: false, reason: "QR token has been revoked or rotated" };
    }
  }

  return {
    valid: true,
    restaurantId: normalizedId,
    ...(normalizedNonce ? { nonce: normalizedNonce } : {}),
  };
}

/**
 * Generates a high-contrast PNG data URL for Counter QR standees and phone display.
 * Error correction level "H" and Deep Navy (#1B365D) modules ensure fast scans
 * in dim restaurant lighting.
 */
export async function generateQrDataUrl(payload: string): Promise<string> {
  return QRCode.toDataURL(payload, {
    errorCorrectionLevel: "H",
    margin: 2,
    width: 512,
    color: {
      dark: "#1B365D",
      light: "#FFFFFF",
    },
  });
}
