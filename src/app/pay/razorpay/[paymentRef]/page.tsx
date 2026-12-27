import Link from "next/link";
import { createAdminClient } from "@/lib/supabase/admin";
import { RazorpayBridgeClient } from "./razorpay-bridge-client";

export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ paymentRef: string }>;
}

export default async function RazorpayHostedBridgePage({ params }: PageProps) {
  const { paymentRef } = await params;
  const keyId =
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID?.trim() ||
    process.env.RAZORPAY_KEY_ID?.trim() ||
    "";

  if (!paymentRef || !/^order_[A-Za-z0-9]+$/.test(paymentRef) || !keyId) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-[#F4F5F7] px-4">
        <div className="w-full max-w-md space-y-3 rounded-2xl border border-[#EAECEF] bg-white p-6 text-center">
          <h1 className="text-lg font-extrabold text-[#111827]">
            Invalid Payment Link
          </h1>
          <p className="text-[13px] text-[#686B78]">
            This Razorpay checkout link is invalid or expired.
          </p>
          <Link
            href="/app"
            className="inline-flex h-10 items-center justify-center rounded-xl bg-[#00A859] px-5 text-[13px] font-bold text-white"
          >
            Back to Food Direct
          </Link>
        </div>
      </main>
    );
  }

  const admin = createAdminClient();
  const [{ data: order }, { data: topup }] = await Promise.all([
    admin
      .from("orders")
      .select("id, order_code, status, upi_paid_paise")
      .eq("pg_payment_session_id", paymentRef)
      .maybeSingle(),
    admin
      .from("wallet_topup_orders")
      .select("id, status, amount_paise")
      .eq("payment_session_id", paymentRef)
      .maybeSingle(),
  ]);

  if (order) {
    return (
      <RazorpayBridgeClient
        keyId={keyId}
        razorpayOrderId={paymentRef}
        amountPaise={Number(order.upi_paid_paise)}
        description={`Order ${order.order_code as string}`}
        orderId={order.id as string}
        alreadySettled={order.status !== "CREATED"}
        returnUrl={`/app?payment_order_id=${encodeURIComponent(order.id as string)}`}
      />
    );
  }

  if (topup) {
    return (
      <RazorpayBridgeClient
        keyId={keyId}
        razorpayOrderId={paymentRef}
        amountPaise={Number(topup.amount_paise)}
        description="Food Direct Wallet Top-Up"
        topupOrderId={topup.id as string}
        alreadySettled={topup.status === "PAID"}
        returnUrl={`/app?wallet_topup_id=${encodeURIComponent(topup.id as string)}`}
      />
    );
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-[#F4F5F7] px-4">
      <div className="w-full max-w-md space-y-3 rounded-2xl border border-[#EAECEF] bg-white p-6 text-center">
        <h1 className="text-lg font-extrabold text-[#111827]">
          Payment Session Not Found
        </h1>
        <p className="text-[13px] text-[#686B78]">
          Please return to Food Direct and retry your checkout.
        </p>
        <Link
          href="/app"
          className="inline-flex h-10 items-center justify-center rounded-xl bg-[#00A859] px-5 text-[13px] font-bold text-white"
        >
          Back to Food Direct
        </Link>
      </div>
    </main>
  );
}
