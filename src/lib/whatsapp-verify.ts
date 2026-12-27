import "server-only";

import crypto from "node:crypto";

export const CHALLENGE_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const CHALLENGE_TTL_MS = 10 * 60 * 1000;
export const CHALLENGE_REUSE_WINDOW_MS = 2 * 60 * 1000;
export const MAX_NEW_CHALLENGES_PER_HOUR = 5;
export const WHATSAPP_PHONE_CONFLICT_MESSAGE =
  "This WhatsApp number is already linked to another Food Direct account.";

/**
 * Generates a unique-format verification code: `FD-XXXXXX`
 * using 6 unambiguous uppercase alphanumeric characters.
 */
export function generateVerificationCode(): string {
  let suffix = "";
  for (let i = 0; i < 6; i += 1) {
    suffix +=
      CHALLENGE_CODE_ALPHABET[
        crypto.randomInt(0, CHALLENGE_CODE_ALPHABET.length)
      ];
  }
  return `FD-${suffix}`;
}

/**
 * Extracts a verification code matching `\bFD-[A-Z0-9]{6}\b` (case-insensitive)
 * and returns it normalized to uppercase.
 */
export function extractVerificationCode(text: string): string | null {
  if (!text) return null;
  const match = /\b(FD-[A-Z0-9]{6})\b/i.exec(text);
  return match ? match[1].toUpperCase() : null;
}

/**
 * Normalizes a Meta WhatsApp `message.from` string to canonical E.164 (`+${digits}`).
 */
export function normalizeWhatsAppPhone(rawFrom: string): string | null {
  const digits = rawFrom.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) {
    return null;
  }
  return `+${digits}`;
}

/**
 * Returns true if the string looks like a verified E.164 phone number (`+` followed by 8–15 digits).
 */
export function isVerifiedPhoneNumber(
  phone: string | null | undefined
): boolean {
  if (!phone) return false;
  return /^\+\d{8,15}$/.test(phone.trim());
}

/**
 * Builds the WhatsApp pre-filled deep link and display details for a challenge code.
 */
export function buildWhatsAppChallengeLinks(
  code: string,
  rawBusinessNumber?: string
): {
  prefill_text: string;
  whatsapp_url: string;
  business_phone: string;
} {
  const raw =
    rawBusinessNumber ?? process.env.NEXT_PUBLIC_WHATSAPP_VERIFY_NUMBER ?? "";
  const digitsOnly = raw.replace(/\D/g, "");
  const prefill_text = `Verify Food Direct: ${code}`;
  const whatsapp_url = `https://wa.me/${digitsOnly}?text=${encodeURIComponent(
    prefill_text
  )}`;
  const business_phone = digitsOnly ? `+${digitsOnly}` : "";

  return { prefill_text, whatsapp_url, business_phone };
}

/**
 * Verifies Meta's `X-Hub-Signature-256` HMAC-SHA256 signature over the raw request body
 * using `WHATSAPP_APP_SECRET` and constant-time comparison.
 */
export function verifyMetaWebhookSignature(
  rawBody: string | Buffer,
  signatureHeader: string | null,
  appSecretOverride?: string
): boolean {
  const secret = appSecretOverride ?? process.env.WHATSAPP_APP_SECRET?.trim();
  if (!secret || !signatureHeader) {
    return false;
  }

  const trimmed = signatureHeader.trim();
  if (!trimmed.startsWith("sha256=")) {
    return false;
  }

  const providedHex = trimmed.slice("sha256=".length);
  if (!/^[a-fA-F0-9]{64}$/.test(providedHex)) {
    return false;
  }

  const expectedHex = crypto
    .createHmac("sha256", secret)
    .update(rawBody)
    .digest("hex");

  const providedBuf = Buffer.from(providedHex, "hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

/**
 * Timing-safe comparison for Meta webhook subscription `hub.verify_token`.
 */
export function verifyMetaVerifyToken(
  providedToken: string | null,
  expectedTokenOverride?: string
): boolean {
  const expected =
    expectedTokenOverride ?? process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim();
  if (!expected || !providedToken) {
    return false;
  }

  const providedHash = crypto
    .createHash("sha256")
    .update(providedToken)
    .digest();
  const expectedHash = crypto.createHash("sha256").update(expected).digest();

  return crypto.timingSafeEqual(providedHash, expectedHash);
}
