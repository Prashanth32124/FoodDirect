import { NextResponse, type NextRequest } from "next/server";
import {
  ensureSupabaseUserProfile,
  isSupabaseAdminConfigured,
} from "@/lib/auth";
import { DEV_SESSION_COOKIE } from "@/lib/dev-session";
import { getPortalPathForRole } from "@/lib/phone";
import { createClient as createServerSupabaseClient } from "@/lib/supabase/server";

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

function redirectWithClearedDevCookie(
  request: NextRequest,
  pathnameAndSearch: string
): NextResponse {
  const res = NextResponse.redirect(
    buildOriginRedirectUrl(request, pathnameAndSearch)
  );
  res.cookies.delete(DEV_SESSION_COOKIE);
  return res;
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get("code");
  const oauthError = searchParams.get("error");
  const rawNext = searchParams.get("next");
  const nextPath =
    rawNext && rawNext.startsWith("/") && !rawNext.startsWith("//")
      ? rawNext
      : "/app";

  if (oauthError || !code) {
    return NextResponse.redirect(
      buildOriginRedirectUrl(request, "/login?error=oauth_failed")
    );
  }

  try {
    const supabase = await createServerSupabaseClient();
    const { error: exchangeError } =
      await supabase.auth.exchangeCodeForSession(code);

    if (exchangeError) {
      return NextResponse.redirect(
        buildOriginRedirectUrl(request, "/login?error=oauth_failed")
      );
    }

    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user) {
      return NextResponse.redirect(
        buildOriginRedirectUrl(request, "/login?error=oauth_failed")
      );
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

      const profile = await ensureSupabaseUserProfile({
        id: user.id,
        phone: user.phone,
        email: user.email,
        full_name: metaFullName,
      });

      if (profile && !profile.is_active) {
        await supabase.auth.signOut().catch(() => undefined);
        return redirectWithClearedDevCookie(
          request,
          "/login?error=account_disabled"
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

    return redirectWithClearedDevCookie(request, destination);
  } catch {
    return NextResponse.redirect(
      buildOriginRedirectUrl(request, "/login?error=oauth_failed")
    );
  }
}
