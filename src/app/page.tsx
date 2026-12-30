import type { Metadata } from "next";
import { CustomerFooter } from "@/components/customer/CustomerFooter";
import { CustomerWebApp } from "@/app/(customer)/app/customer-web-app";
import { getWalletSummaryForUser } from "@/lib/auth";
import {
  getPaymentMode,
  isMockPaymentCompleteAllowed,
} from "@/lib/payments/provider";
import { getServerSessionUser } from "@/lib/server-auth";

export const metadata: Metadata = {
  title: "Order Food at Exact Menu Prices",
  alternates: { canonical: "/" },
  openGraph: {
    title: "Food Direct — Order Food at Exact Menu Prices",
    description:
      "Zero-commission direct food delivery in Vijayawada at exact dine-in menu prices.",
    url: "/",
  },
};

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const user = await getServerSessionUser();
  const initialMe = user
    ? {
        user: {
          id: user.id,
          phone: user.phone,
          email: user.email,
          full_name: user.full_name,
          role: user.role,
          phone_verified: user.phone_verified,
          can_use_customer: true as const,
          driver_status: user.driver_status,
          driver_rejection_reason: user.driver_rejection_reason,
          merchant_status: user.merchant_status,
          merchant_rejection_reason: user.merchant_rejection_reason,
          admin_role: user.admin_role,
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
