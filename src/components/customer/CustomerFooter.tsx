"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Headphones, MessageCircle, Phone } from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";
import {
  buildSupportWhatsAppUrl,
  ESCALATION_DESK_PHONE,
  ESCALATION_DESK_TEL,
  FSSAI_REG_NO,
  PRIMARY_SUPPORT_PHONE,
  PRIMARY_SUPPORT_TEL,
} from "@/lib/support-constants";

function formatTime12Hour(hhmm: string | null | undefined): string | null {
  if (!hhmm || !/^\d{1,2}:\d{2}$/.test(hhmm.trim())) return null;
  const [hStr, mStr] = hhmm.trim().split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23) {
    return null;
  }
  const suffix = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${h12} ${suffix}` : `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

export function CustomerFooter() {
  const router = useRouter();
  const [supportWindowLabel, setSupportWindowLabel] =
    useState("7 AM – 11 PM IST");

  useEffect(() => {
    let active = true;
    fetch("/api/settings/ordering-hours", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            support_open_time?: string;
            support_close_time?: string;
          } | null
        ) => {
          if (!active || !data) return;
          const openLabel = formatTime12Hour(data.support_open_time);
          const closeLabel = formatTime12Hour(data.support_close_time);
          if (openLabel && closeLabel) {
            setSupportWindowLabel(`${openLabel} – ${closeLabel} IST`);
          }
        }
      )
      .catch(() => {
        // Keep 7 AM – 11 PM IST fallback
      });
    return () => {
      active = false;
    };
  }, []);

  function handleOpenHelp() {
    const ev = new CustomEvent("fd:open-help", { cancelable: true });
    window.dispatchEvent(ev);
    if (!ev.defaultPrevented) {
      router.push("/contact");
    }
  }

  return (
    <footer className="mt-8 border-t border-[#EAECEF] bg-white py-6">
      <div className="mx-auto flex w-full max-w-md flex-col items-center gap-4 px-4 text-center text-[12px] text-[#686B78] md:max-w-5xl">
        {/* Always-Visible Live Support Action Row */}
        <div className="flex w-full flex-col items-center justify-between gap-3 rounded-2xl border border-[#00A859]/20 bg-[#00A859]/5 px-4 py-3.5 sm:flex-row sm:text-left">
          <div>
            <p className="text-[13px] font-extrabold text-[#111827]">
              Need Help? Live Support ({supportWindowLabel})
            </p>
            <p className="text-[11px] text-[#686B78]">
              Care: {PRIMARY_SUPPORT_PHONE} • Escalation: {ESCALATION_DESK_PHONE}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={handleOpenHelp}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#111827] px-3.5 text-[12px] font-bold text-white hover:bg-[#111827]/90"
            >
              <Headphones className="size-3.5" />
              <span>Help &amp; Support</span>
            </button>
            <a
              href={buildSupportWhatsAppUrl()}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#00A859] px-3.5 text-[12px] font-bold text-white hover:bg-[#008F4C]"
            >
              <MessageCircle className="size-3.5" />
              <span>WhatsApp</span>
            </a>
            <a
              href={PRIMARY_SUPPORT_TEL}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
            >
              <Phone className="size-3.5 text-[#00A859]" />
              <span>Call Care</span>
            </a>
            <a
              href={ESCALATION_DESK_TEL}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
            >
              <span>Escalation Desk</span>
            </a>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <BrandLogo size={26} />
          <span className="text-[13px] font-extrabold tracking-tight text-[#111827]">
            Food Direct
          </span>
        </div>

        <nav
          aria-label="Legal and support"
          className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 font-semibold text-[#111827]"
        >
          <Link href="/privacy" className="hover:text-[#00A859]">
            Privacy Policy
          </Link>
          <Link href="/terms" className="hover:text-[#00A859]">
            Terms &amp; Conditions
          </Link>
          <Link href="/refund-policy" className="hover:text-[#00A859]">
            Refund Policy
          </Link>
          <Link href="/contact" className="hover:text-[#00A859]">
            Contact Us
          </Link>
        </nav>

        <nav
          aria-label="Partner portals"
          className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[11px] font-medium text-[#686B78]"
        >
          <Link
            href="/merchant"
            prefetch={false}
            className="hover:text-[#111827]"
          >
            Partner Kitchen
          </Link>
          <span>•</span>
          <Link href="/driver" prefetch={false} className="hover:text-[#111827]">
            Delivery Partner
          </Link>
          <span>•</span>
          <Link href="/admin" prefetch={false} className="hover:text-[#111827]">
            Admin
          </Link>
        </nav>

        <div className="space-y-1 text-[11px] text-[#686B78]">
          <p className="font-semibold text-[#111827]">
            FSSAI Reg. No.: {FSSAI_REG_NO}
          </p>
          <p>
            © 2026 Food Direct. Owned and operated by MUDUNURI PRASHANTH.
          </p>
        </div>
      </div>
    </footer>
  );
}
