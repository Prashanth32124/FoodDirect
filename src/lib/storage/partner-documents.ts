import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import type { PartnerDocumentItem, PartnerType } from "@/types/database";

export const PARTNER_DOCS_BUCKET = "partner-documents";
export const PARTNER_DOCS_REF_PREFIX = `storage://${PARTNER_DOCS_BUCKET}/`;
export const MAX_PARTNER_DOC_BYTES = 5 * 1024 * 1024; // 5 MB
export const PARTNER_DOC_SIGNED_URL_TTL_SECONDS = 600; // 10 minutes

export class PartnerDocumentError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status = 400, code = "INVALID_DOCUMENT") {
    super(message);
    this.name = "PartnerDocumentError";
    this.status = status;
    this.code = code;
  }
}

const DATA_URL_REGEX =
  /^data:(image\/(?:jpeg|jpg|png|webp)|application\/pdf);base64,([A-Za-z0-9+/=\s]+)$/i;

export function parseAndValidatePartnerDocDataUrl(dataUrl: string): {
  buffer: Buffer;
  contentType: string;
  ext: string;
  normalizedDataUrl: string;
} {
  const trimmed = dataUrl.trim();
  const match = DATA_URL_REGEX.exec(trimmed);
  if (!match) {
    throw new PartnerDocumentError(
      "Document must be a base64 JPEG, PNG, WebP, or PDF data URL.",
      400,
      "INVALID_DOCUMENT_FORMAT"
    );
  }

  const rawMime = match[1].toLowerCase();
  const contentType = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
  const ext =
    contentType === "application/pdf"
      ? "pdf"
      : contentType === "image/jpeg"
        ? "jpg"
        : contentType.replace("image/", "");

  const cleanBase64 = match[2].replace(/\s+/g, "");
  const buffer = Buffer.from(cleanBase64, "base64");

  if (buffer.byteLength <= 0) {
    throw new PartnerDocumentError(
      "Document payload is empty.",
      400,
      "EMPTY_DOCUMENT"
    );
  }

  if (buffer.byteLength > MAX_PARTNER_DOC_BYTES) {
    throw new PartnerDocumentError(
      "Document exceeds the 5 MB limit. Please upload a smaller file.",
      400,
      "DOCUMENT_TOO_LARGE"
    );
  }

  return {
    buffer,
    contentType,
    ext,
    normalizedDataUrl: `data:${contentType};base64,${cleanBase64}`,
  };
}

export function validateOwnPartnerStorageRef(
  userId: string,
  storageRef: string
): string {
  const trimmed = storageRef.trim();
  const requiredPrefix = `${PARTNER_DOCS_REF_PREFIX}${userId}/`;
  if (!trimmed.startsWith(requiredPrefix) || trimmed.includes("..")) {
    throw new PartnerDocumentError(
      "Invalid partner document reference.",
      400,
      "INVALID_DOCUMENT_REF"
    );
  }
  return trimmed;
}

export function extractPartnerDocObjectPath(
  storedRef: string | null | undefined
): string | null {
  if (!storedRef) return null;
  const trimmed = storedRef.trim();
  if (trimmed.startsWith(PARTNER_DOCS_REF_PREFIX)) {
    const path = trimmed.slice(PARTNER_DOCS_REF_PREFIX.length);
    return path.length > 0 && !path.includes("..") ? path : null;
  }

  const markerSign = `/storage/v1/object/sign/${PARTNER_DOCS_BUCKET}/`;
  const idxSign = trimmed.indexOf(markerSign);
  if (idxSign !== -1) {
    const rawPath = trimmed.slice(idxSign + markerSign.length).split("?")[0];
    const decoded = decodeURIComponent(rawPath);
    return decoded.length > 0 && !decoded.includes("..") ? decoded : null;
  }

  return null;
}

