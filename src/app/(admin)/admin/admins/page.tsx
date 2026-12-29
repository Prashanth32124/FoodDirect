import type { Metadata } from "next";
import { ShieldAlert } from "lucide-react";
import { requireServerPageRole } from "@/lib/server-auth";
import { AdminShell } from "../admin-shell";
import { AdminsClient } from "./admins-client";

export const metadata: Metadata = {
  title: "Manage Admins",
};

export const dynamic = "force-dynamic";

export default async function AdminManageAdminsPage() {
  const user = await requireServerPageRole(["admin"], "/admin/admins");

  return (
    <AdminShell initialAdminRole={user.admin_role}>
      {user.admin_role === "SUPER_ADMIN" ? (
        <AdminsClient />
      ) : (
        <div className="mx-auto max-w-lg rounded-2xl border border-[#EAECEF] bg-white p-8 text-center">
          <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-full bg-red-50 text-[#D32F2F]">
            <ShieldAlert className="size-6" />
          </div>
          <h1 className="text-xl font-extrabold text-[#111827]">
            Super Admin Access Required
          </h1>
          <p className="mt-2 text-[13px] text-[#686B78]">
            Only the Super Admin can add or remove Admins. Your account can
            review partner applications, live orders, and finance queues.
          </p>
        </div>
      )}
    </AdminShell>
  );
}
