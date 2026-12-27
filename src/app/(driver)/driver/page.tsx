import type { Metadata } from "next";
import { isDevAuthBypassAllowed } from "@/lib/dev-session";
import { requireServerPageRole } from "@/lib/server-auth";
import { DriverWebApp } from "./driver-web-app";

export const metadata: Metadata = {
  title: "Food Direct Partner — Delivery",
};

export const dynamic = "force-dynamic";

export default async function DriverPage() {
  const user = await requireServerPageRole(["driver"], "/driver");
  return (
    <DriverWebApp
      devBypassEnabled={isDevAuthBypassAllowed()}
      initialUser={{
        id: user.id,
        phone: user.phone,
        full_name: user.full_name,
        role: user.role,
      }}
    />
  );
}
