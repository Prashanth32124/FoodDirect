import type { Metadata } from "next";
import { isDevAuthBypassAllowed } from "@/lib/dev-session";
import { requireServerPageRole } from "@/lib/server-auth";
import { MerchantWebApp } from "./merchant-web-app";

export const metadata: Metadata = {
  title: "Food Direct Partner — Restaurant",
};

export const dynamic = "force-dynamic";

export default async function MerchantPage() {
  const user = await requireServerPageRole(["merchant"], "/merchant");
  return (
    <MerchantWebApp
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
