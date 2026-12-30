"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CheckCircle2, Loader2, ShieldCheck } from "lucide-react";
import { formatINR } from "@/lib/money";
import { openAndVerifyRazorpayCheckout } from "@/lib/razorpay-checkout";

export function RazorpayBridgeClient({
  keyId,
  razorpayOrderId,
  amountPaise,
  description,
  orderId,
  topupOrderId,
  alreadySettled,
  returnUrl,
}: {
  keyId: string;
  razorpayOrderId: string;
  amountPaise: number;
  description: string;
  orderId?: string;
  topupOrderId?: string;
  alreadySettled: boolean;
  returnUrl: string;
}) {
  const [status, setStatus] = useState<
    "ready" | "opening" | "verified" | "dismissed" | "failed"
  >(alreadySettled ? "verified" : "ready");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const autoLaunchedRef = useRef(false);

  const launch = useCallback(async () => {
    setStatus("opening");
    setErrorMsg(null);
    setNoticeMsg(null);
    const outcome = await openAndVerifyRazorpayCheckout({
      keyId,
      razorpayOrderId,
      amountPaise,
      description,
      orderId,
      topupOrderId,
    });
    if (outcome.status === "verified") {
      setStatus("verified");
      window.setTimeout(() => {
        window.location.href = returnUrl;
      }, 900);
    } else if (outcome.status === "dismissed") {
      setStatus("dismissed");
      setNoticeMsg(
        "Payment was cancelled. Retry below or return to Food Direct."
      );
    } else {
      setStatus("failed");
      setErrorMsg(outcome.error);
    }
  }, [
    amountPaise,
    description,
    keyId,
    orderId,
    razorpayOrderId,
    returnUrl,
    topupOrderId,
  ]);

  async function handleCancelAndReturn() {
    if (cancelling) return;
    if (orderId && !alreadySettled && status !== "verified") {
      setCancelling(true);
      setErrorMsg(null);
      try {
        const res = await fetch(
          `/api/orders/${encodeURIComponent(orderId)}/cancel`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ unpaid_only: true }),
          }
        );
        const json = (await res.json().catch(() => ({}))) as {
          code?: string;
        };
        if (res.status === 409 && json.code === "ORDER_ALREADY_PAID") {
          setNoticeMsg(
            "Your payment was already confirmed — opening your order..."
          );
          setStatus("verified");
          window.setTimeout(() => {
            window.location.href = returnUrl;
          }, 700);
          return;
        }
      } catch {
        // Navigate back even if network hiccups; lazy expiry cleans up stale CREATED orders
      } finally {
        setCancelling(false);
      }
    }
    window.location.href = "/app";
  }

  useEffect(() => {
    if (alreadySettled || autoLaunchedRef.current) return;
    autoLaunchedRef.current = true;
    void launch();
  }, [alreadySettled, launch]);

  return (
    <main className="flex min-h-dvh items-center justify-center bg-[#F4F5F7] px-4">
      <div className="w-full max-w-md space-y-4 rounded-3xl border border-[#EAECEF] bg-white p-6 text-center shadow-sm">
        <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-[#00A859]/10 text-[#00A859]">
          {status === "verified" ? (
            <CheckCircle2 className="size-6" />
          ) : status === "opening" ? (
            <Loader2 className="size-6 animate-spin" />
          ) : (
            <ShieldCheck className="size-6" />
          )}
        </div>

        <div>
          <h1 className="text-lg font-extrabold text-[#111827]">
            {status === "verified"
              ? "Payment Verified!"
              : "Food Direct Secure Checkout"}
          </h1>
          <p className="mt-1 text-[13px] text-[#686B78]">{description}</p>
          <p className="mt-2 text-2xl font-extrabold text-[#111827] tabular-nums">
            {formatINR(amountPaise)}
          </p>
        </div>

        {noticeMsg && (
          <p className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[12px] font-medium text-amber-900">
            {noticeMsg}
          </p>
        )}

        {errorMsg && (
          <p className="rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-3 py-2 text-[12px] font-medium text-[#D32F2F]">
            {errorMsg}
          </p>
        )}

        {status === "verified" ? (
          <div className="space-y-2">
            <p className="text-[12px] font-semibold text-[#008F4C]">
              Confirmed with Razorpay. You can return to the Food Direct app.
            </p>
            <Link
              href={returnUrl}
              className="inline-flex h-11 w-full items-center justify-center rounded-xl bg-[#00A859] text-[13px] font-extrabold text-white"
            >
              Continue to Food Direct
            </Link>
          </div>
        ) : (
          <div className="space-y-2">
            <button
              type="button"
              disabled={status === "opening" || cancelling}
              onClick={() => void launch()}
              className="h-11 w-full rounded-xl bg-[#00A859] text-[13px] font-extrabold text-white hover:bg-[#008F4C] disabled:opacity-50"
            >
              {status === "opening"
                ? "Opening Razorpay..."
                : `Pay ${formatINR(amountPaise)} via Razorpay`}
            </button>
            <button
              type="button"
              disabled={status === "opening" || cancelling}
              onClick={() => void handleCancelAndReturn()}
              className="inline-flex h-10 w-full items-center justify-center rounded-xl border border-[#EAECEF] text-[12px] font-bold text-[#686B78] hover:bg-[#F4F5F7] disabled:opacity-50"
            >
              {cancelling ? "Returning..." : "Cancel & Return"}
            </button>
          </div>
        )}
      </div>
    </main>
  );
}