export async function uploadPartnerDocument(params: {
  userId: string;
  partnerType: PartnerType;
  docType: string;
  dataUrl: string;
  fileName?: string;
}): Promise<PartnerDocumentItem> {
  const { buffer, contentType, ext, normalizedDataUrl } =
    parseAndValidatePartnerDocDataUrl(params.dataUrl);

  const safeDocType = params.docType
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "_")
    .slice(0, 40) || "document";
  const safeFileName = (params.fileName?.trim() || `${safeDocType}.${ext}`)
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .slice(0, 100);

  const allowFallback = process.env.NODE_ENV !== "production";
  const uploadedAt = new Date().toISOString();

  try {
    const admin = createAdminClient();
    const bucket = admin.storage?.from(PARTNER_DOCS_BUCKET);
    if (!bucket) {
      if (allowFallback) {
        return {
          doc_type: safeDocType,
          storage_ref: normalizedDataUrl,
          file_name: safeFileName,
          content_type: contentType,
          uploaded_at: uploadedAt,
        };
      }
      throw new PartnerDocumentError(
        "Partner documents storage bucket is unavailable.",
        503,
        "STORAGE_UNAVAILABLE"
      );
    }

    const objectPath = `${params.userId}/${params.partnerType.toLowerCase()}/${safeDocType}-${Date.now()}.${ext}`;
    const { error } = await bucket.upload(objectPath, buffer, {
      contentType,
      upsert: true,
      cacheControl: "3600",
    });

    if (error) {
      if (allowFallback) {
        console.warn(
          "[FoodDirect][PartnerDocs] Storage upload failed in non-prod; using data URL fallback:",
          error.message
        );
        return {
          doc_type: safeDocType,
          storage_ref: normalizedDataUrl,
          file_name: safeFileName,
          content_type: contentType,
          uploaded_at: uploadedAt,
        };
      }
      throw new PartnerDocumentError(
        `Failed to upload document: ${error.message}`,
        502,
        "STORAGE_UPLOAD_FAILED"
      );
    }

    return {
      doc_type: safeDocType,
      storage_ref: `${PARTNER_DOCS_REF_PREFIX}${objectPath}`,
      file_name: safeFileName,
      content_type: contentType,
      uploaded_at: uploadedAt,
    };
  } catch (err) {
    if (err instanceof PartnerDocumentError) {
      throw err;
    }
    if (allowFallback) {
      return {
        doc_type: safeDocType,
        storage_ref: normalizedDataUrl,
        file_name: safeFileName,
        content_type: contentType,
        uploaded_at: uploadedAt,
      };
    }
    throw new PartnerDocumentError(
      err instanceof Error ? err.message : "Failed to upload document.",
      502,
      "STORAGE_UPLOAD_FAILED"
    );
  }
}

export async function resolvePartnerDocumentSignedUrl(
  admin: ReturnType<typeof createAdminClient>,
  storedRef: string | null | undefined,
  expiresInSeconds: number = PARTNER_DOC_SIGNED_URL_TTL_SECONDS
): Promise<string | null> {
  if (!storedRef) return null;
  const trimmed = storedRef.trim();

  // Only allow short-lived signed URLs for bucket refs; allow data URLs only in non-prod
  const objectPath = extractPartnerDocObjectPath(trimmed);
  if (!objectPath) {
    if (
      process.env.NODE_ENV !== "production" &&
      trimmed.startsWith("data:")
    ) {
      return trimmed;
    }
    return null;
  }

  const bucket = admin.storage?.from(PARTNER_DOCS_BUCKET);
  if (!bucket || typeof bucket.createSignedUrl !== "function") {
    return null;
  }

  try {
    const { data, error } = await bucket.createSignedUrl(
      objectPath,
      expiresInSeconds
    );
    if (error || !data?.signedUrl) {
      console.warn("[FoodDirect][PartnerDocs] createSignedUrl failed:", {
        objectPath,
        error: error?.message ?? "no signedUrl returned",
      });
      return null;
    }
    return data.signedUrl;
  } catch (err) {
    console.warn("[FoodDirect][PartnerDocs] createSignedUrl threw:", {
      objectPath,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

export async function signPartnerDocuments(
  admin: ReturnType<typeof createAdminClient>,
  docs: PartnerDocumentItem[] | null | undefined,
  expiresInSeconds: number = PARTNER_DOC_SIGNED_URL_TTL_SECONDS
): Promise<PartnerDocumentItem[]> {
  if (!Array.isArray(docs) || docs.length === 0) {
    return [];
  }

  return Promise.all(
    docs.map(async (doc) => {
      const signedUrl = await resolvePartnerDocumentSignedUrl(
        admin,
        doc.storage_ref,
        expiresInSeconds
      );
      return {
        doc_type: doc.doc_type,
        storage_ref: doc.storage_ref,
        file_name: doc.file_name,
        content_type: doc.content_type,
        uploaded_at: doc.uploaded_at,
        signed_url: signedUrl,
      };
    })
  );
}
