import Link from "next/link";
import { getAppBaseUrl } from "@/lib/payments/provider";
import { buildPayuCheckoutParams } from "@/lib/payments/payu";
import { createAdminClient } from "@/lib/supabase/admin";
import { PayuBridgeClient } from "./payu-bridge-client";

export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ txnid: string }>;
}

function InvalidPayuLink({ message }: { message: string }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-[#F4F5F7] px-4">
      <div className="w-full max-w-md space-y-3 rounded-2xl border border-[#EAECEF] bg-white p-6 text-center shadow-sm">
        <h1 className="text-lg font-extrabold text-[#111827]">
          Invalid Payment Link
        </h1>
        <p className="text-[13px] text-[#686B78]">{message}</p>
        <Link
          href="/app"
          className="inline-flex h-10 items-center justify-center rounded-xl bg-[#00A859] px-5 text-[13px] font-bold text-white hover:bg-[#008F4C]"
        >
          Back to Food Direct
        </Link>
      </div>
    </main>
  );
}

export default async function PayuHostedBridgePage({ params }: PageProps) {
  const { txnid } = await params;

  if (!txnid || !/^[A-Za-z0-9_-]{6,35}$/.test(txnid)) {
    return (
      <InvalidPayuLink message="This PayU checkout link is invalid or malformed." />
    );
  }

  const admin = createAdminClient();
  const [{ data: order }, { data: topup }] = await Promise.all([
    admin
      .from("orders")
      .select("id, order_code, customer_id, status, upi_paid_paise")
      .eq("pg_payment_session_id", txnid)
      .maybeSingle(),
    admin
      .from("wallet_topup_orders")
      .select("id, user_id, status, amount_paise")
      .eq("payment_session_id", txnid)
      .maybeSingle(),
  ]);

  if (order) {
    const orderId = String(order.id);
    const orderCode = String(order.order_code);
    const amountPaise = Number(order.upi_paid_paise);
    const alreadySettled = order.status !== "CREATED";
    const returnUrl = `/app?payment_order_id=${encodeURIComponent(orderId)}`;

    if (alreadySettled) {
      return (
        <PayuBridgeClient
          description={`Order ${orderCode}`}
          amountPaise={amountPaise}
          orderId={orderId}
          alreadySettled
          returnUrl={returnUrl}
          formParams={null}
        />
      );
    }

    const { data: customer } = await admin
      .from("users")
      .select("full_name, email, phone")
      .eq("id", String(order.customer_id))
      .maybeSingle();

    let formParams;
    try {
      formParams = buildPayuCheckoutParams({
        txnid,
        amountPaise,
        productinfo: `Food Direct Order ${orderCode}`,
        firstname: (customer?.full_name as string | null) ?? "Customer",
        email: (customer?.email as string | null) ?? null,
        phone: (customer?.phone as string | null) ?? "",
        baseUrl: getAppBaseUrl(),
        orderId,
        purpose: "order_checkout",
      });
    } catch {
      return (
        <InvalidPayuLink message="PayU checkout is not configured yet. Please return to Food Direct." />
      );
    }

    return (
      <PayuBridgeClient
        description={`Order ${orderCode}`}
        amountPaise={amountPaise}
        orderId={orderId}
        alreadySettled={false}
        returnUrl={returnUrl}
        formParams={formParams}
      />
    );
  }

  if (topup) {
    const topupId = String(topup.id);
    const amountPaise = Number(topup.amount_paise);
    const alreadySettled = topup.status === "PAID";
    const returnUrl = `/app?wallet_topup_id=${encodeURIComponent(topupId)}`;

    if (alreadySettled) {
      return (
        <PayuBridgeClient
          description="Food Direct Wallet Top-Up"
          amountPaise={amountPaise}
          topupOrderId={topupId}
          alreadySettled
          returnUrl={returnUrl}
          formParams={null}
        />
      );
    }

    const { data: customer } = await admin
      .from("users")
      .select("full_name, email, phone")
      .eq("id", String(topup.user_id))
      .maybeSingle();

    let formParams;
    try {
      formParams = buildPayuCheckoutParams({
        txnid,
        amountPaise,
        productinfo: `Food Direct Top-Up ${topupId.slice(0, 14)}`,
        firstname: (customer?.full_name as string | null) ?? "Customer",
        email: (customer?.email as string | null) ?? null,
        phone: (customer?.phone as string | null) ?? "",
        baseUrl: getAppBaseUrl(),
        orderId: topupId,
        purpose: "wallet_topup",
      });
    } catch {
      return (
        <InvalidPayuLink message="PayU checkout is not configured yet. Please return to Food Direct." />
      );
    }

    return (
      <PayuBridgeClient
        description="Food Direct Wallet Top-Up"
        amountPaise={amountPaise}
        topupOrderId={topupId}
        alreadySettled={false}
        returnUrl={returnUrl}
        formParams={formParams}
      />
    );
  }

  return (
    <InvalidPayuLink message="Payment session not found. Please return to Food Direct and retry your checkout." />
  );
}
