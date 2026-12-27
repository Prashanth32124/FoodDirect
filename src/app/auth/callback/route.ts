import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import {
  ensureSupabaseUserProfile,
  isSupabaseAdminConfigured,
} from "@/lib/auth";
import { DEV_SESSION_COOKIE } from "@/lib/dev-session";
import { getPortalPathForRole } from "@/lib/phone";

interface PendingCookie {
  name: string;
  value: string;
  options?: CookieOptions;
}

function buildOriginRedirectUrl(
  request: NextRequest,
  pathnameAndSearch: string
): URL {
  const hostHeader =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    request.headers.get("host")?.trim();
  const fallback = request.nextUrl.clone();

  if (hostHeader && /^[A-Za-z0-9.:\[\]-]+$/.test(hostHeader)) {
    const proto =
      request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
      fallback.protocol.replace(":", "");
    return new URL(`${proto}://${hostHeader}${pathnameAndSearch}`);
  }

  return new URL(pathnameAndSearch, fallback.origin);
}

function redirectWithCookies(
  request: NextRequest,
  pathnameAndSearch: string,
  pendingCookies: PendingCookie[],
  clearDevCookie = true
): NextResponse {
  const res = NextResponse.redirect(
    buildOriginRedirectUrl(request, pathnameAndSearch)
  );
  for (const cookie of pendingCookies) {
    res.cookies.set(cookie.name, cookie.value, cookie.options);
  }
  if (clearDevCookie) {
    res.cookies.delete(DEV_SESSION_COOKIE);
  }
  return res;
}

function redirectOAuthFailure(
  request: NextRequest,
  reason: string,
  pendingCookies: PendingCookie[] = []
): NextResponse {
  return redirectWithCookies(
    request,
    `/login?error=oauth_failed&reason=${encodeURIComponent(reason)}`,
    pendingCookies,
    false
  );
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get("code");
  const oauthError = searchParams.get("error");
  const oauthErrorCode = searchParams.get("error_code");
  const oauthErrorDescription = searchParams.get("error_description");
  const rawNext = searchParams.get("next");
  const nextPath =
    rawNext && rawNext.startsWith("/") && !rawNext.startsWith("//")
      ? rawNext
      : "/app";

  if (oauthError) {
    console.error("[auth/callback] oauth_provider_error", {
      error: oauthError,
      error_code: oauthErrorCode,
      error_description: oauthErrorDescription,
    });
    return redirectOAuthFailure(request, "oauth_provider_error");
  }

  if (!code) {
    console.error("[auth/callback] missing_code", {
      has_next: Boolean(rawNext),
    });
    return redirectOAuthFailure(request, "missing_code");
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) {
    console.error("[auth/callback] supabase_not_configured");
    return redirectOAuthFailure(request, "supabase_not_configured");
  }

  const pendingCookies: PendingCookie[] = [];

  try {
    const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          for (const cookie of cookiesToSet) {
            pendingCookies.push(cookie);
          }
        },
      },
    });

    const { error: exchangeError } =
      await supabase.auth.exchangeCodeForSession(code);

    if (exchangeError) {
      console.error("[auth/callback] exchange_failed", {
        message: exchangeError.message,
        code: (exchangeError as { code?: string }).code ?? null,
        status: (exchangeError as { status?: number }).status ?? null,
      });
      return redirectOAuthFailure(request, "exchange_failed", pendingCookies);
    }

    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user) {
      console.error("[auth/callback] user_fetch_failed", {
        message: userError?.message ?? "No user returned after exchange",
      });
      return redirectOAuthFailure(request, "user_fetch_failed", pendingCookies);
    }

    let destination = nextPath;

    if (isSupabaseAdminConfigured()) {
      const metadata = user.user_metadata as
        | Record<string, unknown>
        | undefined;
      const metaFullName =
        typeof metadata?.full_name === "string" && metadata.full_name.trim()
          ? metadata.full_name.trim()
          : typeof metadata?.name === "string" && metadata.name.trim()
            ? metadata.name.trim()
            : null;

      let profile;
      try {
        profile = await ensureSupabaseUserProfile({
          id: user.id,
          phone: user.phone,
          email: user.email,
          full_name: metaFullName,
        });
      } catch (profileErr) {
        console.error("[auth/callback] profile_sync_failed", {
          user_id: user.id,
          message:
            profileErr instanceof Error ? profileErr.message : String(profileErr),
        });
        return redirectOAuthFailure(
          request,
          "profile_sync_failed",
          pendingCookies
        );
      }

      if (profile && !profile.is_active) {
        await supabase.auth.signOut().catch(() => undefined);
        return redirectWithCookies(
          request,
          "/login?error=account_disabled",
          pendingCookies,
          true
        );
      }

      if (
        profile &&
        (profile.role === "admin" ||
          profile.role === "merchant" ||
          profile.role === "driver")
      ) {
        destination = getPortalPathForRole(profile.role);
      } else if (
        profile &&
        profile.role === "customer" &&
        !profile.phone_verified &&
        destination.startsWith("/app") &&
        !destination.includes("verify_phone=")
      ) {
        destination = destination.includes("?")
          ? `${destination}&verify_phone=1`
          : `${destination}?verify_phone=1`;
      }
    }

    return redirectWithCookies(request, destination, pendingCookies, true);
  } catch (err) {
    console.error("[auth/callback] unexpected_error", {
      message: err instanceof Error ? err.message : String(err),
    });
    return redirectOAuthFailure(request, "unexpected_error", pendingCookies);
  }
}
