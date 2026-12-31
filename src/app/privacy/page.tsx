import type { Metadata } from "next";
import Link from "next/link";
import { LegalPageShell } from "@/components/legal-page-shell";
import { getPaymentProvider } from "@/lib/payments/provider";
import {
  GRIEVANCE_OFFICER_DESIGNATION,
  GRIEVANCE_OFFICER_EMAIL,
  GRIEVANCE_OFFICER_NAME,
  GRIEVANCE_SLA_TEXT,
  isConfiguredEmail,
  PRIMARY_SUPPORT_PHONE,
  PRIMARY_SUPPORT_TEL,
  SUPPORT_EMAIL,
} from "@/lib/support-constants";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Privacy Policy",
  alternates: { canonical: "/privacy" },
  openGraph: {
    title: "Privacy Policy | Food Direct",
    description:
      "How Food Direct collects, protects, and deletes customer, driver, and partner data.",
    url: "/privacy",
  },
};

export default function PrivacyPolicyPage() {
  const gatewayName =
    getPaymentProvider() === "payu" ? "PayU India" : "Razorpay";

  return (
    <LegalPageShell title="Privacy Policy" updatedAt="December 30, 2026">
      <section className="space-y-2">
        <h2 className="text-base font-extrabold text-[#111827]">
          1. Information We Collect
        </h2>
        <p>
          Food Direct is owned and operated by MUDUNURI PRASHANTH (Sole
          Proprietor, Udyam Registration: UDYAM-AP-20-0125704). We collect only
          the data necessary to operate hyperlocal food ordering, order
          payments, and delivery dispatch in Vijayawada, Andhra Pradesh: your
          Google Sign-In account identity (name and email), WhatsApp-verified
          mobile phone number, delivery address, GPS coordinates (for pilot
          delivery geofencing and 80m Counter QR settlement verification), and
          order and Refund Credits ledger history.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-extrabold text-[#111827]">
          2. Payment Information
        </h2>
        <p>
          All online payments (UPI, Cards, NetBanking) are processed securely by
          our PCI-DSS compliant payment partner, {gatewayName} (and supported
          payment gateway partners). Food Direct never stores raw card numbers,
          CVVs, or UPI PINs on our servers.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-extrabold text-[#111827]">
          3. How We Use Your Data
        </h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            Authenticating your Customer, Partner Kitchen, or Rider account via
            Google Sign-In and WhatsApp phone verification.
          </li>
          <li>
            Computing server-verified pricing, GST tax invoices, and delivery
            fees.
          </li>
          <li>
            Coordinating pickup, delivery OTP verification, and instant Refund
            Credits.
          </li>
          <li>
            Preventing fraud through geofencing and cryptographic QR signing.
          </li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-extrabold text-[#111827]">
          4. Data Sharing &amp; Security
        </h2>
        <p>
          We do not sell personal data. Limited order details (items and drop
          address) are shared with the assigned partner restaurant and rider
          solely to fulfill your order. All database access is protected by
          encryption in transit (HTTPS/TLS) and Row-Level Security policies.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-extrabold text-[#111827]">
          5. Contact, Grievance Officer &amp; Deletion Requests
        </h2>
        <p>
          To request access, correction, or deletion of your account data, use
          our self-service{" "}
          <Link
            href="/delete-account"
            className="font-semibold text-[#008F4C] underline"
          >
            Account Deletion page
          </Link>
          {isConfiguredEmail(SUPPORT_EMAIL) ? (
            <>
              {" "}
              or email{" "}
              <a
                href={`mailto:${SUPPORT_EMAIL}`}
                className="font-semibold text-[#008F4C] underline"
              >
                {SUPPORT_EMAIL}
              </a>
            </>
          ) : (
            <>
              {" "}
              or reach us via our{" "}
              <Link
                href="/contact"
                className="font-semibold text-[#008F4C] underline"
              >
                Contact Us page
              </Link>{" "}
              (or call{" "}
              <a
                href={PRIMARY_SUPPORT_TEL}
                className="font-semibold text-[#008F4C] underline"
              >
                {PRIMARY_SUPPORT_PHONE}
              </a>
              )
            </>
          )}
          .
        </p>
        <p className="text-xs text-[#686B78]">
          Grievance Officer: <strong className="text-[#111827]">{GRIEVANCE_OFFICER_NAME}</strong>{" "}
          ({GRIEVANCE_OFFICER_DESIGNATION})
          {isConfiguredEmail(GRIEVANCE_OFFICER_EMAIL) && (
            <>
              {" "}
              •{" "}
              <a
                href={`mailto:${GRIEVANCE_OFFICER_EMAIL}`}
                className="font-semibold text-[#008F4C] underline"
              >
                {GRIEVANCE_OFFICER_EMAIL}
              </a>
            </>
          )}{" "}
          • {GRIEVANCE_SLA_TEXT}
        </p>
      </section>
    </LegalPageShell>
  );
}
