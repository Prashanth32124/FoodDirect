"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Loader2, ShieldCheck, UserRound } from "lucide-react";
import { getPortalPathForRole } from "@/lib/phone";
import { createClient } from "@/lib/supabase/client";

interface LoginClientProps {
  devBypassEnabled: boolean;
  nextPath: string;
  initialError?: string | null;
  initialPartnerMode?: boolean;
}

const OTP_LENGTH = 6;
const RESEND_SECONDS = 30;

function IndiaFlagIcon() {
  return (
    <svg
      width="20"
      height="14"
      viewBox="0 0 20 14"
      fill="none"
      aria-hidden="true"
      className="shrink-0 rounded-[2px] border border-[#EAECEF]"
    >
      <rect width="20" height="4.67" y="0" fill="#FF9933" />
      <rect width="20" height="4.67" y="4.67" fill="#FFFFFF" />
      <rect width="20" height="4.66" y="9.34" fill="#138808" />
      <circle cx="10" cy="7" r="1.6" stroke="#000080" strokeWidth="0.55" />
    </svg>
  );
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

function formatIndianDisplayPhone(digits: string): string {
  if (digits.length === 10) {
    return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
  }
  return `+91 ${digits}`;
}

export function LoginClient({
  devBypassEnabled,
  nextPath,
  initialError = null,
  initialPartnerMode = false,
}: LoginClientProps) {
  const [step, setStep] = useState<"phone" | "otp" | "profile">("phone");
  const [partnerMode, setPartnerMode] = useState(initialPartnerMode);

  const [phoneDigits, setPhoneDigits] = useState("");
  const [otpDigits, setOtpDigits] = useState<string[]>(
    Array(OTP_LENGTH).fill("")
  );
  const otpRefs = useRef<Array<HTMLInputElement | null>>([]);
  const [resendSeconds, setResendSeconds] = useState(0);

  const [fullName, setFullName] = useState("");
  const [pendingTarget, setPendingTarget] = useState("/app");

  const [loadingAction, setLoadingAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(initialError);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  const normalizedPhone = `+91${phoneDigits}`;
  const otpCode = otpDigits.join("");

  useEffect(() => {
    if (step !== "otp" || resendSeconds <= 0) return;
    const timer = setInterval(() => {
      setResendSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [step, resendSeconds]);

  useEffect(() => {
    if (step === "otp") {
      setTimeout(() => otpRefs.current[0]?.focus(), 50);
    }
  }, [step]);

  function resolveTarget(role?: string): string {
    const roleHome = getPortalPathForRole(role);
    if (role === "admin") {
      return nextPath.startsWith("/admin") ? nextPath : roleHome;
    }
    return nextPath.startsWith(roleHome) ? nextPath : roleHome;
  }

  async function requestOtp(): Promise<boolean> {
    const supabase = createClient();
    const { error: otpError } = await supabase.auth.signInWithOtp({
      phone: normalizedPhone,
      options: { shouldCreateUser: true },
    });
    if (otpError) {
      setError(otpError.message);
      return false;
    }
    return true;
  }

  async function handleSendOtp(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setInfoMessage(null);

    if (phoneDigits.length !== 10) {
      setError("Please enter a valid 10-digit Indian mobile number.");
      return;
    }

    setLoadingAction("send-otp");
    try {
      const ok = await requestOtp();
      if (!ok) return;
      setOtpDigits(Array(OTP_LENGTH).fill(""));
      setStep("otp");
      setResendSeconds(RESEND_SECONDS);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Phone OTP is not configured locally."
      );
    } finally {
      setLoadingAction(null);
    }
  }

  async function handleResendOtp() {
    if (resendSeconds > 0 || loadingAction !== null) return;
    setError(null);
    setInfoMessage(null);
    setLoadingAction("resend-otp");
    try {
      const ok = await requestOtp();
      if (!ok) return;
      setOtpDigits(Array(OTP_LENGTH).fill(""));
      setResendSeconds(RESEND_SECONDS);
      setInfoMessage(`A new OTP was sent to ${formatIndianDisplayPhone(phoneDigits)}.`);
      otpRefs.current[0]?.focus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not resend OTP.");
    } finally {
      setLoadingAction(null);
    }
  }

  function applyOtpDigitsFrom(index: number, raw: string) {
    const cleaned = raw.replace(/\D/g, "");
    if (!cleaned) {
      setOtpDigits((prev) => {
        const next = [...prev];
        next[index] = "";
        return next;
      });
      return;
    }

    setOtpDigits((prev) => {
      const next = [...prev];
      const chars = cleaned.slice(0, OTP_LENGTH - index).split("");
      chars.forEach((ch, offset) => {
        next[index + offset] = ch;
      });
      return next;
    });

    const nextIndex = Math.min(OTP_LENGTH - 1, index + cleaned.length);
    otpRefs.current[nextIndex]?.focus();
  }

  function handleOtpKeyDown(
    index: number,
    event: React.KeyboardEvent<HTMLInputElement>
  ) {
    if (event.key === "Backspace") {
      if (otpDigits[index]) {
        event.preventDefault();
        setOtpDigits((prev) => {
          const next = [...prev];
          next[index] = "";
          return next;
        });
      } else if (index > 0) {
        event.preventDefault();
        setOtpDigits((prev) => {
          const next = [...prev];
          next[index - 1] = "";
          return next;
        });
        otpRefs.current[index - 1]?.focus();
      }
    } else if (event.key === "ArrowLeft" && index > 0) {
      event.preventDefault();
      otpRefs.current[index - 1]?.focus();
    } else if (event.key === "ArrowRight" && index < OTP_LENGTH - 1) {
      event.preventDefault();
      otpRefs.current[index + 1]?.focus();
    }
  }

  function handleOtpPaste(
    index: number,
    event: React.ClipboardEvent<HTMLInputElement>
  ) {
    const pasted = event.clipboardData.getData("text").replace(/\D/g, "");
    if (!pasted) return;
    event.preventDefault();
    const startIdx = pasted.length >= OTP_LENGTH ? 0 : index;
    applyOtpDigitsFrom(startIdx, pasted);
  }

  async function handleVerifyOtp(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setInfoMessage(null);

    if (otpCode.length !== OTP_LENGTH) {
      setError("Enter the 6-digit OTP sent to your phone.");
      return;
    }

    setLoadingAction("verify-otp");
    try {
      if (devBypassEnabled) {
        await fetch("/api/auth/logout", {
          method: "POST",
          credentials: "same-origin",
        }).catch(() => undefined);
      }

      const supabase = createClient();
      const { error: verifyError } = await supabase.auth.verifyOtp({
        phone: normalizedPhone,
        token: otpCode,
        type: "sms",
      });

      if (verifyError) {
        setError(verifyError.message);
        return;
      }

      // Ensure browser cookies are flushed before verifying session on server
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
        setError("Verified, but failed to load your Food Direct profile.");
        return;
      }

      const meData = (await meRes.json()) as {
        user?: { role?: string; full_name?: string | null };
      };
      const role = meData.user?.role;
      const target = resolveTarget(role);

      if (role === "customer" && !meData.user?.full_name?.trim()) {
        setPendingTarget(target);
        setStep("profile");
        return;
      }

      window.location.assign(target);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to verify OTP.");
    } finally {
      setLoadingAction(null);
    }
  }

  async function handleSaveProfile(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    const trimmed = fullName.trim();
    if (trimmed.length < 2) {
      setError("Please enter your name (at least 2 characters).");
      return;
    }

    setLoadingAction("save-profile");
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ full_name: trimmed }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(json.error ?? "Could not save your name. Please try again.");
        return;
      }
      window.location.assign(pendingTarget);
    } catch {
      setError("Network error while saving your profile.");
    } finally {
      setLoadingAction(null);
    }
  }

  async function handleGoogleSignIn() {
    setError(null);
    setInfoMessage(null);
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

  async function handleDevLogin(
    role: "admin" | "customer" | "merchant" | "driver"
  ) {
    setError(null);
    setInfoMessage(null);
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
      {step === "phone" && (
        <div className="space-y-1.5">
          <h2 className="text-[26px] font-extrabold tracking-tight text-[#111827]">
            {partnerMode ? "Partner & Rider Sign In" : "Log in or sign up"}
          </h2>
          <p className="text-[14px] text-[#686B78]">
            {partnerMode
              ? "Sign in with your registered Kitchen, Rider, or Admin mobile number."
              : "Enter your mobile number to order fresh food at exact menu prices."}
          </p>
        </div>
      )}

      {step === "otp" && (
        <div className="space-y-1.5">
          <h2 className="text-[26px] font-extrabold tracking-tight text-[#111827]">
            Enter verification code
          </h2>
          <p className="text-[14px] text-[#686B78]">
            We sent a 6-digit OTP to{" "}
            <span className="font-bold text-[#111827] tabular-nums">
              {formatIndianDisplayPhone(phoneDigits)}
            </span>{" "}
            <button
              type="button"
              onClick={() => {
                setStep("phone");
                setOtpDigits(Array(OTP_LENGTH).fill(""));
                setError(null);
                setInfoMessage(null);
              }}
              className="font-bold text-[#00A859] hover:underline"
            >
              Change number
            </button>
          </p>
        </div>
      )}

      {step === "profile" && (
        <div className="space-y-1.5">
          <div className="mb-2 inline-flex size-11 items-center justify-center rounded-2xl bg-[#00A859]/10 text-[#00A859]">
            <UserRound className="size-5" />
          </div>
          <h2 className="text-[24px] font-extrabold tracking-tight text-[#111827]">
            Finish setting up your profile
          </h2>
          <p className="text-[14px] text-[#686B78]">
            Tell us what to call you on order receipts and live delivery updates.
          </p>
        </div>
      )}

      {/* Alerts */}
      {error && (
        <div className="rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/8 px-3.5 py-2.5 text-[13px] font-semibold text-[#D32F2F]">
          {error}
        </div>
      )}

      {infoMessage && (
        <div className="rounded-xl border border-[#00A859]/25 bg-[#00A859]/8 px-3.5 py-2.5 text-[13px] font-semibold text-[#008F4C]">
          {infoMessage}
        </div>
      )}

      {/* Step 1: Google OAuth (customers) + Phone Number */}
      {step === "phone" && (
        <div className="space-y-4">
          {!partnerMode && (
            <>
              <button
                type="button"
                disabled={loadingAction !== null}
                onClick={() => void handleGoogleSignIn()}
                className="inline-flex h-12 w-full items-center justify-center gap-3 rounded-xl border border-[#EAECEF] bg-white text-[15px] font-bold text-[#111827] shadow-[0_1px_2px_rgba(17,24,39,0.04)] transition-colors hover:bg-[#F4F5F7] disabled:cursor-not-allowed disabled:opacity-60"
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

              <div className="relative flex items-center py-0.5">
                <div className="flex-grow border-t border-[#EAECEF]" />
                <span className="mx-3 shrink-0 text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
                  or continue with mobile OTP
                </span>
                <div className="flex-grow border-t border-[#EAECEF]" />
              </div>
            </>
          )}

          <form className="space-y-4" onSubmit={handleSendOtp}>
          <div className="space-y-1.5">
            <label
              htmlFor="phone"
              className="text-[12px] font-bold tracking-wide text-[#686B78] uppercase"
            >
              Mobile Number
            </label>
            <div className="flex h-12 items-center gap-2.5 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] px-3.5 transition-colors focus-within:border-[#00A859] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#00A859]/20">
              <div className="flex shrink-0 items-center gap-1.5 border-r border-[#EAECEF] pr-2.5">
                <IndiaFlagIcon />
                <span className="text-[14px] font-bold text-[#111827] tabular-nums">
                  +91
                </span>
              </div>
              <input
                id="phone"
                name="phone"
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                placeholder="98765 43210"
                maxLength={10}
                value={phoneDigits}
                onChange={(e) => {
                  const cleaned = e.target.value.replace(/\D/g, "").slice(0, 10);
                  setPhoneDigits(cleaned);
                  if (error) setError(null);
                }}
                className="h-full w-full bg-transparent text-[15px] font-bold tracking-wide text-[#111827] tabular-nums placeholder:font-medium placeholder:text-[#686B78]/70 focus:outline-none"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={loadingAction !== null || phoneDigits.length !== 10}
            className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#00A859] text-[15px] font-extrabold text-white transition-colors hover:bg-[#008F4C] disabled:cursor-not-allowed disabled:opacity-55"
          >
            {loadingAction === "send-otp" ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                Sending OTP...
              </>
            ) : (
              "Continue"
            )}
          </button>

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
          </form>
        </div>
      )}

      {/* Step 2: 6-Box OTP */}
      {step === "otp" && (
        <form className="space-y-5" onSubmit={handleVerifyOtp}>
          <div className="flex items-center justify-between gap-2">
            {otpDigits.map((digit, index) => (
              <input
                key={index}
                ref={(el) => {
                  otpRefs.current[index] = el;
                }}
                type="text"
                inputMode="numeric"
                autoComplete={index === 0 ? "one-time-code" : "off"}
                aria-label={`OTP digit ${index + 1}`}
                maxLength={index === 0 ? OTP_LENGTH : 1}
                value={digit}
                onChange={(e) => {
                  if (error) setError(null);
                  applyOtpDigitsFrom(index, e.target.value);
                }}
                onKeyDown={(e) => handleOtpKeyDown(index, e)}
                onPaste={(e) => handleOtpPaste(index, e)}
                className="h-[54px] w-12 flex-1 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] text-center text-[20px] font-extrabold text-[#111827] tabular-nums transition-colors focus:border-[#00A859] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#00A859]/25"
              />
            ))}
          </div>

          <button
            type="submit"
            disabled={loadingAction !== null || otpCode.length !== OTP_LENGTH}
            className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#00A859] text-[15px] font-extrabold text-white transition-colors hover:bg-[#008F4C] disabled:cursor-not-allowed disabled:opacity-55"
          >
            {loadingAction === "verify-otp" ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                Verifying...
              </>
            ) : (
              "Verify & Continue"
            )}
          </button>

          <div className="text-center text-[13px] font-medium text-[#686B78]">
            Didn&apos;t get the code?{" "}
            {resendSeconds > 0 ? (
              <span className="font-bold text-[#111827] tabular-nums">
                Resend OTP in {resendSeconds}s
              </span>
            ) : (
              <button
                type="button"
                disabled={loadingAction !== null}
                onClick={() => void handleResendOtp()}
                className="font-bold text-[#00A859] hover:underline disabled:opacity-50"
              >
                {loadingAction === "resend-otp" ? "Sending..." : "Resend OTP"}
              </button>
            )}
          </div>
        </form>
      )}

      {/* Step 3: 1-Step New Customer Profile Setup */}
      {step === "profile" && (
        <form className="space-y-4" onSubmit={handleSaveProfile}>
          <div className="space-y-1.5">
            <label
              htmlFor="full-name"
              className="text-[12px] font-bold tracking-wide text-[#686B78] uppercase"
            >
              Full Name
            </label>
            <input
              id="full-name"
              name="full_name"
              type="text"
              autoFocus
              autoComplete="name"
              maxLength={80}
              placeholder="e.g. Arjun Rao"
              value={fullName}
              onChange={(e) => {
                setFullName(e.target.value);
                if (error) setError(null);
              }}
              className="h-12 w-full rounded-xl border border-[#EAECEF] bg-[#F4F5F7] px-3.5 text-[15px] font-semibold text-[#111827] placeholder:font-normal placeholder:text-[#686B78]/75 focus:border-[#00A859] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#00A859]/20"
            />
          </div>

          <button
            type="submit"
            disabled={loadingAction !== null || fullName.trim().length < 2}
            className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#00A859] text-[15px] font-extrabold text-white transition-colors hover:bg-[#008F4C] disabled:cursor-not-allowed disabled:opacity-55"
          >
            {loadingAction === "save-profile" ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                Saving...
              </>
            ) : (
              "Start Ordering"
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              window.location.assign(pendingTarget);
            }}
            className="w-full py-1 text-center text-[13px] font-semibold text-[#686B78] hover:text-[#111827]"
          >
            Skip for now
          </button>
        </form>
      )}

      {/* Subtle Partner / Rider Separation Link */}
      {step === "phone" && (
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
              Partner or Rider?{" "}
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
              Back to customer log in / sign up
            </button>
          )}
        </div>
      )}

      {/* Strictly Non-Production Dev Bypass Panel */}
      {devBypassEnabled && step === "phone" && (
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
