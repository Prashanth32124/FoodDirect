import { createServerClient } from "@supabase/ssr";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import {
  DEV_SESSION_COOKIE,
  isDevAuthBypassAllowed,
  verifyDevSessionToken,
} from "@/lib/dev-session";
import {
  getInitialSuperAdminEmail,
  isAdminRole,
  isSupabaseEmailVerified,
  normalizeEmail,
} from "@/lib/partner-access";
import { buildPhoneLookupCandidates } from "@/lib/phone";
import type { AdminRole, UserRole } from "@/types/database";

const ROLE_PRIORITY: Record<UserRole, number> = {
  admin: 4,
  merchant: 3,
  driver: 2,
  customer: 1,
};

interface MiddlewareProfile {
  phone?: string;
  role: UserRole;
  is_active: boolean;
  admin_role?: AdminRole | null;
}

function getRouteRequirement(pathname: string): "admin" | "auth" | null {
  if (pathname === "/admin" || pathname.startsWith("/admin/")) return "admin";
  // Driver & Merchant routes stay reachable for any active authenticated user
  // so unapproved partners see the Verification Gate instead of bouncing to /login.
  if (pathname === "/driver" || pathname.startsWith("/driver/")) return "auth";
  if (pathname === "/merchant" || pathname.startsWith("/merchant/")) {
    return "auth";
  }
  return null;
}

function pickBestProfile(rows: MiddlewareProfile[]): MiddlewareProfile | null {
  if (rows.length === 0) return null;
  const activeRows = rows.filter((r) => r.is_active);
  const pool = activeRows.length > 0 ? activeRows : rows;
  const sorted = [...pool].sort((a, b) => {
    const aSuper = a.admin_role === "SUPER_ADMIN" ? 1 : 0;
    const bSuper = b.admin_role === "SUPER_ADMIN" ? 1 : 0;
    if (bSuper !== aSuper) return bSuper - aSuper;
    const aAdmin = isAdminRole(a.admin_role) ? 1 : 0;
    const bAdmin = isAdminRole(b.admin_role) ? 1 : 0;
    if (bAdmin !== aAdmin) return bAdmin - aAdmin;
    const roleDiff = (ROLE_PRIORITY[b.role] ?? 0) - (ROLE_PRIORITY[a.role] ?? 0);
    if (roleDiff !== 0) return roleDiff;
    const aCanonical = a.phone?.startsWith("+") ? 1 : 0;
    const bCanonical = b.phone?.startsWith("+") ? 1 : 0;
    return bCanonical - aCanonical;
  });
  return sorted[0];
}

function copyCookies(source: NextResponse, target: NextResponse): NextResponse {
  source.cookies.getAll().forEach((cookie) => {
    target.cookies.set(cookie);
  });
  return target;
}

export async function middleware(request: NextRequest) {
  const requirement = getRouteRequirement(request.nextUrl.pathname);

  let accountDisabled = false;
  let hasValidDevSession = false;

  // 1. Local dev bypass cookie check (strictly non-production)
  if (isDevAuthBypassAllowed()) {
    const devCookie = request.cookies.get(DEV_SESSION_COOKIE)?.value;
    if (devCookie) {
      const payload = await verifyDevSessionToken(devCookie);
      if (payload) {
        hasValidDevSession = true;
        if (!requirement) {
          return NextResponse.next({ request });
        }
        if (!payload.is_active) {
          accountDisabled = true;
        } else if (
          requirement === "auth" ||
          isAdminRole(payload.admin_role) ||
          payload.role === "admin"
        ) {
          return NextResponse.next({ request });
        }
      }
    }
  }

  // 2. Real Supabase SSR cookie refresh & session check
  let response = NextResponse.next({ request });
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (supabaseUrl && supabaseAnonKey && !hasValidDevSession && !accountDisabled) {
    const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => {
            request.cookies.set(name, value);
          });
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) => {
            response.cookies.set(name, value, options);
          });
        },
      },
    });

    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!requirement) {
      return response;
    }

    if (user) {
      const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
      const lookupClient = serviceRoleKey
        ? createSupabaseClient(supabaseUrl, serviceRoleKey, {
            auth: { autoRefreshToken: false, persistSession: false },
          })
        : supabase;

      let authoritative: MiddlewareProfile | null = null;

      if (user.phone?.trim()) {
        const candidates = buildPhoneLookupCandidates(user.phone);
        if (candidates.length > 0) {
          const { data: phoneProfiles } = await lookupClient
            .from("users")
            .select("phone, role, is_active, admin_role")
            .in("phone", candidates);

          authoritative = pickBestProfile(
            (phoneProfiles ?? []) as MiddlewareProfile[]
          );
        }
      }

      if (!authoritative) {
        const { data: profile } = await lookupClient
          .from("users")
          .select("phone, role, is_active, admin_role")
          .eq("id", user.id)
          .maybeSingle();

        authoritative = (profile as MiddlewareProfile | null) ?? null;
      }

      if (authoritative && !authoritative.is_active) {
        accountDisabled = true;
      } else if (requirement === "auth") {
        // Any active authenticated user may enter /driver or /merchant to see
        // either the Verification Gate or the approved partner workspace.
        return response;
      } else if (
        authoritative &&
        (isAdminRole(authoritative.admin_role) || authoritative.role === "admin")
      ) {
        return response;
      } else if (isSupabaseEmailVerified(user)) {
        const verifiedEmail = normalizeEmail(user.email);
        if (verifiedEmail && verifiedEmail === getInitialSuperAdminEmail()) {
          return response;
        }
        if (verifiedEmail && serviceRoleKey) {
          const { data: pendingInvite } = await lookupClient
            .from("admin_invites")
            .select("id")
            .eq("email", verifiedEmail)
            .eq("status", "PENDING")
            .maybeSingle();
          if (pendingInvite) {
            return response;
          }
        }
      }
    }
  }

  if (!requirement) {
    return response;
  }

  const loginUrl = request.nextUrl.clone();
  loginUrl.pathname = "/login";
  loginUrl.searchParams.set("next", request.nextUrl.pathname);
  if (accountDisabled) {
    loginUrl.searchParams.set("error", "account_disabled");
  }

  const hostHeader =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    request.headers.get("host")?.trim();
  const redirectTarget =
    hostHeader && /^[A-Za-z0-9.:\[\]-]+$/.test(hostHeader)
      ? new URL(
          `${
            request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
            loginUrl.protocol.replace(":", "")
          }://${hostHeader}${loginUrl.pathname}${loginUrl.search}`
        )
      : loginUrl;

  return copyCookies(response, NextResponse.redirect(redirectTarget));
}

export const config = {
  matcher: [
    "/((?!api|_next/static|_next/image|favicon\\.ico|manifest\\.json|icons/|images/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|map)$).*)",
  ],
};
