import type { Metadata } from "next";
import { Clock, Mail, MapPin, MessageCircle, Phone, ShieldCheck } from "lucide-react";
import { LegalPageShell } from "@/components/legal-page-shell";
import { isSupabaseAdminConfigured } from "@/lib/auth";
import { getOrderingHoursStatus } from "@/lib/orders/ordering-hours";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  buildSupportWhatsAppUrl,
  ESCALATION_DESK_PHONE,
  ESCALATION_DESK_TEL,
  formatTime12Hour,
  FSSAI_REG_NO,
  GRIEVANCE_OFFICER_DESIGNATION,
  GRIEVANCE_OFFICER_EMAIL,
  GRIEVANCE_OFFICER_NAME,
  GRIEVANCE_SLA_TEXT,
  isConfiguredEmail,
  PRIMARY_SUPPORT_PHONE,
  PRIMARY_SUPPORT_TEL,
  SUPPORT_EMAIL,
} from "@/lib/support-constants";

export const metadata: Metadata = {
  title: "Contact Us",
  alternates: { canonical: "/contact" },
  openGraph: {
    title: "Contact Us | Food Direct",
    description:
      "Reach Food Direct customer care, WhatsApp support, escalation desk, and the Grievance Officer in Vijayawada.",
    url: "/contact",
  },
};

export const dynamic = "force-dynamic";

export default async function ContactPage() {
  let hoursLabel = "7:00 AM – 11:00 PM IST";
  let lastCheckoutLabel = "10:30 PM IST";

  if (isSupabaseAdminConfigured()) {
    try {
      const status = await getOrderingHoursStatus(createAdminClient());
      const openFormatted = formatTime12Hour(status.support_open_time);
      const closeFormatted = formatTime12Hour(status.support_close_time);
      const cutoffFormatted = formatTime12Hour(status.last_checkout_time);
      if (openFormatted && closeFormatted) {
        hoursLabel = `${openFormatted} – ${closeFormatted} IST`;
      }
      if (cutoffFormatted) {
        lastCheckoutLabel = `${cutoffFormatted} IST`;
      }
    } catch {
      // Fallback to default hours display
    }
  }

  return (
    <LegalPageShell title="Contact Us" updatedAt="December 30, 2026">
      <p>
        Need help with an order, payment, refund, or partner kitchen
        onboarding in Vijayawada? Reach our operations desk directly.
      </p>

      <div className="rounded-xl border border-[#EAECEF] bg-[#F4F5F7] p-4">
        <p className="text-xs font-extrabold tracking-wide text-[#111827] uppercase">
          Legal Entity Details
        </p>
        <div className="mt-2 space-y-1 text-sm font-medium text-[#374151]">
          <p>Legal Name: MUDUNURI PRASHANTH</p>
          <p>Trade Name: Food Direct</p>
          <p>Udyam Registration: UDYAM-AP-20-0125704</p>
          <p>FSSAI Reg. No.: {FSSAI_REG_NO}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-[#EAECEF] bg-white p-4">
          <div className="flex items-center gap-2 font-extrabold text-[#111827]">
            <Mail className="size-4 text-[#00A859]" />
            <span>Customer &amp; Partner Support</span>
          </div>
          <div className="mt-2 space-y-1.5">
            <a
              href={PRIMARY_SUPPORT_TEL}
              className="flex items-center gap-1.5 font-extrabold text-[#111827]"
            >
              <Phone className="size-3.5 text-[#00A859]" />
              <span>{PRIMARY_SUPPORT_PHONE} (Primary Care)</span>
            </a>
            <a
              href={buildSupportWhatsAppUrl()}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1.5 text-xs font-bold text-[#008F4C] underline"
            >
              <MessageCircle className="size-3.5" />
              <span>WhatsApp Customer Care</span>
            </a>
            <a
              href={ESCALATION_DESK_TEL}
              className="flex items-center gap-1.5 text-xs font-bold text-[#111827]"
            >
              <Phone className="size-3 text-[#00A859]" />
              <span>{ESCALATION_DESK_PHONE} (Escalation &amp; Partner Desk)</span>
            </a>
            {isConfiguredEmail(SUPPORT_EMAIL) && (
              <a
                href={`mailto:${SUPPORT_EMAIL}`}
                className="block text-xs font-semibold text-[#008F4C] underline"
              >
                {SUPPORT_EMAIL}
              </a>
            )}
          </div>
          <p className="mt-2 text-xs text-[#686B78]">
            Typical response time: within 2 business hours
          </p>
        </div>

        <div className="rounded-xl border border-[#EAECEF] bg-white p-4">
          <div className="flex items-center gap-2 font-extrabold text-[#111827]">
            <Clock className="size-4 text-[#00A859]" />
            <span>Support Hours</span>
          </div>
          <p className="mt-2 font-semibold text-[#111827]">Monday – Sunday</p>
          <p className="text-xs font-medium text-[#374151]">{hoursLabel}</p>
          <p className="mt-1 text-xs text-[#686B78]">
            Last checkout accepted until {lastCheckoutLabel}
          </p>
        </div>

        <div className="rounded-xl border border-[#EAECEF] bg-white p-4">
          <div className="flex items-center gap-2 font-extrabold text-[#111827]">
            <MapPin className="size-4 text-[#00A859]" />
            <span>Operating Address</span>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-[#374151]">
            Food Direct
            <br />
            MG Road, Benz Circle
            <br />
            Vijayawada, Andhra Pradesh 520010
            <br />
            India
          </p>
        </div>

        <div className="rounded-xl border border-[#EAECEF] bg-white p-4">
          <div className="flex items-center gap-2 font-extrabold text-[#111827]">
            <ShieldCheck className="size-4 text-[#00A859]" />
            <span>Grievance Officer</span>
          </div>
          <div className="mt-2 space-y-1 text-xs leading-relaxed text-[#374151]">
            <p className="font-bold text-[#111827]">{GRIEVANCE_OFFICER_NAME}</p>
            <p className="text-[#686B78]">{GRIEVANCE_OFFICER_DESIGNATION}</p>
            {isConfiguredEmail(GRIEVANCE_OFFICER_EMAIL) ? (
              <p>
                Email:{" "}
                <a
                  href={`mailto:${GRIEVANCE_OFFICER_EMAIL}`}
                  className="font-semibold text-[#008F4C] underline"
                >
                  {GRIEVANCE_OFFICER_EMAIL}
                </a>
              </p>
            ) : (
              <p>
                Phone:{" "}
                <a
                  href={PRIMARY_SUPPORT_TEL}
                  className="font-semibold text-[#008F4C] underline"
                >
                  {PRIMARY_SUPPORT_PHONE}
                </a>
              </p>
            )}
            <p className="text-[#686B78]">SLA: {GRIEVANCE_SLA_TEXT}</p>
          </div>
        </div>
      </div>
    </LegalPageShell>
  );
}
