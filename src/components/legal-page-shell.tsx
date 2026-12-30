import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";
import { FSSAI_REG_NO } from "@/lib/support-constants";

interface LegalPageShellProps {
  title: string;
  updatedAt: string;
  children: React.ReactNode;
}

export function LegalPageShell({
  title,
  updatedAt,
  children,
}: LegalPageShellProps) {
  return (
    <div className="min-h-dvh bg-[#F4F5F7] text-[#111827]">
      <header className="sticky top-0 z-20 border-b border-[#EAECEF] bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between px-4">
          <Link href="/" className="flex items-center gap-2">
            <BrandLogo size={32} priority />
            <span className="text-base font-extrabold tracking-tight text-[#111827]">
              Food Direct
            </span>
          </Link>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-xs font-bold text-[#111827] hover:text-[#00A859]"
          >
            <ArrowLeft className="size-3.5" />
            <span>Back to Home</span>
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 py-8">
        <div className="space-y-6 rounded-2xl border border-[#EAECEF] bg-white p-6 shadow-xs md:p-8">
          <div className="space-y-1 border-b border-[#EAECEF] pb-4">
            <h1 className="text-2xl font-extrabold tracking-tight text-[#111827] md:text-3xl">
              {title}
            </h1>
            <p className="text-xs text-[#686B78]">Last updated: {updatedAt}</p>
          </div>
          <div className="space-y-5 text-sm leading-relaxed text-[#374151]">
            {children}
          </div>
        </div>
      </main>

      <footer className="mt-6 border-t border-[#EAECEF] bg-white py-6">
        <div className="mx-auto flex max-w-3xl flex-col items-center gap-3 px-4 text-center text-xs text-[#686B78]">
          <nav className="flex flex-wrap items-center justify-center gap-4 font-semibold text-[#111827]">
            <Link href="/privacy" className="hover:text-[#00A859] hover:underline">
              Privacy Policy
            </Link>
            <Link href="/terms" className="hover:text-[#00A859] hover:underline">
              Terms &amp; Conditions
            </Link>
            <Link
              href="/refund-policy"
              className="hover:text-[#00A859] hover:underline"
            >
              Refund &amp; Cancellation Policy
            </Link>
            <Link href="/contact" className="hover:text-[#00A859] hover:underline">
              Contact Us
            </Link>
            <Link
              href="/delete-account"
              className="hover:text-[#00A859] hover:underline"
            >
              Delete Account
            </Link>
          </nav>
          <p className="font-semibold text-[#111827]">
            FSSAI Reg. No.: {FSSAI_REG_NO}
          </p>
          <p>
            © 2026 Food Direct. Owned and operated by MUDUNURI PRASHANTH. &bull;
            Vijayawada, Andhra Pradesh, India
          </p>
        </div>
      </footer>
    </div>
  );
}
