import type { Metadata } from "next";
import { AdminShell } from "../admin-shell";
import { ApprovalsClient } from "./approvals-client";

export const metadata: Metadata = {
  title: "Partner Approvals",
};

export default function AdminApprovalsPage() {
  return (
    <AdminShell>
      <ApprovalsClient />
    </AdminShell>
  );
}
