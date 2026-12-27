import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";

export const EVIDENCE_BUCKET = "delivery-evidence";
export const EVIDENCE_REF_PREFIX = `storage://${EVIDENCE_BUCKET}/`;
export const MAX_EVIDENCE_BYTES = 650_000;
export const DEFAULT_SIGNED_URL_TTL_SECONDS = 900; // 15 minutes

export type EvidencePhotoKind =
  | "pickup-bill"
  | "handover"
  | "dispute-open-bag"
  | "quality-claim";

export class EvidencePhotoError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 400, code = "INVALID_PHOTO") {
    super(message);
    this.name = "EvidencePhotoError";
    this.status = status;
    this.code = code;
  }
}

const DATA_URL_REGEX =
  /^data:image\/(jpeg|jpg|webp|png);base64,([A-Za-z0-9+/=\s]+)$/i;

export function parseAndValidatePhotoDataUrl(dataUrl: string): {
  buffer: Buffer;
  contentType: string;
  ext: string;
  normalizedDataUrl: string;
} {
  const trimmed = dataUrl.trim();
  const match = DATA_URL_REGEX.exec(trimmed);
  if (!match) {
    throw new EvidencePhotoError(
      "Photo must be a valid base64-encoded JPEG, PNG, or WebP image data URL.",
      400,
      "INVALID_PHOTO_FORMAT"
    );
  }

  const rawSubtype = match[1].toLowerCase();
  const ext = rawSubtype === "jpeg" || rawSubtype === "jpg" ? "jpg" : rawSubtype;
  const contentType = ext === "jpg" ? "image/jpeg" : `image/${ext}`;
  const cleanBase64 = match[2].replace(/\s+/g, "");
  const buffer = Buffer.from(cleanBase64, "base64");

  if (buffer.byteLength <= 0) {
    throw new EvidencePhotoError("Photo payload is empty.", 400, "EMPTY_PHOTO");
  }

  if (buffer.byteLength > MAX_EVIDENCE_BYTES) {
    throw new EvidencePhotoError(
      `Photo exceeds maximum allowed size (${Math.round(MAX_EVIDENCE_BYTES / 1024)} KB). Please recapture with camera compression.`,
      400,
      "PHOTO_TOO_LARGE"
    );
  }

  return {
    buffer,
    contentType,
    ext,
    normalizedDataUrl: `data:${contentType};base64,${cleanBase64}`,
  };
}

/**
 * Extracts the bucket object path from a canonical `storage://delivery-evidence/...`
 * reference or a legacy Supabase `/storage/v1/object/(public|sign)/delivery-evidence/...` URL.
 */
export function extractEvidenceObjectPath(
  storedRef: string | null | undefined
): string | null {
  if (!storedRef) return null;
  const trimmed = storedRef.trim();
  if (trimmed.startsWith(EVIDENCE_REF_PREFIX)) {
    const path = trimmed.slice(EVIDENCE_REF_PREFIX.length);
    return path.length > 0 ? path : null;
  }

  const markerPublic = `/storage/v1/object/public/${EVIDENCE_BUCKET}/`;
  const idxPub = trimmed.indexOf(markerPublic);
  if (idxPub !== -1) {
    const rawPath = trimmed.slice(idxPub + markerPublic.length).split("?")[0];
    return rawPath.length > 0 ? decodeURIComponent(rawPath) : null;
  }

  const markerSign = `/storage/v1/object/sign/${EVIDENCE_BUCKET}/`;
  const idxSign = trimmed.indexOf(markerSign);
  if (idxSign !== -1) {
    const rawPath = trimmed.slice(idxSign + markerSign.length).split("?")[0];
    return rawPath.length > 0 ? decodeURIComponent(rawPath) : null;
  }

  return null;
}

/**
 * Resolves a stored evidence reference (`storage://delivery-evidence/...`) to a
 * short-lived signed URL using the service-role client. Leaves `data:image/` or
 * external URLs untouched for non-prod/test compatibility.
 */
