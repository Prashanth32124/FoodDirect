import "server-only";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  ensureSupabaseUserProfile,
  isSupabaseAdminConfigured,
  pickAuthoritativeProfile,
  type AuthenticatedUser,
  type ProfileRow,
} from "@/lib/auth";
import {
  DEV_SESSION_COOKIE,
  isDevAuthBypassAllowed,
  verifyDevSessionToken,
} from "@/lib/dev-session";
import { buildPhoneLookupCandidates } from "@/lib/phone";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient as createServerSupabaseClient } from "@/lib/supabase/server";
import type { UserRole } from "@/types/database";

export async function getServerSessionUser(): Promise<AuthenticatedUser | null> {
  const cookieStore = await cookies();

  // 1. Local dev bypass cookie (strictly non-production)
  if (isDevAuthBypassAllowed()) {
    const devCookie = cookieStore.get(DEV_SESSION_COOKIE)?.value;
    if (devCookie) {
      const payload = await verifyDevSessionToken(devCookie);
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
              const row = data as ProfileRow;
              return {
                id: row.id,
                phone: row.phone,
                full_name: row.full_name,
                role: row.role,
                is_active: row.is_active,
                phone_verified: Boolean(row.phone_verified ?? false),
                phone_verified_at: row.phone_verified_at ?? null,
                source: "dev",
              };
            }
          } catch {
            // Fall through to signed dev payload if DB unavailable
          }
        }

        return {
          id: payload.sub,
          phone: payload.phone,
          full_name: payload.full_name,
          role: payload.role,
          is_active: payload.is_active,
          phone_verified: payload.phone_verified ?? true,
          phone_verified_at: null,
          source: "dev",
        };
      }
    }
  }

  // 2. Real Supabase SSR cookie session
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) {
    return null;
  }

  try {
    const supabase = await createServerSupabaseClient();
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();

    if (error || !user) {
      return null;
    }

    if (isSupabaseAdminConfigured()) {
      const metadata = user.user_metadata as Record<string, unknown> | undefined;
      const metaFullName =
        typeof metadata?.full_name === "string" && metadata.full_name.trim()
          ? metadata.full_name.trim()
          : typeof metadata?.name === "string" && metadata.name.trim()
            ? metadata.name.trim()
            : null;

      return await ensureSupabaseUserProfile({
        id: user.id,
        phone: user.phone,
        email: user.email,
        full_name: metaFullName,
      });
    }

    let profile: ProfileRow | null = null;

    if (user.phone?.trim()) {
      const candidates = buildPhoneLookupCandidates(user.phone);
      if (candidates.length > 0) {
        const { data: phoneMatches } = await supabase
          .from("users")
          .select(
            "id, phone, full_name, role, is_active, phone_verified, phone_verified_at"
          )
          .in("phone", candidates);

        profile = pickAuthoritativeProfile((phoneMatches ?? []) as ProfileRow[]);
      }
    }

    if (!profile) {
      const { data: exact } = await supabase
        .from("users")
        .select(
          "id, phone, full_name, role, is_active, phone_verified, phone_verified_at"
        )
        .eq("id", user.id)
        .maybeSingle();

      profile = (exact as ProfileRow | null) ?? null;
    }

    if (!profile) {
      return null;
    }

    return {
      id: profile.id,
      phone: profile.phone,
      full_name: profile.full_name,
      role: profile.role,
      is_active: profile.is_active,
      phone_verified: Boolean(profile.phone_verified ?? false),
      phone_verified_at: profile.phone_verified_at ?? null,
      source: "supabase",
    };
  } catch {
    return null;
  }
}

export async function requireServerPageRole(
  allowedRoles: readonly UserRole[],
  currentPath: string
): Promise<AuthenticatedUser> {
  const user = await getServerSessionUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(currentPath)}`);
  }

  if (!user.is_active) {
    redirect(
      `/login?error=account_disabled&next=${encodeURIComponent(currentPath)}`
    );
  }

  if (!allowedRoles.includes(user.role)) {
    redirect(`/login?next=${encodeURIComponent(currentPath)}`);
  }

  return user;
}
