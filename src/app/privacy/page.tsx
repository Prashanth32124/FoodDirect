import type { Metadata } from "next";
import Link from "next/link";
import { LegalPageShell } from "@/components/legal-page-shell";

export const metadata: Metadata = {
  title: "Privacy Policy",
};

export default function PrivacyPolicyPage() {
  return (
    <LegalPageShell title="Privacy Policy" updatedAt="December 26, 2026">
      <section className="space-y-2">
        <h2 className="text-base font-bold text-primary">1. Information We Collect</h2>
        <p>
          Food Direct is owned and operated by MUDUNURI PRASHANTH (Sole
          Proprietor, Udyam Registration: UDYAM-AP-20-0125704). We collect only
          the data necessary to operate hyperlocal food ordering, order
          payments, and delivery dispatch in Vijayawada, Andhra Pradesh: your
          verified mobile phone number (for OTP sign-in), name, delivery
          address, GPS coordinates (for 2.5 km pilot geofencing and 80m Counter
          QR settlement verification), and order and refund credit ledger
          history.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-primary">2. Payment Information</h2>
        <p>
          All online payments (UPI, Cards, NetBanking) are processed securely by
          our PCI-DSS compliant payment partner, Instamojo (and supported
          gateway partners). Food Direct never stores raw card numbers, CVVs,
          or UPI PINs on our servers.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-primary">3. How We Use Your Data</h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>Authenticating your Customer, Partner Kitchen, or Rider account.</li>
          <li>Computing server-verified pricing, GST tax invoices, and delivery fees.</li>
          <li>Coordinating pickup, delivery OTP verification, and instant refunds.</li>
          <li>Preventing fraud through geofencing and cryptographic QR signing.</li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-primary">4. Data Sharing &amp; Security</h2>
        <p>
          We do not sell personal data. Limited order details (items and drop
          address) are shared with the assigned partner restaurant and rider
          solely to fulfill your order. All database access is protected by
          encryption in transit (HTTPS/TLS) and Row-Level Security policies.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-primary">5. Contact &amp; Deletion Requests</h2>
        <p>
          To request access, correction, or deletion of your account data, use
          our self-service{" "}
          <Link
            href="/delete-account"
            className="font-semibold text-accent underline"
          >
            Account Deletion page
          </Link>{" "}
          or email{" "}
          <a
            href="mailto:support@fooddirect.in"
            className="font-semibold text-accent underline"
          >
            support@fooddirect.in
          </a>
          .
        </p>
      </section>
    </LegalPageShell>
  );
}
