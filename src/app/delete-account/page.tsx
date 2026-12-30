import type { Metadata } from "next";
import Link from "next/link";
import { LegalPageShell } from "@/components/legal-page-shell";
import {
  GRIEVANCE_OFFICER_EMAIL,
  isConfiguredEmail,
  PRIMARY_SUPPORT_PHONE,
  PRIMARY_SUPPORT_TEL,
  SUPPORT_EMAIL,
} from "@/lib/support-constants";
import { DeleteAccountClient } from "./delete-account-client";

export const metadata: Metadata = {
  title: "Delete Account",
  alternates: { canonical: "/delete-account" },
  openGraph: {
    title: "Delete Account | Food Direct",
    description:
      "Permanently delete your Food Direct account and personal data online or inside the app.",
    url: "/delete-account",
  },
};

export default function DeleteAccountPage() {
  const hasSupportEmail = isConfiguredEmail(SUPPORT_EMAIL);
  const hasGrievanceEmail = isConfiguredEmail(GRIEVANCE_OFFICER_EMAIL);
  const showSeparateGrievanceEmail =
    hasGrievanceEmail && GRIEVANCE_OFFICER_EMAIL !== SUPPORT_EMAIL;

  return (
    <LegalPageShell
      title="Delete Your Food Direct Account"
      updatedAt="December 30, 2026"
    >
      <p>
        Food Direct (owned and operated by MUDUNURI PRASHANTH, Vijayawada,
        Andhra Pradesh) lets you permanently delete your account and personal
        information at any time—directly inside the Android app, online below,
        or by email if you have uninstalled the app.
      </p>

      <section className="space-y-2">
        <h2 className="text-base font-extrabold text-[#111827]">
          1. Delete Online Now
        </h2>
        <DeleteAccountClient />
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-extrabold text-[#111827]">
          2. Delete Inside the Food Direct App
        </h2>
        <ol className="list-decimal space-y-1 pl-5">
          <li>Open the Food Direct app and sign in to your account.</li>
          <li>
            Tap your <strong>Account / Profile</strong> icon in the top-right
            header.
          </li>
          <li>
            Select <strong>Delete Account</strong>, read the confirmation
            summary, tick the confirmation checkbox, and tap{" "}
            <strong>Delete Account Permanently</strong>.
          </li>
        </ol>
        <p className="text-xs text-[#686B78]">
          Note: If you have an active order in progress or a pending Refund
          Credits hold on an open checkout, please wait for it to finish or
          cancel it before deleting your account.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-extrabold text-[#111827]">
          3. Request Deletion by Email (Uninstalled App)
        </h2>
        <p>
          If you have uninstalled Food Direct or cannot sign in,{" "}
          {hasSupportEmail ? (
            <>
              email{" "}
              <a
                href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(
                  "Food Direct Account Deletion Request"
                )}`}
                className="font-semibold text-[#008F4C] underline"
              >
                {SUPPORT_EMAIL}
              </a>
              {showSeparateGrievanceEmail && (
                <>
                  {" "}
                  (or our Grievance Officer at{" "}
                  <a
                    href={`mailto:${GRIEVANCE_OFFICER_EMAIL}?subject=${encodeURIComponent(
                      "Food Direct Account Deletion Request"
                    )}`}
                    className="font-semibold text-[#008F4C] underline"
                  >
                    {GRIEVANCE_OFFICER_EMAIL}
                  </a>
                  )
                </>
              )}{" "}
              from your registered email address or include your registered
              phone number with subject{" "}
              <strong>&ldquo;Food Direct Account Deletion Request&rdquo;</strong>
              .
            </>
          ) : (
            <>
              contact our support desk via{" "}
              <Link
                href="/contact"
                className="font-semibold text-[#008F4C] underline"
              >
                Contact Us
              </Link>{" "}
              or call{" "}
              <a
                href={PRIMARY_SUPPORT_TEL}
                className="font-semibold text-[#008F4C] underline"
              >
                {PRIMARY_SUPPORT_PHONE}
              </a>{" "}
              with your registered phone number or email address.
            </>
          )}
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-extrabold text-[#111827]">
          4. What Data Is Deleted vs. Retained &amp; Timeline
        </h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            <strong>Deleted Immediately (Self-Service):</strong> Your login
            credentials (Google / Supabase Auth account), display name, verified
            phone number, WhatsApp verification challenges, push notification
            tokens, and live driver GPS coordinates.
          </li>
          <li>
            <strong>Retained (Anonymized):</strong> Completed order records,
            Section 9(5) GST tax invoices, refund tickets, and double-entry
            refund credit ledger entries are linked to an anonymized placeholder
            (<code>Deleted User</code>) and retained solely as required under
            applicable Indian tax, accounting, and legal compliance laws.
          </li>
          <li>
            <strong>Timeline:</strong> Self-service deletions take effect{" "}
            <strong>immediately</strong>. Email deletion requests are verified
            and completed within <strong>7 business days</strong>.
          </li>
        </ul>
      </section>
    </LegalPageShell>
  );
}
