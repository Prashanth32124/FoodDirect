import "server-only";

import { NextResponse } from "next/server";
import {
  DEV_SESSION_COOKIE,
  DEV_TOKEN_PREFIX,
  isDevAuthBypassAllowed,
  verifyDevSessionToken,
} from "@/lib/dev-session";
import {
  getInitialSuperAdminEmail,
  isAdminRole,
  isSuperAdminRole,
  isSupabaseEmailVerified,
  normalizeEmail,
} from "@/lib/partner-access";
import {
  buildPhoneLookupCandidates,
  normalizeCanonicalPhone,
} from "@/lib/phone";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient as createServerSupabaseClient } from "@/lib/supabase/server";
import type {
  AdminRole,
  PartnerApprovalStatus,
  PartnerType,
  UserRole,
  UserRow,
  WalletSummary,
} from "@/types/database";

export const USER_PROFILE_SELECT =
  "id, phone, email, full_name, role, is_active, phone_verified, phone_verified_at, driver_status, driver_rejection_reason, merchant_status, merchant_rejection_reason, admin_role";

const ADMIN_INVITE_MISS_TTL_MS = 60_000;
const ADMIN_INVITE_MISS_MAX_ENTRIES = 500;
const adminInviteMissCache = new Map<string, number>();

export function resetAdminInviteCache(): void {
  adminInviteMissCache.clear();
}

function isCachedAdminInviteMiss(email: string): boolean {
  const expiresAt = adminInviteMissCache.get(email);
  if (expiresAt === undefined) return false;
  if (Date.now() > expiresAt) {
    adminInviteMissCache.delete(email);
    return false;
  }
  return true;
}

function recordAdminInviteMiss(email: string): void {
  if (adminInviteMissCache.size >= ADMIN_INVITE_MISS_MAX_ENTRIES) {
    const oldestKey = adminInviteMissCache.keys().next().value;
    if (oldestKey) adminInviteMissCache.delete(oldestKey);
  }
  adminInviteMissCache.set(email, Date.now() + ADMIN_INVITE_MISS_TTL_MS);
}

export interface AuthenticatedUser {
  id: string;
  phone: string;
  email: string | null;
  full_name: string | null;
  role: UserRole;
  is_active: boolean;
  phone_verified: boolean;
  phone_verified_at: string | null;
  can_use_customer: true;
  driver_status: PartnerApprovalStatus;
  driver_rejection_reason: string | null;
  merchant_status: PartnerApprovalStatus;
  merchant_rejection_reason: string | null;
  admin_role: AdminRole | null;
  source: "supabase" | "dev";
}

export class AuthError extends Error {
  readonly status: 401 | 403;
  readonly code: "UNAUTHENTICATED" | "FORBIDDEN" | "ACCOUNT_DISABLED";

  constructor(
    status: 401 | 403,
    code: "UNAUTHENTICATED" | "FORBIDDEN" | "ACCOUNT_DISABLED",
    message: string
  ) {
    super(message);
    this.name = "AuthError";
    this.status = status;
    this.code = code;
  }
}

export class PartnerApprovalError extends Error {
  readonly status = 403 as const;
  readonly code = "PARTNER_APPROVAL_REQUIRED" as const;
  readonly partnerType: PartnerType;
  readonly partnerStatus: PartnerApprovalStatus;

  constructor(partnerType: PartnerType, partnerStatus: PartnerApprovalStatus) {
    super("PARTNER_APPROVAL_REQUIRED");
    this.name = "PartnerApprovalError";
    this.partnerType = partnerType;
    this.partnerStatus = partnerStatus;
  }
}

export function isSupabaseAdminConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
  );
}

function isSupabasePublicConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  );
}

function extractBearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

function extractCookieValue(request: Request, name: string): string | null {
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) {
    return null;
  }

  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const trimmed = pair.trim();
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) {
      continue;
    }
    const key = trimmed.slice(0, eqIdx).trim();
    if (key === name) {
      return decodeURIComponent(trimmed.slice(eqIdx + 1).trim());
    }
  }
  return null;
}

