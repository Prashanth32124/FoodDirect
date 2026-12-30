import type { Metadata } from "next";
import { AdminShell } from "../admin-shell";
import { SupportClient } from "./support-client";

export const metadata: Metadata = {
  title: "Support & Disputes",
};

export default function AdminSupportPage() {
  return (
    <AdminShell>
      <SupportClient />
    </AdminShell>
  );
}
