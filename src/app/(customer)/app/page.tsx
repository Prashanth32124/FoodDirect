import type { Metadata } from "next";
import { CustomerFooter } from "@/components/customer/CustomerFooter";
import { getWalletSummaryForUser } from "@/lib/auth";
import {
  getPaymentMode,
  isMockPaymentCompleteAllowed,
} from "@/lib/payments/provider";
import { getServerSessionUser } from "@/lib/server-auth";
import { CustomerWebApp } from "./customer-web-app";

export const metadata: Metadata = {
  title: "Order Food at Exact Menu Prices",
};

export const dynamic = "force-dynamic";

export default async function CustomerPage() {
  const user = await getServerSessionUser();
  const initialMe = user
    ? {
        user: {
          id: user.id,
          phone: user.phone,
          full_name: user.full_name,
          role: user.role,
          phone_verified: user.phone_verified,
        },
        wallet: await getWalletSummaryForUser(user.id),
      }
    : null;

  return (
    <div className="flex min-h-dvh flex-col bg-white">
      <div className="flex-1">
        <CustomerWebApp
          mockModeEnabled={isMockPaymentCompleteAllowed()}
          paymentMode={getPaymentMode()}
          initialMe={initialMe}
        />
      </div>
      <CustomerFooter />
    </div>
  );
}
