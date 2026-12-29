import type {
  AdminRole,
  PartnerApprovalStatus,
  UserRole,
  UserRow,
} from "@/types/database";

/**
 * Signed local development session helper.
 * Uses Web Crypto API so it works identically in Edge Middleware and Node Route Handlers.
 *
 * Strictly disabled when NODE_ENV === "production" OR NEXT_PUBLIC_DEV_AUTH_BYPASS !== "true".
 */
export const DEV_SESSION_COOKIE = "fd_dev_session";
export const DEV_TOKEN_PREFIX = "fd_dev_";
const DEV_SESSION_TTL_SECONDS = 60 * 60 * 24; // 24 hours

export const DEV_SEED_MERCHANTS: ReadonlyArray<Omit<UserRow, "created_at">> = [
  {
    id: "44444444-4444-4444-8444-444444444444",
    phone: "+919000000004",
    email: null,
    full_name: "Sri Lakshmi Kitchen Owner",
    role: "merchant",
    is_active: true,
    phone_verified: true,
    phone_verified_at: null,
    driver_status: "NOT_APPLIED",
    driver_rejection_reason: null,
    merchant_status: "APPROVED",
    merchant_rejection_reason: null,
    admin_role: null,
  },
  {
    id: "55555555-5555-4555-8555-555555555555",
    phone: "+919000000005",
    email: null,
    full_name: "Godavari Mess Owner",
    role: "merchant",
    is_active: true,
    phone_verified: true,
    phone_verified_at: null,
    driver_status: "NOT_APPLIED",
    driver_rejection_reason: null,
    merchant_status: "APPROVED",
    merchant_rejection_reason: null,
    admin_role: null,
  },
  {
    id: "66666666-6666-4666-8666-666666666666",
    phone: "+919000000006",
    email: null,
    full_name: "Spice Biryani Owner",
    role: "merchant",
    is_active: true,
    phone_verified: true,
    phone_verified_at: null,
    driver_status: "NOT_APPLIED",
    driver_rejection_reason: null,
    merchant_status: "APPROVED",
    merchant_rejection_reason: null,
    admin_role: null,
  },
];

export const DEV_SEED_USERS: Record<UserRole, Omit<UserRow, "created_at">> = {
  admin: {
    id: "11111111-1111-4111-8111-111111111111",
    phone: "+919000000001",
    email: "2200032124cseh@gmail.com",
    full_name: "Food Direct Admin",
    role: "admin",
    is_active: true,
    phone_verified: true,
    phone_verified_at: null,
    driver_status: "NOT_APPLIED",
    driver_rejection_reason: null,
    merchant_status: "NOT_APPLIED",
    merchant_rejection_reason: null,
    admin_role: "SUPER_ADMIN",
  },
  customer: {
    id: "22222222-2222-4222-8222-222222222222",
    phone: "+919000000002",
    email: null,
    full_name: "Pilot Customer",
    role: "customer",
    is_active: true,
    phone_verified: true,
    phone_verified_at: null,
    driver_status: "NOT_APPLIED",
    driver_rejection_reason: null,
    merchant_status: "NOT_APPLIED",
    merchant_rejection_reason: null,
    admin_role: null,
  },
  driver: {
    id: "33333333-3333-4333-8333-333333333333",
    phone: "+919000000003",
    email: null,
    full_name: "Pilot Rider",
    role: "driver",
    is_active: true,
    phone_verified: true,
    phone_verified_at: null,
    driver_status: "APPROVED",
    driver_rejection_reason: null,
    merchant_status: "NOT_APPLIED",
    merchant_rejection_reason: null,
    admin_role: null,
  },
  merchant: {
    id: "44444444-4444-4444-8444-444444444444",
    phone: "+919000000004",
    email: null,
    full_name: "Pilot Kitchen Owner",
    role: "merchant",
    is_active: true,
    phone_verified: true,
    phone_verified_at: null,
    driver_status: "NOT_APPLIED",
    driver_rejection_reason: null,
    merchant_status: "APPROVED",
    merchant_rejection_reason: null,
    admin_role: null,
  },
};

export interface DevSessionPayload {
  sub: string;
  phone: string;
  email?: string | null;
  full_name: string | null;
  role: UserRole;
  is_active: boolean;
  phone_verified?: boolean;
  driver_status?: PartnerApprovalStatus;
  driver_rejection_reason?: string | null;
  merchant_status?: PartnerApprovalStatus;
  merchant_rejection_reason?: string | null;
  admin_role?: AdminRole | null;
  exp: number;
}

export function isDevAuthBypassAllowed(): boolean {
  return (
    process.env.NODE_ENV !== "production" &&
    process.env.NEXT_PUBLIC_DEV_AUTH_BYPASS === "true"
  );
}

