import type { Metadata } from "next";
import { Clock, Mail, MapPin, MessageCircle, Phone, ShieldCheck } from "lucide-react";
import { LegalPageShell } from "@/components/legal-page-shell";
import {
  buildSupportWhatsAppUrl,
  ESCALATION_DESK_PHONE,
  ESCALATION_DESK_TEL,
  FSSAI_REG_NO,
  GRIEVANCE_OFFICER_EMAIL,
  isConfiguredEmail,
  PRIMARY_SUPPORT_PHONE,
  PRIMARY_SUPPORT_TEL,
  SUPPORT_EMAIL,
} from "@/lib/support-constants";

export const metadata: Metadata = {
  title: "Contact Us",
};

export default function ContactPage() {
  return (
    <LegalPageShell title="Contact Us" updatedAt="December 26, 2026">
      <p>
        Need help with an order, payment, refund, or partner kitchen
        onboarding in Vijayawada? Reach our operations desk directly.
      </p>

      <div className="rounded-xl border border-border bg-secondary/50 p-4">
        <p className="text-xs font-bold tracking-wide text-primary uppercase">
          Legal Entity Details
        </p>
        <div className="mt-2 space-y-1 text-sm font-medium text-foreground">
          <p>Legal Name: MUDUNURI PRASHANTH</p>
          <p>Trade Name: Food Direct</p>
          <p>Udyam Registration: UDYAM-AP-20-0125704</p>
          <p>FSSAI Reg. No.: {FSSAI_REG_NO}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-border bg-muted/40 p-4">
          <div className="flex items-center gap-2 font-bold text-primary">
            <Mail className="size-4 text-accent" />
            <span>Customer &amp; Partner Support</span>
          </div>
          <p className="mt-2 space-y-1">
            <a
              href={PRIMARY_SUPPORT_TEL}
              className="flex items-center gap-1.5 font-extrabold text-primary"
            >
              <Phone className="size-3.5 text-accent" />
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
              className="flex items-center gap-1.5 text-xs font-bold text-primary"
            >
              <Phone className="size-3 text-accent" />
              <span>{ESCALATION_DESK_PHONE} (Escalation &amp; Partner Desk)</span>
            </a>
            <a
              href={`mailto:${SUPPORT_EMAIL}`}
              className="block text-xs font-semibold text-accent underline"
            >
              {SUPPORT_EMAIL}
            </a>
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Typical response time: within 2 business hours
          </p>
        </div>

        <div className="rounded-xl border border-border bg-muted/40 p-4">
          <div className="flex items-center gap-2 font-bold text-primary">
            <Clock className="size-4 text-accent" />
            <span>Support Hours</span>
          </div>
          <p className="mt-2 font-medium">Monday – Sunday</p>
          <p className="text-xs text-muted-foreground">7:00 AM – 11:00 PM IST</p>
        </div>

        <div className="rounded-xl border border-border bg-muted/40 p-4">
          <div className="flex items-center gap-2 font-bold text-primary">
            <MapPin className="size-4 text-accent" />
            <span>Operating Address</span>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-foreground/90">
            Food Direct
            <br />
            MG Road, Benz Circle
            <br />
            Vijayawada, Andhra Pradesh 520010
            <br />
            India
          </p>
        </div>

        <div className="rounded-xl border border-border bg-muted/40 p-4">
          <div className="flex items-center gap-2 font-bold text-primary">
            <ShieldCheck className="size-4 text-accent" />
            <span>Grievance Officer</span>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-foreground/90">
            Operations &amp; Compliance Lead
            <br />
            Email:{" "}
            {isConfiguredEmail(GRIEVANCE_OFFICER_EMAIL) ? (
              <a
                href={`mailto:${GRIEVANCE_OFFICER_EMAIL}`}
                className="font-semibold text-accent underline"
              >
                {GRIEVANCE_OFFICER_EMAIL}
              </a>
            ) : (
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs font-semibold text-primary">
                {GRIEVANCE_OFFICER_EMAIL}
              </code>
            )}
          </p>
        </div>
      </div>
    </LegalPageShell>
  );
}
