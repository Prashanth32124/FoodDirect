import type { Metadata } from "next";
import Link from "next/link";
import { MessageCircle, Phone, ShieldCheck } from "lucide-react";
import { LegalPageShell } from "@/components/legal-page-shell";
import {
  buildSupportWhatsAppUrl,
  ESCALATION_DESK_PHONE,
  ESCALATION_DESK_TEL,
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
  title: "Refund & Cancellation Policy",
  alternates: { canonical: "/refund-policy" },
  openGraph: {
    title: "Refund & Cancellation Policy | Food Direct",
    description:
      "Free cancellation window, doorstep verification guarantee, and Refund Credits turnaround times on Food Direct.",
    url: "/refund-policy",
  },
};

export default function RefundPolicyPage() {
  return (
    <LegalPageShell
      title="Refund & Cancellation Policy"
      updatedAt="December 30, 2026"
    >
      <p>
        Food Direct is owned and operated by MUDUNURI PRASHANTH (Sole
        Proprietor, Udyam Registration: UDYAM-AP-20-0125704). This policy
        governs cancellations, 2-Photo + Single-Tick OTP delivery verification,
        liability assignment, and refunds for all orders placed on Food Direct.
      </p>

      <section className="space-y-2">
        <h2 className="text-base font-extrabold text-[#111827]">
          1. Free Cancellation Window (100% Full Refund)
        </h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            <strong>Before Restaurant Acceptance / Within 60 Seconds:</strong>{" "}
            Cancel for free with a 100% refund (₹0 cancellation fee) before the
            partner restaurant accepts or within 60 seconds of placing the order
            (while no delivery partner is assigned).
          </li>
          <li>
            <strong>Restaurant Timeout / Reject / Stockout:</strong> If a
            restaurant fails to confirm within <strong>3 minutes</strong> or
            marks an item unavailable, the order is automatically cancelled with
            an instant 100% refund.
          </li>
          <li>
            <strong>Payment Deducted, Order Not Confirmed:</strong> Failed or
            stuck UPI/card transactions are automatically reconciled and
            reversed without needing to email support.
          </li>
          <li>
            <strong>Delay Protection:</strong> If a rider shows no movement
            toward the restaurant for <strong>15 minutes</strong>, another
            rider is automatically reassigned. If an order is delayed past{" "}
            <strong>90 minutes</strong> due to platform/rider fault, 100%
            penalty-free cancellation and refund is unlocked.
          </li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-extrabold text-[#111827]">
          2. Post-Acceptance Cancellation Fees
        </h2>
        <p>
          Once the restaurant accepts and begins preparing your food, the exact
          cancellation fee (up to 100% of order value) is calculated and shown
          in a confirmation modal <em>before</em> you confirm cancellation:
        </p>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            Before rider assignment: base food amount protects the restaurant;
            the unused delivery fee is refunded.
          </li>
          <li>
            After rider assignment: food amount protects the restaurant and base
            delivery fee compensates the rider&apos;s travel (up to 100% fee).
          </li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-extrabold text-[#111827]">
          3. 2-Photo + Single-Tick OTP Verification Terms
        </h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            <strong>Photo 1 (Restaurant Pickup + Bill):</strong> Every rider
            captures a live-camera, GPS-stamped photo of the sealed containers
            alongside the printed restaurant bill before leaving the outlet. You
            can view it directly on your Live Order Tracking screen.
          </li>
          <li>
            <strong>Photo 2 (Doorstep Handover):</strong> Within 50 meters of
            your drop pin, the rider captures a live-camera photo of the
            unopened bag (lids stay sealed for hygiene).
          </li>
          <li>
            <strong>Single-Tick OTP Gate:</strong> Your 4-digit Delivery OTP is
            withheld server-side until you inspect your order and choose one of
            three options: (a) <strong>Confirm All Items Received</strong>, (b)
            report a missing or damaged item and receive a{" "}
            <strong>Doorstep Issue / Return OTP</strong> after the rider uploads
            Photo 3 of the opened bag and printed bill, or (c) choose{" "}
            <strong>Contactless Gate Drop (OTP Waived)</strong>.
          </li>
          <li>
            <strong>Missing-Item &amp; Spillage Claims:</strong> Once you
            select <strong>Confirm All Items Received</strong> or{" "}
            <strong>Contactless Gate Drop (OTP Waived)</strong>, missing-item,
            wrong-item, and spillage refund claims are closed.
          </li>
          <li>
            <strong>Unverified Delivery Guarantee:</strong> If an order is ever
            marked delivered without OTP verification and without a contactless
            gate-drop waiver, it is flagged Priority 1 and auto-approved for a
            100% refund.
          </li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-extrabold text-[#111827]">
          4. 2-Hour Food Quality Claim Window
        </h2>
        <p>
          Even after a clean OTP confirmation or contactless gate drop, you may
          raise a <strong>food-quality claim</strong> (stale, spoiled, or
          foreign object) within <strong>2 hours of delivery</strong> with a
          mandatory clear photo uploaded through the in-app Help button.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-extrabold text-[#111827]">
          5. Refund Destinations &amp; Turnaround Times (TAT)
        </h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            <strong>Food Direct Refund Credits (Recommended):</strong> Credited
            instantly (within <strong>5 minutes</strong>) and usable on future
            orders on Food Direct.
          </li>
          <li>
            <strong>Original Payment Source (with Bank RRN):</strong>{" "}
            <strong>2 hours</strong> for digital wallets;{" "}
            <strong>5–7 business days</strong> for UPI, debit/credit cards, and
            net banking. Every refund displays a live 4-step tracker:{" "}
            <em>Issue Logged → Approved → Initiated [RRN #] → Credited</em>.
          </li>
        </ul>
        <p className="text-xs text-[#686B78]">
          Note: New customer checkouts automatically pause{" "}
          <strong>30 minutes before support closes</strong> so no live order
          ever runs without active support coverage.
        </p>
      </section>

      <section className="space-y-3 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] p-4">
        <h2 className="text-base font-extrabold text-[#111827]">
          6. Customer Support &amp; Grievance Redressal
        </h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5 rounded-lg border border-[#EAECEF] bg-white p-3">
            <p className="text-xs font-bold text-[#686B78] uppercase">
              Primary Customer Care &amp; WhatsApp
            </p>
            <a
              href={PRIMARY_SUPPORT_TEL}
              className="flex items-center gap-1.5 text-sm font-extrabold text-[#111827]"
            >
              <Phone className="size-4 text-[#00A859]" />
              <span>{PRIMARY_SUPPORT_PHONE}</span>
            </a>
            <a
              href={buildSupportWhatsAppUrl()}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-bold text-[#008F4C] underline"
            >
              <MessageCircle className="size-3.5" />
              <span>Chat on WhatsApp</span>
            </a>
          </div>

          <div className="space-y-1.5 rounded-lg border border-[#EAECEF] bg-white p-3">
            <p className="text-xs font-bold text-[#686B78] uppercase">
              Priority Escalation &amp; Partner Desk
            </p>
            <a
              href={ESCALATION_DESK_TEL}
              className="flex items-center gap-1.5 text-sm font-extrabold text-[#111827]"
            >
              <Phone className="size-4 text-[#00A859]" />
              <span>{ESCALATION_DESK_PHONE}</span>
            </a>
            {isConfiguredEmail(SUPPORT_EMAIL) ? (
              <p className="text-xs text-[#686B78]">
                Email:{" "}
                <a
                  href={`mailto:${SUPPORT_EMAIL}`}
                  className="font-semibold text-[#008F4C] underline"
                >
                  {SUPPORT_EMAIL}
                </a>
              </p>
            ) : (
              <p className="text-xs text-[#686B78]">
                Reach us anytime via{" "}
                <Link
                  href="/contact"
                  className="font-semibold text-[#008F4C] underline"
                >
                  Contact Us
                </Link>
              </p>
            )}
          </div>
        </div>

        <div className="flex items-start gap-2 rounded-lg border border-[#EAECEF] bg-white p-3 text-xs">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-[#00A859]" />
          <div className="space-y-0.5">
            <p className="font-bold text-[#111827]">
              Grievance Officer: {GRIEVANCE_OFFICER_NAME}
            </p>
            <p className="text-[#686B78]">{GRIEVANCE_OFFICER_DESIGNATION}</p>
            {isConfiguredEmail(GRIEVANCE_OFFICER_EMAIL) && (
              <p className="text-[#686B78]">
                Email:{" "}
                <a
                  href={`mailto:${GRIEVANCE_OFFICER_EMAIL}`}
                  className="font-semibold text-[#008F4C] underline"
                >
                  {GRIEVANCE_OFFICER_EMAIL}
                </a>
              </p>
            )}
            <p className="text-[#686B78]">SLA: {GRIEVANCE_SLA_TEXT}</p>
          </div>
        </div>
      </section>
    </LegalPageShell>
  );
}
