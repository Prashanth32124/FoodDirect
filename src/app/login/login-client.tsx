"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Loader2, MessageCircle, ShieldCheck } from "lucide-react";
import {
  resolveAuthenticatedRedirect,
  resolveSafeNextPath,
  type RedirectUserContext,
} from "@/lib/auth-redirect";
import { getPortalPathForRole } from "@/lib/phone";
import { createClient } from "@/lib/supabase/client";

const OAUTH_NEXT_COOKIE = "fd_oauth_next";

interface LoginClientProps {
  devBypassEnabled: boolean;
  nextPath: string;
  hasExplicitNext?: boolean;
  errorCode?: string | null;
  initialError?: string | null;
}

function GoogleLogoIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="shrink-0"
    >
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      />
    </svg>
  );
}

function getNextDestinationLabel(nextPath: string): string | null {
  if (nextPath === "/driver" || nextPath.startsWith("/driver/")) {
    return "Driver Partner";
  }
  if (nextPath === "/merchant" || nextPath.startsWith("/merchant/")) {
    return "Restaurant Partner";
  }
  if (nextPath === "/admin" || nextPath.startsWith("/admin/")) {
    return "Admin Console";
  }
  return null;
}

export function LoginClient({
  devBypassEnabled,
  nextPath,
  hasExplicitNext = false,
  errorCode = null,
  initialError = null,
}: LoginClientProps) {
  const [loadingAction, setLoadingAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(initialError);

  const safeNextPath = resolveSafeNextPath(nextPath) ?? "/app";
  const destinationLabel = getNextDestinationLabel(safeNextPath);

  // Re-check auth on mount and on bfcache restore (`pageshow`) so signed-in
  // users pressing Back never get stuck viewing a cached /login snapshot.
  useEffect(() => {
    let active = true;

    const redirectIfAuthenticated = async () => {
      try {
        const res = await fetch("/api/me", {
          cache: "no-store",
          credentials: "same-origin",
        });
        if (!active || !res.ok) return;
        const data = (await res.json().catch(() => null)) as {
          user?: RedirectUserContext & { is_active?: boolean };
        } | null;
        if (data?.user && data.user.is_active !== false) {
          window.location.replace(
            resolveAuthenticatedRedirect(
              data.user,
              hasExplicitNext ? safeNextPath : null
            )
          );
        }
      } catch {
        // Stay on /login if network check fails
      }
    };

    void redirectIfAuthenticated();

    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        void redirectIfAuthenticated();
      }
    };
    window.addEventListener("pageshow", handlePageShow);

    return () => {
      active = false;
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, [hasExplicitNext, safeNextPath]);

  async function handleGoogleSignIn() {
    setError(null);
    setLoadingAction("google");

    try {
      if (devBypassEnabled) {
        await fetch("/api/auth/logout", {
          method: "POST",
          credentials: "same-origin",
        }).catch(() => undefined);
      }

      // Preserve ?next= in a short-lived cookie so Supabase's exact
      // /auth/callback redirect URL allowlist never fails.
      if (safeNextPath.startsWith("/") && !safeNextPath.startsWith("//")) {
        document.cookie = `${OAUTH_NEXT_COOKIE}=${encodeURIComponent(safeNextPath)}; path=/; max-age=600; samesite=lax`;
      }

      const supabase = createClient();
      const { data, error: oauthError } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/auth/callback`,
          skipBrowserRedirect: true,
        },
      });

      if (oauthError) {
        setError(oauthError.message);
        setLoadingAction(null);
        return;
      }

      if (data?.url) {
        window.location.replace(data.url);
      } else {
        setError("Google sign-in URL could not be generated. Please try again.");
        setLoadingAction(null);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Google sign-in is not available right now."
      );
      setLoadingAction(null);
    }
  }

  async function handleDevLogin(
    role: "admin" | "customer" | "merchant" | "driver"
  ) {
    setError(null);
    setLoadingAction(`dev-${role}`);

    try {
      try {
        await createClient().auth.signOut();
      } catch {
        // Ignore if public Supabase env is absent
      }

      const response = await fetch("/api/auth/dev-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ role }),
      });

      const payload = (await response.json()) as { error?: string };
      if (!response.ok) {
        setError(payload.error ?? `Dev ${role} login failed.`);
        return;
      }

      const roleHome = getPortalPathForRole(role);
      const isPartnerNext =
        safeNextPath === "/driver" ||
        safeNextPath.startsWith("/driver/") ||
        safeNextPath === "/merchant" ||
        safeNextPath.startsWith("/merchant/");
      const target =
        role === "admin" && safeNextPath.startsWith("/admin")
          ? safeNextPath
          : isPartnerNext
            ? safeNextPath
            : safeNextPath.startsWith(roleHome)
              ? safeNextPath
              : roleHome;
      window.location.replace(target);
    } catch {
      setError("Network error while calling /api/auth/dev-login.");
    } finally {
      setLoadingAction(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="space-y-2">
        <h2 className="text-[26px] font-extrabold tracking-tight text-[#111827]">
          Log in or sign up
        </h2>
        <p className="text-[14px] leading-relaxed text-[#686B78]">
          Customers, Drivers, and Restaurant Partners all sign in here with
          Google. Partners can apply &amp; submit documents after signing in.
        </p>
        {destinationLabel && (
          <p className="inline-flex rounded-full bg-[#00A859]/10 px-3 py-1 text-[11px] font-bold text-[#008F4C]">
            Continuing to {destinationLabel} after sign-in
          </p>
        )}
      </div>

      {/* Error Banner */}
      {error && (
        <div
          role="alert"
          className="rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/8 px-3.5 py-2.5 text-[13px] font-semibold text-[#D32F2F]"
        >
          <p>{error}</p>
          {errorCode === "account_disabled" && (
            <Link
              href="/contact"
              className="mt-1.5 inline-block text-[12px] font-bold text-[#111827] underline"
            >
              Contact Support
            </Link>
          )}
        </div>
      )}

      {/* Unified Google Sign-In */}
      <div className="space-y-4">
        <button
          type="button"
          disabled={loadingAction !== null}
          onClick={() => void handleGoogleSignIn()}
          className="inline-flex h-12 w-full items-center justify-center gap-3 rounded-xl border border-[#EAECEF] bg-white text-[15px] font-bold text-[#111827] shadow-[0_1px_2px_rgba(17,24,39,0.06)] transition-colors hover:bg-[#F4F5F7] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {loadingAction === "google" ? (
            <>
              <Loader2 className="size-4 animate-spin text-[#00A859]" />
              <span>Connecting to Google...</span>
            </>
          ) : (
            <>
              <GoogleLogoIcon />
              <span>Continue with Google</span>
            </>
          )}
        </button>

        <div className="flex items-start gap-2.5 rounded-xl border border-[#00A859]/20 bg-[#00A859]/6 px-3.5 py-3 text-[12px] font-medium text-[#111827]">
          <MessageCircle className="mt-0.5 size-4 shrink-0 text-[#00A859]" />
          <span>
            <strong className="font-bold">Zero SMS wait:</strong> verify your
            phone number in 1 tap on WhatsApp after signing in (₹0 free).
          </span>
        </div>

        <p className="text-center text-[11px] leading-relaxed text-[#686B78]">
          By continuing, you agree to our{" "}
          <Link href="/terms" className="font-semibold text-[#111827] underline">
            Terms
          </Link>{" "}
          and{" "}
          <Link
            href="/privacy"
            className="font-semibold text-[#111827] underline"
          >
            Privacy Policy
          </Link>
          .
        </p>

        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-t border-[#EAECEF] pt-3 text-[11px] font-semibold text-[#686B78]">
          <Link
            href="/login?next=/merchant"
            className="hover:text-[#008F4C] hover:underline"
          >
            Partner Kitchen
          </Link>
          <span>•</span>
          <Link
            href="/login?next=/driver"
            className="hover:text-[#008F4C] hover:underline"
          >
            Delivery Partner
          </Link>
          <span>•</span>
          <Link
            href="/delete-account"
            className="hover:text-[#111827] hover:underline"
          >
            Delete Account
          </Link>
        </div>
      </div>

      {/* Strictly Non-Production Dev Bypass Panel */}
      {devBypassEnabled && (
        <div className="space-y-2.5 rounded-2xl border border-[#EAECEF] bg-[#F4F5F7] p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-bold tracking-wide text-[#111827] uppercase">
            <ShieldCheck className="size-3.5 text-[#00A859]" />
            <span>Local Dev Auth Bypass</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={loadingAction !== null}
              onClick={() => void handleDevLogin("customer")}
              className="h-9 rounded-lg border border-[#EAECEF] bg-white text-[12px] font-bold text-[#111827] hover:bg-[#EAECEF]/50 disabled:opacity-50"
            >
              {loadingAction === "dev-customer" ? "Signing in..." : "Dev Customer"}
            </button>
            <button
              type="button"
              disabled={loadingAction !== null}
              onClick={() => void handleDevLogin("admin")}
              className="h-9 rounded-lg bg-[#111827] text-[12px] font-bold text-white hover:bg-[#111827]/90 disabled:opacity-50"
            >
              {loadingAction === "dev-admin" ? "Signing in..." : "Dev Admin"}
            </button>
            <button
              type="button"
              disabled={loadingAction !== null}
              onClick={() => void handleDevLogin("merchant")}
              className="h-9 rounded-lg border border-[#EAECEF] bg-white text-[12px] font-bold text-[#111827] hover:bg-[#EAECEF]/50 disabled:opacity-50"
            >
              {loadingAction === "dev-merchant" ? "Signing in..." : "Dev Merchant"}
            </button>
            <button
              type="button"
              disabled={loadingAction !== null}
              onClick={() => void handleDevLogin("driver")}
              className="h-9 rounded-lg border border-[#EAECEF] bg-white text-[12px] font-bold text-[#111827] hover:bg-[#EAECEF]/50 disabled:opacity-50"
            >
              {loadingAction === "dev-driver" ? "Signing in..." : "Dev Driver"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