function toAuthenticatedUser(
  row: Pick<UserRow, "id" | "phone" | "full_name" | "role" | "is_active"> & {
    email?: string | null;
    phone_verified?: boolean;
    phone_verified_at?: string | null;
    driver_status?: PartnerApprovalStatus;
    driver_rejection_reason?: string | null;
    merchant_status?: PartnerApprovalStatus;
    merchant_rejection_reason?: string | null;
    admin_role?: AdminRole | null;
  },
  source: "supabase" | "dev"
): AuthenticatedUser {
  const adminRole: AdminRole | null =
    row.admin_role !== undefined
      ? row.admin_role
      : row.role === "admin"
        ? "ADMIN"
        : null;

  return {
    id: row.id,
    phone: row.phone,
    email: row.email ?? null,
    full_name: row.full_name,
    role: row.role,
    is_active: row.is_active,
    phone_verified: Boolean(row.phone_verified ?? false),
    phone_verified_at: row.phone_verified_at ?? null,
    can_use_customer: true,
    driver_status: row.driver_status ?? "NOT_APPLIED",
    driver_rejection_reason: row.driver_rejection_reason ?? null,
    merchant_status: row.merchant_status ?? "NOT_APPLIED",
    merchant_rejection_reason: row.merchant_rejection_reason ?? null,
    admin_role: adminRole,
    source,
  };
}

const ROLE_PRIORITY: Record<UserRole, number> = {
  admin: 4,
  merchant: 3,
  driver: 2,
  customer: 1,
};

export type ProfileRow = Pick<
  UserRow,
  "id" | "phone" | "full_name" | "role" | "is_active"
> & {
  email?: string | null;
  phone_verified?: boolean;
  phone_verified_at?: string | null;
  driver_status?: PartnerApprovalStatus;
  driver_rejection_reason?: string | null;
  merchant_status?: PartnerApprovalStatus;
  merchant_rejection_reason?: string | null;
  admin_role?: AdminRole | null;
};

function extractSupabaseFullName(
  metadata: Record<string, unknown> | undefined
): string | null {
  if (!metadata) return null;
  if (typeof metadata.full_name === "string" && metadata.full_name.trim()) {
    return metadata.full_name.trim();
  }
  if (typeof metadata.name === "string" && metadata.name.trim()) {
    return metadata.name.trim();
  }
  return null;
}

export function pickAuthoritativeProfile(rows: ProfileRow[]): ProfileRow | null {
  if (rows.length === 0) {
    return null;
  }
  const activeRows = rows.filter((row) => row.is_active);
  const pool = activeRows.length > 0 ? activeRows : rows;
  const sorted = [...pool].sort((a, b) => {
    const aSuper = a.admin_role === "SUPER_ADMIN" ? 1 : 0;
    const bSuper = b.admin_role === "SUPER_ADMIN" ? 1 : 0;
    if (bSuper !== aSuper) return bSuper - aSuper;
    const aAdmin = isAdminRole(a.admin_role) ? 1 : 0;
    const bAdmin = isAdminRole(b.admin_role) ? 1 : 0;
    if (bAdmin !== aAdmin) return bAdmin - aAdmin;
    const roleDiff = (ROLE_PRIORITY[b.role] ?? 0) - (ROLE_PRIORITY[a.role] ?? 0);
    if (roleDiff !== 0) {
      return roleDiff;
    }
    const aCanonical = a.phone.startsWith("+") ? 1 : 0;
    const bCanonical = b.phone.startsWith("+") ? 1 : 0;
    return bCanonical - aCanonical;
  });
  return sorted[0];
}

/**
 * Ensures a public.users profile + wallet_accounts row exists for a real
 * Supabase user. Matches by phone candidates FIRST, then verified email, then
 * exact Auth UUID. Promotes ONLY verified Auth emails matching
 * INITIAL_SUPER_ADMIN_EMAIL or a PENDING row in public.admin_invites.
 */