export async function resolveEvidencePhotoUrl(
  admin: ReturnType<typeof createAdminClient>,
  storedRef: string | null | undefined,
  expiresInSeconds: number = DEFAULT_SIGNED_URL_TTL_SECONDS
): Promise<string | null> {
  if (!storedRef) return null;
  const objectPath = extractEvidenceObjectPath(storedRef);
  if (!objectPath) {
    return storedRef;
  }

  const storageBucket = admin.storage?.from(EVIDENCE_BUCKET);
  if (!storageBucket || typeof storageBucket.createSignedUrl !== "function") {
    return null;
  }

  try {
    const { data, error } = await storageBucket.createSignedUrl(
      objectPath,
      expiresInSeconds
    );
    if (error || !data?.signedUrl) {
      console.warn("[FoodDirect][Evidence] createSignedUrl failed:", {
        objectPath,
        error: error?.message ?? "no signedUrl returned",
      });
      return null;
    }
    return data.signedUrl;
  } catch (err) {
    console.warn("[FoodDirect][Evidence] createSignedUrl threw:", {
      objectPath,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

export async function signOrderEvidencePhotos<
  T extends {
    pickup_bill_photo_url?: string | null;
    handover_photo_url?: string | null;
    dispute_open_bag_photo_url?: string | null;
  },
>(
  admin: ReturnType<typeof createAdminClient>,
  order: T,
  expiresInSeconds: number = DEFAULT_SIGNED_URL_TTL_SECONDS
): Promise<T> {
  const [pickup, handover, dispute] = await Promise.all([
    resolveEvidencePhotoUrl(admin, order.pickup_bill_photo_url, expiresInSeconds),
    resolveEvidencePhotoUrl(admin, order.handover_photo_url, expiresInSeconds),
    resolveEvidencePhotoUrl(
      admin,
      order.dispute_open_bag_photo_url,
      expiresInSeconds
    ),
  ]);

  return {
    ...order,
    ...(order.pickup_bill_photo_url !== undefined
      ? { pickup_bill_photo_url: pickup }
      : {}),
    ...(order.handover_photo_url !== undefined
      ? { handover_photo_url: handover }
      : {}),
    ...(order.dispute_open_bag_photo_url !== undefined
      ? { dispute_open_bag_photo_url: dispute }
      : {}),
  };
}

export async function signRefundTicketPhoto<
  T extends { claim_photo_url?: string | null },
>(
  admin: ReturnType<typeof createAdminClient>,
  ticket: T,
  expiresInSeconds: number = DEFAULT_SIGNED_URL_TTL_SECONDS
): Promise<T> {
  if (!ticket.claim_photo_url) return ticket;
  const signed = await resolveEvidencePhotoUrl(
    admin,
    ticket.claim_photo_url,
    expiresInSeconds
  );
  return {
    ...ticket,
    claim_photo_url: signed,
  };
}

export interface UploadedEvidenceResult {
  /** Canonical reference stored in PostgreSQL (`storage://delivery-evidence/...`). */
  storedRef: string;
  /** Short-lived signed URL for immediate UI display & realtime broadcasts. */
  signedUrl: string;
}

/**
 * Uploads a validated live-camera evidence photo to the PRIVATE Supabase Storage
 * bucket `delivery-evidence` and returns both its canonical storage ref (for DB)
 * and a short-lived signed URL (for immediate response/broadcast).
 *
 * SECURITY: In production (`NODE_ENV === "production"`), NEVER falls back to
 * data URLs — throws an explicit `EvidencePhotoError` if storage fails.
 */
export async function uploadEvidencePhotoWithSignedUrl(params: {
  orderId: string;
  kind: EvidencePhotoKind;
  photoDataUrl: string;
  expiresInSeconds?: number;
}): Promise<UploadedEvidenceResult> {
  const { buffer, contentType, ext, normalizedDataUrl } =
    parseAndValidatePhotoDataUrl(params.photoDataUrl);

  const isProd = process.env.NODE_ENV === "production";
  const allowFallback = !isProd;
  const ttl = params.expiresInSeconds ?? DEFAULT_SIGNED_URL_TTL_SECONDS;

  try {
    const admin = createAdminClient();
    const storageBucket = admin.storage?.from(EVIDENCE_BUCKET);
    if (!storageBucket) {
      if (allowFallback) {
        return { storedRef: normalizedDataUrl, signedUrl: normalizedDataUrl };
      }
      throw new EvidencePhotoError(
        "Private evidence storage bucket is unavailable in production.",
        503,
        "STORAGE_UNAVAILABLE"
      );
    }

    const objectPath = `${params.orderId}/${params.kind}-${Date.now()}.${ext}`;
    const { error: uploadError } = await storageBucket.upload(
      objectPath,
      buffer,
      {
        contentType,
        upsert: true,
        cacheControl: "3600",
      }
    );

    if (uploadError) {
      if (allowFallback) {
        console.warn(
          "[FoodDirect][Evidence] Storage upload failed in non-prod; using compressed data URL fallback:",
          uploadError.message
        );
        return { storedRef: normalizedDataUrl, signedUrl: normalizedDataUrl };
      }
      throw new EvidencePhotoError(
        `Failed to upload evidence photo to private storage: ${uploadError.message}`,
        502,
        "STORAGE_UPLOAD_FAILED"
      );
    }

    const storedRef = `${EVIDENCE_REF_PREFIX}${objectPath}`;
    const signedUrl = await resolveEvidencePhotoUrl(admin, storedRef, ttl);
    if (!signedUrl) {
      if (allowFallback) {
        return { storedRef, signedUrl: normalizedDataUrl };
      }
      throw new EvidencePhotoError(
        "Photo uploaded, but failed to generate a short-lived signed URL.",
        502,
        "STORAGE_SIGN_FAILED"
      );
    }

    return { storedRef, signedUrl };
  } catch (err) {
    if (err instanceof EvidencePhotoError) {
      throw err;
    }
    if (allowFallback) {
      return { storedRef: normalizedDataUrl, signedUrl: normalizedDataUrl };
    }
    throw new EvidencePhotoError(
      err instanceof Error ? err.message : "Failed to upload evidence photo.",
      502,
      "STORAGE_UPLOAD_FAILED"
    );
  }
}

export async function uploadEvidencePhoto(params: {
  orderId: string;
  kind: EvidencePhotoKind;
  photoDataUrl: string;
}): Promise<string> {
  const result = await uploadEvidencePhotoWithSignedUrl(params);
  return result.storedRef;
}
