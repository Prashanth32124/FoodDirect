import type { Metadata } from "next";
import { LegalPageShell } from "@/components/legal-page-shell";

export const metadata: Metadata = {
  title: "Terms & Conditions",
  alternates: { canonical: "/terms" },
  openGraph: {
    title: "Terms & Conditions | Food Direct",
    description:
      "Terms governing orders, pricing, taxes, Refund Credits, and delivery OTP verification on Food Direct.",
    url: "/terms",
  },
};

export default function TermsPage() {
  return (
    <LegalPageShell title="Terms & Conditions" updatedAt="December 30, 2026">
      <section className="space-y-2">
        <h2 className="text-base font-extrabold text-[#111827]">
          1. Platform Overview
        </h2>
        <p>
          Food Direct is owned and operated by MUDUNURI PRASHANTH (Sole
          Proprietor, Udyam Registration: UDYAM-AP-20-0125704). Food Direct
          operates a zero-commission hyperlocal food ordering and delivery
          platform in Vijayawada, Andhra Pradesh, connecting customers, local
          partner restaurants, and independent delivery partners.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-extrabold text-[#111827]">
          2. Pricing &amp; Taxes
        </h2>
        <p>
          Customer-facing menu prices and delivery fees are computed exclusively
          on our servers in integer paise and displayed inclusive of applicable
          5% GST under Section 9(5) of the CGST/APGST Act. Tax Invoices with
          full CGST (2.5%) / SGST (2.5%) breakup are provided for every completed
          order.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-extrabold text-[#111827]">
          3. Instant Order Refunds &amp; Refund Credits
        </h2>
        <p>
          Orders are paid per transaction via UPI, card, or net banking. When a
          cancellation or stock-out refund is issued, the eligible amount is
          credited instantly as Food Direct Refund Credits and may be applied
          automatically toward future food and delivery orders on Food Direct.
          Every credit movement is recorded immutably in a double-entry ledger.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-extrabold text-[#111827]">
          4. Delivery OTP &amp; Settlement
        </h2>
        <p>
          Customers must share the 4-digit Delivery OTP with the rider upon
          receiving their order. Riders verify pickup at partner kitchens via
          signed Counter QR verification within 80 meters GPS proximity, and
          kitchen settlements are tracked transparently in our ledger (with UTR
          recorded on payout).
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-extrabold text-[#111827]">
          5. Governing Law
        </h2>
        <p>
          These terms are governed by the laws of India, with exclusive
          jurisdiction of the courts in Vijayawada, Andhra Pradesh.
        </p>
      </section>
    </LegalPageShell>
  );
}
