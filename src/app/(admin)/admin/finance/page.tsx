import type { Metadata } from "next";
import { AdminShell } from "../admin-shell";
import { FinanceClient } from "./finance-client";

export const metadata: Metadata = {
  title: "Finance & Payout Reconciliation",
};

export default function AdminFinancePage() {
  return (
    <AdminShell>
      <FinanceClient />
    </AdminShell>
  );
}