function getDevSecret(): string {
  return (
    process.env.DEV_AUTH_SECRET ||
    process.env.QR_HMAC_SECRET ||
    "food-direct-local-dev-only-secret"
  );
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(input: string): Uint8Array | null {
  try {
    const padded = input
      .replace(/-/g, "+")
      .replace(/_/g, "/")
      .padEnd(Math.ceil(input.length / 4) * 4, "=");
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function importHmacKey(): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(getDevSecret()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
}

async function hmacSha256Bytes(message: string): Promise<Uint8Array> {
  const key = await importHmacKey();
  const encoder = new TextEncoder();
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return new Uint8Array(signature);
}

export async function signDevSessionToken(user: {
  id: string;
  phone: string;
  email?: string | null;
  full_name: string | null;
  role: UserRole;
  is_active: boolean;
  phone_verified?: boolean;
  driver_status?: PartnerApprovalStatus;
  driver_rejection_reason?: string | null;
  merchant_status?: PartnerApprovalStatus;
  merchant_rejection_reason?: string | null;
  admin_role?: AdminRole | null;
}): Promise<string> {
  if (!isDevAuthBypassAllowed()) {
    throw new Error("Dev auth bypass is disabled in this environment.");
  }

  const payload: DevSessionPayload = {
    sub: user.id,
    phone: user.phone,
    email: user.email ?? null,
    full_name: user.full_name,
    role: user.role,
    is_active: user.is_active,
    phone_verified: user.phone_verified ?? true,
    driver_status: user.driver_status ?? "NOT_APPLIED",
    driver_rejection_reason: user.driver_rejection_reason ?? null,
    merchant_status: user.merchant_status ?? "NOT_APPLIED",
    merchant_rejection_reason: user.merchant_rejection_reason ?? null,
    admin_role:
      user.admin_role !== undefined
        ? user.admin_role
        : user.role === "admin"
          ? "ADMIN"
          : null,
    exp: Math.floor(Date.now() / 1000) + DEV_SESSION_TTL_SECONDS,
  };

  const encoder = new TextEncoder();
  const encodedPayload = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const signature = await hmacSha256Bytes(encodedPayload);
  return `${DEV_TOKEN_PREFIX}${encodedPayload}.${bytesToBase64Url(signature)}`;
}

export async function verifyDevSessionToken(
  token: string
): Promise<DevSessionPayload | null> {
  if (!isDevAuthBypassAllowed() || !token.startsWith(DEV_TOKEN_PREFIX)) {
    return null;
  }

  const raw = token.slice(DEV_TOKEN_PREFIX.length);
  const parts = raw.split(".");
  if (parts.length !== 2) {
    return null;
  }

  const [encodedPayload, encodedSig] = parts;
  if (!encodedPayload || !encodedSig) {
    return null;
  }

  const providedSig = base64UrlToBytes(encodedSig);
  if (!providedSig) {
    return null;
  }

  const expectedSig = await hmacSha256Bytes(encodedPayload);
  if (!constantTimeEqual(providedSig, expectedSig)) {
    return null;
  }

  const payloadBytes = base64UrlToBytes(encodedPayload);
  if (!payloadBytes) {
    return null;
  }

  try {
    const decoder = new TextDecoder();
    const parsed = JSON.parse(decoder.decode(payloadBytes)) as Partial<DevSessionPayload>;

    if (
      typeof parsed.sub !== "string" ||
      typeof parsed.phone !== "string" ||
      typeof parsed.is_active !== "boolean" ||
      typeof parsed.exp !== "number" ||
      !["customer", "driver", "merchant", "admin"].includes(String(parsed.role))
    ) {
      return null;
    }

    if (parsed.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }

    const validStatuses = new Set([
      "NOT_APPLIED",
      "PENDING",
      "APPROVED",
      "REJECTED",
      "SUSPENDED",
    ]);
    const validAdminRoles = new Set(["ADMIN", "SUPER_ADMIN"]);

    return {
      sub: parsed.sub,
      phone: parsed.phone,
      email: typeof parsed.email === "string" ? parsed.email : null,
      full_name: typeof parsed.full_name === "string" ? parsed.full_name : null,
      role: parsed.role as UserRole,
      is_active: parsed.is_active,
      phone_verified:
        typeof parsed.phone_verified === "boolean"
          ? parsed.phone_verified
          : true,
      driver_status: validStatuses.has(String(parsed.driver_status))
        ? (parsed.driver_status as PartnerApprovalStatus)
        : "NOT_APPLIED",
      driver_rejection_reason:
        typeof parsed.driver_rejection_reason === "string"
          ? parsed.driver_rejection_reason
          : null,
      merchant_status: validStatuses.has(String(parsed.merchant_status))
        ? (parsed.merchant_status as PartnerApprovalStatus)
        : "NOT_APPLIED",
      merchant_rejection_reason:
        typeof parsed.merchant_rejection_reason === "string"
          ? parsed.merchant_rejection_reason
          : null,
      admin_role: validAdminRoles.has(String(parsed.admin_role))
        ? (parsed.admin_role as AdminRole)
        : parsed.admin_role === null
          ? null
          : parsed.role === "admin"
            ? "ADMIN"
            : null,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}
