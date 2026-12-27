"use client";

import { useState } from "react";
import Link from "next/link";
import {
  Eye,
  EyeOff,
  Loader2,
  MessageCircle,
  ShieldCheck,
} from "lucide-react";
import { getPortalPathForRole } from "@/lib/phone";
import { createClient } from "@/lib/supabase/client";

interface LoginClientProps {
  devBypassEnabled: boolean;
  nextPath: string;
  initialError?: string | null;
  initialPartnerMode?: boolean;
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

function normalizePhoneForLogin(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) {
    return `+91${digits}`;
  }
  return `+${digits}`;
}

export function LoginClient({
  devBypassEnabled,
  nextPath,
  initialError = null,
  initialPartnerMode = false,
}: LoginClientProps) {
  const [partnerMode, setPartnerMode] = useState(initialPartnerMode);
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const [loadingAction, setLoadingAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(initialError);

  function resolveTarget(role?: string): string {
    const roleHome = getPortalPathForRole(role);
    if (role === "admin") {
      return nextPath.startsWith("/admin") ? nextPath : roleHome;
    }
    return nextPath.startsWith(roleHome) ? nextPath : roleHome;
  }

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

      const supabase = createClient();
      const { error: oauthError } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/auth/callback`,
        },
      });

      if (oauthError) {
        setError(oauthError.message);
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

  async function handlePasswordSignIn(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    const trimmed = identifier.trim();
    if (!trimmed) {
      setError("Enter your registered email or mobile number.");
      return;
    }
    if (!password) {
      setError("Enter your password.");
      return;
    }

    const isEmail = trimmed.includes("@");
    const digits = trimmed.replace(/\D/g, "");
    if (!isEmail && (digits.length < 10 || digits.length > 15)) {
      setError("Enter a valid email address or 10-digit mobile number.");
      return;
    }

    setLoadingAction("password");
    try {
      if (devBypassEnabled) {
        await fetch("/api/auth/logout", {
          method: "POST",
          credentials: "same-origin",
        }).catch(() => undefined);
      }

      const supabase = createClient();
      const credentials = isEmail
        ? { email: trimmed, password }
        : { phone: normalizePhoneForLogin(trimmed), password };

      const { error: signInError } =
        await supabase.auth.signInWithPassword(credentials);

      if (signInError) {
        setError(signInError.message);
        return;
      }

      await supabase.auth.getSession();

      const meRes = await fetch("/api/me", {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (meRes.status === 403) {
        const errPayload = (await meRes.json().catch(() => ({}))) as {
          code?: string;
          error?: string;
        };
        if (errPayload.code === "ACCOUNT_DISABLED") {
          await supabase.auth.signOut().catch(() => undefined);
          setError(
            errPayload.error ??
              "Your account has been disabled. Contact Food Direct support."
          );
          return;
        }
      }
      if (!meRes.ok) {
        setError("Signed in, but failed to load your Food Direct profile.");
        return;
      }

      const meData = (await meRes.json()) as {
        user?: { role?: string };
      };
      window.location.assign(resolveTarget(meData.user?.role));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not sign in. Please try again."
      );
    } finally {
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
      const target = nextPath.startsWith(roleHome) ? nextPath : roleHome;
      window.location.assign(target);
    } catch {
      setError("Network error while calling /api/auth/dev-login.");
    } finally {
      setLoadingAction(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="space-y-1.5">
        <h2 className="text-[26px] font-extrabold tracking-tight text-[#111827]">
          {partnerMode ? "Partner & Rider Sign In" : "Log in or sign up"}
        </h2>
        <p className="text-[14px] text-[#686B78]">
          {partnerMode
            ? "Sign in with your registered Kitchen, Rider, or Admin email or phone number and password."
            : "Sign in with Google to order fresh food at exact menu prices. Verify your WhatsApp number free in 1 tap before checkout."}
        </p>
      </div>

      {/* Error Banner */}
      {error && (
        <div className="rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/8 px-3.5 py-2.5 text-[13px] font-semibold text-[#D32F2F]">
          {error}
        </div>
      )}

      {/* Customer Mode: Google Sign-In Only (no dead SMS OTP flow) */}
      {!partnerMode ? (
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
        </div>
      ) : (
        /* Partner / Rider / Admin Mode: Email or Phone + Password */
        <form className="space-y-4" onSubmit={handlePasswordSignIn}>
          <div className="space-y-1.5">
            <label
              htmlFor="partner-identifier"
              className="text-[12px] font-bold tracking-wide text-[#686B78] uppercase"
            >
              Email or Mobile Number
            </label>
            <input
              id="partner-identifier"
              name="identifier"
              type="text"
              autoComplete="username"
              placeholder="name@example.com or 9876543210"
              value={identifier}
              onChange={(e) => {
                setIdentifier(e.target.value);
                if (error) setError(null);
              }}
              className="h-12 w-full rounded-xl border border-[#EAECEF] bg-[#F4F5F7] px-3.5 text-[15px] font-semibold text-[#111827] placeholder:font-normal placeholder:text-[#686B78]/70 focus:border-[#00A859] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#00A859]/20"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="partner-password"
              className="text-[12px] font-bold tracking-wide text-[#686B78] uppercase"
            >
              Password
            </label>
            <div className="flex h-12 items-center rounded-xl border border-[#EAECEF] bg-[#F4F5F7] px-3.5 transition-colors focus-within:border-[#00A859] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#00A859]/20">
              <input
                id="partner-password"
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                placeholder="Enter your password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (error) setError(null);
                }}
                className="h-full w-full bg-transparent text-[15px] font-semibold text-[#111827] placeholder:font-normal placeholder:text-[#686B78]/70 focus:outline-none"
              />
              <button
                type="button"
                aria-label={showPassword ? "Hide password" : "Show password"}
                onClick={() => setShowPassword((prev) => !prev)}
                className="ml-2 text-[#686B78] hover:text-[#111827]"
              >
                {showPassword ? (
                  <EyeOff className="size-4" />
                ) : (
                  <Eye className="size-4" />
                )}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loadingAction !== null || !identifier.trim() || !password}
            className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#00A859] text-[15px] font-extrabold text-white transition-colors hover:bg-[#008F4C] disabled:cursor-not-allowed disabled:opacity-55"
          >
            {loadingAction === "password" ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                Signing in...
              </>
            ) : (
              "Sign In"
            )}
          </button>
        </form>
      )}

      {/* Subtle Partner / Rider / Admin Separation Link */}
      <div className="border-t border-[#EAECEF] pt-4 text-center">
        {!partnerMode ? (
          <button
            type="button"
            onClick={() => {
              setPartnerMode(true);
              setError(null);
            }}
            className="text-[13px] font-semibold text-[#686B78] transition-colors hover:text-[#111827]"
          >
            Partner, Rider, or Admin?{" "}
            <span className="font-bold text-[#00A859] hover:underline">
              Sign in here
            </span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              setPartnerMode(false);
              setError(null);
            }}
            className="text-[13px] font-semibold text-[#00A859] hover:underline"
          >
            Back to customer Continue with Google
          </button>
        )}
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