export async function ensureSupabaseUserProfile(authUser: {
  id: string;
  phone?: string;
  email?: string;
  email_verified?: boolean;
  full_name?: string | null;
}): Promise<AuthenticatedUser | null> {
  const admin = createAdminClient();
  const normalizedEmail = normalizeEmail(authUser.email);
  const emailVerified = Boolean(authUser.email_verified && normalizedEmail);
  let profile: ProfileRow | null = null;

  // 1. Prefer matching by normalized phone candidates (fixes `+91...` vs `91...`)
  if (authUser.phone?.trim()) {
    const candidates = buildPhoneLookupCandidates(authUser.phone);
    if (candidates.length > 0) {
      const { data: phoneMatches, error: phoneError } = await admin
        .from("users")
        .select(USER_PROFILE_SELECT)
        .in("phone", candidates);

      if (phoneError) {
        throw new Error(`Failed to lookup user profile by phone: ${phoneError.message}`);
      }

      profile = pickAuthoritativeProfile((phoneMatches ?? []) as ProfileRow[]);
    }
  }

  // 2. Fallback to verified email match (prevents duplicate rows for invited admins / Super Admin)
  if (!profile && emailVerified && normalizedEmail) {
    try {
      const { data: emailMatches } = await admin
        .from("users")
        .select(USER_PROFILE_SELECT)
        .eq("email", normalizedEmail);

      if (Array.isArray(emailMatches) && emailMatches.length > 0) {
        profile = pickAuthoritativeProfile(emailMatches as ProfileRow[]);
      }
    } catch {
      // Fall through if mock DB does not support email query
    }
  }

  // 3. Fallback to exact Auth UUID match
  if (!profile) {
    const { data: existing, error: selectError } = await admin
      .from("users")
      .select(USER_PROFILE_SELECT)
      .eq("id", authUser.id)
      .maybeSingle();

    if (selectError) {
      throw new Error(`Failed to fetch user profile: ${selectError.message}`);
    }

    profile = (existing as ProfileRow | null) ?? null;
  }

  // 4. Provision brand-new user as default `customer` with NOT_APPLIED partner statuses
  let wasProvisioned = false;
  if (!profile) {
    const hasRealPhone = Boolean(authUser.phone?.trim());
    const canonicalPhone = hasRealPhone
      ? normalizeCanonicalPhone(authUser.phone!)
      : normalizedEmail || authUser.email?.trim() || `supabase:${authUser.id}`;
    const nowIso = new Date().toISOString();

    const insertPayload: Record<string, unknown> = {
      id: authUser.id,
      phone: canonicalPhone,
      full_name: authUser.full_name?.trim() || null,
      role: "customer",
      is_active: true,
      phone_verified: hasRealPhone,
      phone_verified_at: hasRealPhone ? nowIso : null,
    };
    if (emailVerified && normalizedEmail) {
      insertPayload.email = normalizedEmail;
    }

    const { data: inserted, error: insertError } = await admin
      .from("users")
      .upsert(insertPayload, { onConflict: "id" })
      .select(USER_PROFILE_SELECT)
      .single();

    if (insertError) {
      throw new Error(`Failed to provision user profile: ${insertError.message}`);
    }

    profile = inserted as ProfileRow;
    wasProvisioned = true;
  }

  // 5. Verified email promotion (Super Admin env + pre-invited pending ADMINs)
  if (profile.is_active && emailVerified && normalizedEmail) {
    const superAdminEmail = getInitialSuperAdminEmail();
    const nowIso = new Date().toISOString();

    if (normalizedEmail === superAdminEmail) {
      if (
        profile.admin_role !== "SUPER_ADMIN" ||
        profile.role !== "admin" ||
        profile.email !== normalizedEmail
      ) {
        try {
          const { data: promoted } = await admin
            .from("users")
            .update({
              email: normalizedEmail,
              role: "admin",
              admin_role: "SUPER_ADMIN",
            })
            .eq("id", profile.id)
            .select(USER_PROFILE_SELECT)
            .single();

          if (promoted) {
            profile = promoted as ProfileRow;
          } else {
            profile = {
              ...profile,
              email: normalizedEmail,
              role: "admin",
              admin_role: "SUPER_ADMIN",
            };
          }
        } catch {
          // Best-effort promotion on DB error
        }
      }
    } else if (!profile.admin_role) {
      if (!isCachedAdminInviteMiss(normalizedEmail)) {
        try {
          const { data: pendingInvite } = await admin
            .from("admin_invites")
            .select("id, email, admin_role, status")
            .eq("email", normalizedEmail)
            .eq("status", "PENDING")
            .maybeSingle();

          if (pendingInvite) {
            adminInviteMissCache.delete(normalizedEmail);
            const { data: promoted } = await admin
              .from("users")
              .update({
                email: normalizedEmail,
                role: "admin",
                admin_role: "ADMIN",
              })
              .eq("id", profile.id)
              .select(USER_PROFILE_SELECT)
              .single();

            await admin
              .from("admin_invites")
              .update({
                status: "ACCEPTED",
                accepted_user_id: profile.id,
                accepted_at: nowIso,
              })
              .eq("id", pendingInvite.id as string);

            if (promoted) {
              profile = promoted as ProfileRow;
            } else {
              profile = {
                ...profile,
                email: normalizedEmail,
                role: "admin",
                admin_role: "ADMIN",
              };
            }
          } else {
            recordAdminInviteMiss(normalizedEmail);
            if (profile.email !== normalizedEmail) {
              await admin
                .from("users")
                .update({ email: normalizedEmail })
                .eq("id", profile.id);
              profile = { ...profile, email: normalizedEmail };
            }
          }
        } catch {
          // Ignore if admin_invites table is absent in legacy mock DBs
        }
      } else if (profile.email !== normalizedEmail) {
        try {
          await admin
            .from("users")
            .update({ email: normalizedEmail })
            .eq("id", profile.id);
          profile = { ...profile, email: normalizedEmail };
        } catch {
          // Best-effort email sync
        }
      }
    } else if (profile.email !== normalizedEmail) {
      try {
        await admin
          .from("users")
          .update({ email: normalizedEmail })
          .eq("id", profile.id);
        profile = { ...profile, email: normalizedEmail };
      } catch {
        // Best-effort email sync
      }
    }
  }

  // Ensure wallet_accounts row exists ONLY when provisioning a brand-new active user
  // (avoids a serial write UPSERT on every authenticated GET request)
  if (wasProvisioned && profile.is_active) {
    await admin
      .from("wallet_accounts")
      .upsert(
        { user_id: profile.id },
        { onConflict: "user_id", ignoreDuplicates: true }
      );
  }

  return toAuthenticatedUser(profile, "supabase");
}

