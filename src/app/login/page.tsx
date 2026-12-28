import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, BadgeCheck, MapPin, Zap } from "lucide-react";
import { isDevAuthBypassAllowed } from "@/lib/dev-session";
import { FSSAI_REG_NO } from "@/lib/support-constants";
import { LoginClient } from "./login-client";

export const metadata: Metadata = {
  title: "Log in or Sign up",
};

interface LoginPageProps {
  searchParams: Promise<{
    next?: string;
    error?: string;
    reason?: string;
    mode?: string;
  }>;
}

function getOAuthErrorMessage(reason?: string): string {
  switch (reason) {
    case "oauth_provider_error":
      return "Google sign-in could not be completed (Google OAuth provider rejected the sign-in). Please try again.";
    case "exchange_failed":
      return "Google sign-in could not be completed (session exchange failed). Please try again.";
    case "profile_sync_failed":
      return "Google sign-in could not be completed (account setup failed). Please try again.";
    case "missing_code":
      return "Google sign-in could not be completed (missing authorization code). Please try again.";
    default:
      return "Google sign-in could not be completed. Please try again.";
  }
}

function isPartnerPath(pathname: string): boolean {
  return (
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname === "/driver" ||
    pathname.startsWith("/driver/") ||
    pathname === "/merchant" ||
    pathname.startsWith("/merchant/")
  );
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = await searchParams;
  const rawNext = params.next;
  const nextPath =
    rawNext && rawNext.startsWith("/") && !rawNext.startsWith("//")
      ? rawNext
      : "/app";

  const initialPartnerMode =
    params.mode === "partner" || isPartnerPath(nextPath);

  const initialError =
    params.error === "account_disabled"
      ? "Your account has been disabled. Contact Food Direct support."
      : params.error === "oauth_failed"
        ? getOAuthErrorMessage(params.reason)
        : null;

  const devBypassEnabled = isDevAuthBypassAllowed();

  return (
    <div className="min-h-dvh bg-white lg:grid lg:grid-cols-2">
      {/* Desktop Left Editorial Food Showcase */}
      <aside className="relative hidden overflow-hidden bg-[#111827] lg:flex lg:flex-col lg:justify-between lg:p-12">
        <img
          src="/images/food/chicken-biryani.jpg"
          alt="Freshly cooked biryani from local Vijayawada kitchens"
          className="absolute inset-0 h-full w-full object-cover object-center opacity-70"
        />
        <div
          className="absolute inset-0"
          style={{
            background:
              "linear-gradient(180deg, rgba(17,24,39,0.58) 0%, rgba(17,24,39,0.42) 42%, rgba(17,24,39,0.88) 100%)",
          }}
        />

        <div className="relative z-10 flex items-center justify-between">
          <Link
            href="/"
            className="inline-flex items-center gap-2.5 text-white"
          >
            <span className="flex size-10 items-center justify-center rounded-xl bg-[#00A859] text-sm font-extrabold tracking-tight text-white">
              FD
            </span>
            <span className="text-xl font-extrabold tracking-tight">
              Food Direct
            </span>
          </Link>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-[11px] font-bold tracking-wide text-white uppercase backdrop-blur-sm">
            <MapPin className="size-3.5 text-[#00E077]" />
            Vijayawada
          </span>
        </div>

        <div className="relative z-10 max-w-md space-y-5">
          <span className="inline-flex rounded-full bg-[#FF2E7E] px-3 py-1 text-[11px] font-extrabold tracking-wide text-white uppercase">
            0% Markup • Menu Price
          </span>
          <h1 className="text-4xl font-extrabold leading-[1.1] tracking-tight text-white">
            Exact restaurant menu prices. Zero hidden fees.
          </h1>
          <p className="text-[15px] leading-relaxed text-white/85">
            Order directly from neighborhood Vijayawada kitchens with instant
            Counter QR settlement and live doorstep tracking.
          </p>

          <div className="flex flex-wrap gap-2.5 pt-1">
            <span className="inline-flex items-center gap-1.5 rounded-xl bg-white/15 px-3 py-2 text-[12px] font-bold text-white backdrop-blur-sm">
              <BadgeCheck className="size-4 text-[#00E077]" />
              0% Menu Markup
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-xl bg-white/15 px-3 py-2 text-[12px] font-bold text-white backdrop-blur-sm">
              <Zap className="size-4 text-[#00E077]" />
              ₹0 Platform Fee
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-xl bg-white/15 px-3 py-2 text-[12px] font-bold text-white backdrop-blur-sm">
              <MapPin className="size-4 text-[#00E077]" />
              Live Order Map
            </span>
          </div>
        </div>
      </aside>

      {/* Right / Mobile Column */}
      <div className="flex min-h-dvh flex-col bg-white">
        {/* Mobile Hero Banner */}
        <div className="relative h-52 w-full shrink-0 overflow-hidden bg-[#111827] lg:hidden">
          <img
            src="/images/food/chicken-biryani.jpg"
            alt="Fresh local food from Food Direct"
            className="h-full w-full object-cover object-center"
          />
          <div
            className="absolute inset-0"
            style={{
              background:
                "linear-gradient(180deg, rgba(17,24,39,0.52) 0%, rgba(17,24,39,0.28) 40%, rgba(17,24,39,0.88) 100%)",
            }}
          />

          <div className="absolute inset-x-0 top-0 flex items-center justify-between px-4 pt-4">
            <Link
              href="/"
              aria-label="Back to home"
              className="inline-flex items-center gap-1.5 rounded-full bg-white/95 px-3 py-1.5 text-[12px] font-bold text-[#111827] shadow-sm"
            >
              <ArrowLeft className="size-3.5" />
              <span>Menu</span>
            </Link>
            <span className="rounded-full bg-[#FF2E7E] px-2.5 py-1 text-[10px] font-extrabold tracking-wide text-white uppercase">
              0% Markup
            </span>
          </div>

          <div className="absolute inset-x-0 bottom-0 px-5 pb-4">
            <div className="flex items-center gap-2">
              <span className="flex size-8 items-center justify-center rounded-lg bg-[#00A859] text-xs font-extrabold text-white">
                FD
              </span>
              <span className="text-[18px] font-extrabold tracking-tight text-white">
                Food Direct
              </span>
            </div>
            <p className="mt-1 text-[12px] font-semibold text-white/90">
              Exact dine-in menu prices • Delivered live in Vijayawada
            </p>
          </div>
        </div>

        {/* Form Area */}
        <main className="mx-auto flex w-full max-w-[420px] flex-1 flex-col justify-center px-5 py-7 lg:px-8 lg:py-10">
          <div className="mb-6 hidden lg:block">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 text-[13px] font-bold text-[#686B78] transition-colors hover:text-[#111827]"
            >
              <ArrowLeft className="size-4" />
              <span>Back to restaurants</span>
            </Link>
          </div>

          <LoginClient
            devBypassEnabled={devBypassEnabled}
            nextPath={nextPath}
            initialError={initialError}
            initialPartnerMode={initialPartnerMode}
          />
        </main>

        {/* Legal Footer */}
        <footer className="border-t border-[#EAECEF] bg-white px-5 py-4 text-center">
          <nav className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[11px] font-semibold text-[#686B78]">
            <Link href="/privacy" className="hover:text-[#111827] hover:underline">
              Privacy
            </Link>
            <Link href="/terms" className="hover:text-[#111827] hover:underline">
              Terms
            </Link>
            <Link
              href="/refund-policy"
              className="hover:text-[#111827] hover:underline"
            >
              Refunds
            </Link>
            <Link href="/contact" className="hover:text-[#111827] hover:underline">
              Contact
            </Link>
          </nav>
          <p className="mt-1.5 text-[11px] font-semibold text-[#111827]">
            FSSAI Reg. No.: {FSSAI_REG_NO}
          </p>
          <p className="mt-1.5 text-[11px] text-[#686B78]">
            © 2026 Food Direct. Owned and operated by MUDUNURI PRASHANTH.
          </p>
        </footer>
      </div>
    </div>
  );
}
