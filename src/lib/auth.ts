import "server-only";

import { NextResponse } from "next/server";
import {
  DEV_SESSION_COOKIE,
  DEV_TOKEN_PREFIX,
  isDevAuthBypassAllowed,
  verifyDevSessionToken,
} from "@/lib/dev-session";
import {
  buildPhoneLookupCandidates,
  normalizeCanonicalPhone,
} from "@/lib/phone";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient as createServerSupabaseClient } from "@/lib/supabase/server";
import type { UserRole, UserRow, WalletSummary } from "@/types/database";

export interface AuthenticatedUser {
  id: string;
  phone: string;
  full_name: string | null;
  role: UserRole;
  is_active: boolean;
  phone_verified: boolean;
  phone_verified_at: string | null;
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
    phone_verified?: boolean;
    phone_verified_at?: string | null;
  },
  source: "supabase" | "dev"
): AuthenticatedUser {
  return {
    id: row.id,
    phone: row.phone,
    full_name: row.full_name,
    role: row.role,
    is_active: row.is_active,
    phone_verified: Boolean(row.phone_verified ?? false),
    phone_verified_at: row.phone_verified_at ?? null,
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
  phone_verified?: boolean;
  phone_verified_at?: string | null;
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
 * Supabase Phone OTP user. Matches by phone candidates FIRST (with/without `+91`
 * or `91`) so seeded admin/merchant/driver accounts resolve to their canonical
 * role and ownership records regardless of Supabase Auth's generated UUID.
 */
export async function ensureSupabaseUserProfile(authUser: {
  id: string;
  phone?: string;
  email?: string;
  full_name?: string | null;
}): Promise<AuthenticatedUser | null> {
  const admin = createAdminClient();
  let profile: ProfileRow | null = null;

  // 1. Prefer matching by normalized phone candidates (fixes `+91...` vs `91...`)
  if (authUser.phone?.trim()) {
    const candidates = buildPhoneLookupCandidates(authUser.phone);
    if (candidates.length > 0) {
      const { data: phoneMatches, error: phoneError } = await admin
        .from("users")
        .select(
          "id, phone, full_name, role, is_active, phone_verified, phone_verified_at"
        )
        .in("phone", candidates);

      if (phoneError) {
        throw new Error(`Failed to lookup user profile by phone: ${phoneError.message}`);
      }

      profile = pickAuthoritativeProfile((phoneMatches ?? []) as ProfileRow[]);
    }
  }

  // 2. Fallback to exact Auth UUID match
  if (!profile) {
    const { data: existing, error: selectError } = await admin
      .from("users")
      .select(
        "id, phone, full_name, role, is_active, phone_verified, phone_verified_at"
      )
      .eq("id", authUser.id)
      .maybeSingle();

    if (selectError) {
      throw new Error(`Failed to fetch user profile: ${selectError.message}`);
    }

    profile = (existing as ProfileRow | null) ?? null;
  }

  // 3. Provision brand-new Phone OTP or Google OAuth user as default `customer`
  if (!profile) {
    const hasRealPhone = Boolean(authUser.phone?.trim());
    const canonicalPhone = hasRealPhone
      ? normalizeCanonicalPhone(authUser.phone!)
      : authUser.email?.trim() || `supabase:${authUser.id}`;
    const nowIso = new Date().toISOString();

    const { data: inserted, error: insertError } = await admin
      .from("users")
      .upsert(
        {
          id: authUser.id,
          phone: canonicalPhone,
          full_name: authUser.full_name?.trim() || null,
          role: "customer",
          is_active: true,
          phone_verified: hasRealPhone,
          phone_verified_at: hasRealPhone ? nowIso : null,
        },
        { onConflict: "id" }
      )
      .select(
        "id, phone, full_name, role, is_active, phone_verified, phone_verified_at"
      )
      .single();

    if (insertError) {
      throw new Error(`Failed to provision user profile: ${insertError.message}`);
    }

    profile = inserted as ProfileRow;
  }

  // Ensure wallet_accounts row exists (safe idempotent upsert) only for active users
  if (profile.is_active) {
    await admin
      .from("wallet_accounts")
      .upsert({ user_id: profile.id }, { onConflict: "user_id", ignoreDuplicates: true });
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
  await admin
    .from("wallet_accounts")
    .upsert({ user_id: userId }, { onConflict: "user_id", ignoreDuplicates: true });

  const { data, error } = await admin
    .from("wallet_accounts")
    .select("cached_balance_paise, held_balance_paise")
    .eq("user_id", userId)
    .maybeSingle();

  if (error || !data) {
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
              .select(
                "id, phone, full_name, role, is_active, phone_verified, phone_verified_at"
              )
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

        return assertActiveUser({
          id: payload.sub,
          phone: payload.phone,
          full_name: payload.full_name,
          role: payload.role,
          is_active: payload.is_active,
          phone_verified: payload.phone_verified ?? true,
          phone_verified_at: null,
          source: "dev",
        });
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

  if (!allowedRoles.includes(user.role)) {
    throw new AuthError(
      403,
      "FORBIDDEN",
      "You do not have permission to access this resource."
    );
  }

  return user;
}

export function authErrorResponse(error: unknown): NextResponse {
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