function assertActiveUser(user: AuthenticatedUser): AuthenticatedUser {
  if (!user.is_active) {
    throw new AuthError(
      403,
      "ACCOUNT_DISABLED",
      "Your account has been disabled. Contact Food Direct support."
    );
  }
  return user;
}

export async function getWalletSummaryForUser(userId: string): Promise<WalletSummary> {
  if (!isSupabaseAdminConfigured()) {
    return { cached_balance_paise: 0, held_balance_paise: 0 };
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("wallet_accounts")
    .select("cached_balance_paise, held_balance_paise")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    return { cached_balance_paise: 0, held_balance_paise: 0 };
  }

  if (!data) {
    await admin
      .from("wallet_accounts")
      .upsert({ user_id: userId }, { onConflict: "user_id", ignoreDuplicates: true });
    return { cached_balance_paise: 0, held_balance_paise: 0 };
  }

  return {
    cached_balance_paise: data.cached_balance_paise as number,
    held_balance_paise: data.held_balance_paise as number,
  };
}

export async function getAuthenticatedUser(
  request: Request
): Promise<AuthenticatedUser | null> {
  const bearerToken = extractBearerToken(request);

  // 1. Local dev bypass session (signed token/cookie) — strictly non-production
  if (isDevAuthBypassAllowed()) {
    const candidateDevToken =
      bearerToken && bearerToken.startsWith(DEV_TOKEN_PREFIX)
        ? bearerToken
        : extractCookieValue(request, DEV_SESSION_COOKIE);

    if (candidateDevToken) {
      const payload = await verifyDevSessionToken(candidateDevToken);
      if (payload) {
        if (isSupabaseAdminConfigured()) {
          try {
            const admin = createAdminClient();
            const { data } = await admin
              .from("users")
              .select(USER_PROFILE_SELECT)
              .eq("id", payload.sub)
              .maybeSingle();

            if (data) {
              return assertActiveUser(
                toAuthenticatedUser(data as ProfileRow, "dev")
              );
            }
          } catch (err) {
            if (err instanceof AuthError) {
              throw err;
            }
            // Fall through to signed dev payload if local DB is not yet seeded/reachable
          }
        }

        return assertActiveUser(
          toAuthenticatedUser(
            {
              id: payload.sub,
              phone: payload.phone,
              email: payload.email ?? null,
              full_name: payload.full_name,
              role: payload.role,
              is_active: payload.is_active,
              phone_verified: payload.phone_verified ?? true,
              phone_verified_at: null,
              driver_status: payload.driver_status ?? "NOT_APPLIED",
              driver_rejection_reason: payload.driver_rejection_reason ?? null,
              merchant_status: payload.merchant_status ?? "NOT_APPLIED",
              merchant_rejection_reason: payload.merchant_rejection_reason ?? null,
              admin_role: payload.admin_role,
            },
            "dev"
          )
        );
      }
    }
  }

  // 2. Real Supabase Authorization: Bearer <jwt> (Expo Android mobile app)
  if (bearerToken && !bearerToken.startsWith(DEV_TOKEN_PREFIX)) {
    if (!isSupabaseAdminConfigured()) {
      return null;
    }

    const admin = createAdminClient();
    const {
      data: { user },
      error,
    } = await admin.auth.getUser(bearerToken);

    if (error || !user) {
      return null;
    }

    const resolved = await ensureSupabaseUserProfile({
      id: user.id,
      phone: user.phone,
      email: user.email,
      email_verified: isSupabaseEmailVerified(user),
      full_name: extractSupabaseFullName(
        user.user_metadata as Record<string, unknown> | undefined
      ),
    });
    return resolved ? assertActiveUser(resolved) : null;
  }

  // 3. Real Supabase SSR cookies (Next.js /admin, /driver, /merchant web portals)
  if (isSupabasePublicConfigured() && isSupabaseAdminConfigured()) {
    try {
      const supabase = await createServerSupabaseClient();
      const {
        data: { user },
        error,
      } = await supabase.auth.getUser();

      if (error || !user) {
        return null;
      }

      const resolved = await ensureSupabaseUserProfile({
        id: user.id,
        phone: user.phone,
        email: user.email,
        email_verified: isSupabaseEmailVerified(user),
        full_name: extractSupabaseFullName(
          user.user_metadata as Record<string, unknown> | undefined
        ),
      });
      return resolved ? assertActiveUser(resolved) : null;
    } catch (err) {
      if (err instanceof AuthError) {
        throw err;
      }
      return null;
    }
  }

  return null;
}

