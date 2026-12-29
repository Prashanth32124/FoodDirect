import type { Metadata } from "next";
import { isDevAuthBypassAllowed } from "@/lib/dev-session";
import { requireAuthenticatedServerUser } from "@/lib/server-auth";
import { MerchantWebApp } from "./merchant-web-app";

export const metadata: Metadata = {
  title: "Food Direct Partner — Restaurant",
};

export const dynamic = "force-dynamic";

export default async function MerchantPage() {
  const user = await requireAuthenticatedServerUser("/merchant");
  return (
    <MerchantWebApp
      devBypassEnabled={isDevAuthBypassAllowed()}
      initialUser={{
        id: user.id,
        phone: user.phone,
        email: user.email,
        full_name: user.full_name,
        role: user.role,
        driver_status: user.driver_status,
        driver_rejection_reason: user.driver_rejection_reason,
        merchant_status: user.merchant_status,
        merchant_rejection_reason: user.merchant_rejection_reason,
        admin_role: user.admin_role,
      }}
    />
  );
}
