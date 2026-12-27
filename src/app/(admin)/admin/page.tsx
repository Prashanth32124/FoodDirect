import type { Metadata } from "next";
import { AdminDashboard } from "./admin-dashboard";
import { AdminShell } from "./admin-shell";

export const metadata: Metadata = {
  title: "Admin Operations",
};

export default function AdminPage() {
  return (
    <AdminShell>
      <AdminDashboard />
    </AdminShell>
  );
}