export async function requireRole(
  request: Request,
  allowedRoles: readonly UserRole[]
): Promise<AuthenticatedUser> {
  const user = await getAuthenticatedUser(request);

  if (!user) {
    throw new AuthError(401, "UNAUTHENTICATED", "Authentication required.");
  }

  assertActiveUser(user);

  // Rule 1: Customer access stays open immediately for EVERY authenticated user
  if (allowedRoles.includes("customer")) {
    return user;
  }

  // Rule 2: Operational Driver APIs require driver_status === 'APPROVED'
  if (allowedRoles.length === 1 && allowedRoles[0] === "driver") {
    if (user.driver_status !== "APPROVED") {
      throw new PartnerApprovalError("DRIVER", user.driver_status);
    }
    return user;
  }

  // Rule 3: Operational Merchant APIs require merchant_status === 'APPROVED'
  if (allowedRoles.length === 1 && allowedRoles[0] === "merchant") {
    if (user.merchant_status !== "APPROVED") {
      throw new PartnerApprovalError("MERCHANT", user.merchant_status);
    }
    return user;
  }

  // Rule 4: Admin APIs require admin_role in ('ADMIN', 'SUPER_ADMIN')
  if (allowedRoles.includes("admin")) {
    if (!isAdminRole(user.admin_role)) {
      throw new AuthError(
        403,
        "FORBIDDEN",
        "You do not have permission to access this resource."
      );
    }
    return user;
  }

  if (!allowedRoles.includes(user.role)) {
    throw new AuthError(
      403,
      "FORBIDDEN",
      "You do not have permission to access this resource."
    );
  }

  return user;
}

export async function requireApprovedDriver(
  request: Request
): Promise<AuthenticatedUser> {
  return requireRole(request, ["driver"]);
}

export async function requireApprovedMerchant(
  request: Request
): Promise<AuthenticatedUser> {
  return requireRole(request, ["merchant"]);
}

export async function requireAdmin(
  request: Request
): Promise<AuthenticatedUser> {
  const user = await getAuthenticatedUser(request);
  if (!user) {
    throw new AuthError(401, "UNAUTHENTICATED", "Authentication required.");
  }
  assertActiveUser(user);
  if (!isAdminRole(user.admin_role)) {
    throw new AuthError(
      403,
      "FORBIDDEN",
      "Admin privileges are required to access this resource."
    );
  }
  return user;
}

export async function requireSuperAdmin(
  request: Request
): Promise<AuthenticatedUser> {
  const user = await getAuthenticatedUser(request);
  if (!user) {
    throw new AuthError(401, "UNAUTHENTICATED", "Authentication required.");
  }
  assertActiveUser(user);
  if (!isSuperAdminRole(user.admin_role)) {
    throw new AuthError(
      403,
      "FORBIDDEN",
      "Super Admin privileges are required to perform this action."
    );
  }
  return user;
}

export function authErrorResponse(error: unknown): NextResponse {
  if (error instanceof PartnerApprovalError) {
    return NextResponse.json(
      {
        error: "PARTNER_APPROVAL_REQUIRED",
        status: error.partnerStatus,
        partner_type: error.partnerType,
        code: "PARTNER_APPROVAL_REQUIRED",
      },
      { status: 403 }
    );
  }
  if (error instanceof AuthError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.status }
    );
  }
  return NextResponse.json(
    { error: "Internal authentication error", code: "AUTH_INTERNAL_ERROR" },
    { status: 500 }
  );
}
