import { createServerClient, type CookieOptions } from "@supabase/ssr";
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

const NO_STORE_CACHE_CONTROL = "no-store, no-cache, must-revalidate, private";

interface MiddlewareProfile {
  phone?: string;
  role: UserRole;
  is_active: boolean;
  admin_role?: AdminRole | null;
}

interface SyncedCookie {
  name: string;
  value: string;
  options?: CookieOptions;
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

function resolveSafeNextPath(raw: string | null | undefined): string {
  if (!raw) return "/app";
  let candidate = raw;
  try {
    candidate = decodeURIComponent(raw);
  } catch {
    candidate = raw;
  }
  const trimmed = candidate.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed === "/login" ||
    trimmed.startsWith("/login?") ||
    trimmed.startsWith("/login/") ||
    trimmed === "/auth/callback" ||
    trimmed.startsWith("/auth/callback?")
  ) {
    return "/app";
  }
  return trimmed;
}

function buildRedirectUrl(
  request: NextRequest,
  pathnameAndSearch: string
): URL {
  const fallback = request.nextUrl.clone();
  const hostHeader =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    request.headers.get("host")?.trim();

  if (hostHeader && /^[A-Za-z0-9.:\[\]-]+$/.test(hostHeader)) {
    const proto =
      request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
      fallback.protocol.replace(":", "");
    return new URL(`${proto}://${hostHeader}${pathnameAndSearch}`);
  }

  return new URL(pathnameAndSearch, fallback.origin);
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
    const { name, value, ...options } = cookie;
    target.cookies.set(name, value, options);
  });
  return target;
}

async function lookupAuthoritativeProfile(
  lookupClient: ReturnType<typeof createSupabaseClient> | ReturnType<typeof createServerClient>,
  user: { id: string; phone?: string; email?: string; email_confirmed_at?: string | null; confirmed_at?: string | null; user_metadata?: Record<string, unknown>; app_metadata?: Record<string, unknown>; identities?: Array<{ provider?: string }> }
): Promise<MiddlewareProfile | null> {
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

  if (!authoritative && isSupabaseEmailVerified(user)) {
    const verifiedEmail = normalizeEmail(user.email);
    if (verifiedEmail) {
      const { data: emailProfiles } = await lookupClient
        .from("users")
        .select("phone, role, is_active, admin_role")
        .eq("email", verifiedEmail);

      authoritative = pickBestProfile(
        (emailProfiles ?? []) as MiddlewareProfile[]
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

  return authoritative;
}

export async function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  const isLoginPath = pathname === "/login";
  const requirement = getRouteRequirement(pathname);

  let accountDisabled = false;
  let hasValidDevSession = false;

  // 1. Local dev bypass cookie check (strictly non-production)
  if (isDevAuthBypassAllowed()) {
    const devCookie = request.cookies.get(DEV_SESSION_COOKIE)?.value;
    if (devCookie) {
      const payload = await verifyDevSessionToken(devCookie);
      if (payload) {
        hasValidDevSession = true;
        if (!payload.is_active) {
          accountDisabled = true;
        } else if (isLoginPath) {
          const target = resolveSafeNextPath(
            request.nextUrl.searchParams.get("next")
          );
          const redirectRes = NextResponse.redirect(
            buildRedirectUrl(request, target)
          );
          redirectRes.headers.set("Cache-Control", NO_STORE_CACHE_CONTROL);
          return redirectRes;
        } else if (!requirement) {
          return NextResponse.next({ request });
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
    const syncedCookies = new Map<string, SyncedCookie>();

    const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) => {
            request.cookies.set(name, value);
            syncedCookies.set(name, { name, value, options });
          });
          response = NextResponse.next({ request });
          syncedCookies.forEach(({ name, value, options }) => {
            response.cookies.set(name, value, options);
          });
        },
      },
    });

    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (isLoginPath) {
      if (user) {
        const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
        const lookupClient = serviceRoleKey
          ? createSupabaseClient(supabaseUrl, serviceRoleKey, {
              auth: { autoRefreshToken: false, persistSession: false },
            })
          : supabase;

        const authoritative = await lookupAuthoritativeProfile(
          lookupClient,
          user
        );

        if (authoritative && !authoritative.is_active) {
          accountDisabled = true;
          response.headers.set("Cache-Control", NO_STORE_CACHE_CONTROL);
          return response;
        }

        const target = resolveSafeNextPath(
          request.nextUrl.searchParams.get("next")
        );
        const redirectRes = copyCookies(
          response,
          NextResponse.redirect(buildRedirectUrl(request, target))
        );
        redirectRes.headers.set("Cache-Control", NO_STORE_CACHE_CONTROL);
        return redirectRes;
      }

      response.headers.set("Cache-Control", NO_STORE_CACHE_CONTROL);
      return response;
    }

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

      const authoritative = await lookupAuthoritativeProfile(
        lookupClient,
        user
      );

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

  if (isLoginPath) {
    response.headers.set("Cache-Control", NO_STORE_CACHE_CONTROL);
    return response;
  }

  if (!requirement) {
    return response;
  }

  const loginUrl = request.nextUrl.clone();
  loginUrl.pathname = "/login";
  loginUrl.searchParams.set("next", pathname);
  if (accountDisabled) {
    loginUrl.searchParams.set("error", "account_disabled");
  }

  const redirectRes = copyCookies(
    response,
    NextResponse.redirect(
      buildRedirectUrl(request, `${loginUrl.pathname}${loginUrl.search}`)
    )
  );
  redirectRes.headers.set("Cache-Control", NO_STORE_CACHE_CONTROL);
  return redirectRes;
}

export const config = {
  matcher: [
    "/((?!api|download|_next/static|_next/image|favicon\\.ico|manifest\\.json|icons/|images/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|map)$).*)",
  ],
};
