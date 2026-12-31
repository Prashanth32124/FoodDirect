"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CheckCircle2, Loader2, ShieldCheck } from "lucide-react";
import { formatINR } from "@/lib/money";

export interface PublicPayuFormParams {
  actionUrl: string;
  mode: "live" | "test";
  key: string;
  txnid: string;
  amount: string;
  productinfo: string;
  firstname: string;
  email: string;
  phone: string;
  surl: string;
  furl: string;
  udf1: string;
  udf2: string;
  udf3: string;
  udf4: string;
  udf5: string;
  hash: string;
}

export function PayuBridgeClient({
  description,
  amountPaise,
  orderId,
  topupOrderId,
  alreadySettled,
  returnUrl,
  formParams,
}: {
  description: string;
  amountPaise: number;
  orderId?: string;
  topupOrderId?: string;
  alreadySettled: boolean;
  returnUrl: string;
  formParams: PublicPayuFormParams | null;
}) {
  const formRef = useRef<HTMLFormElement | null>(null);
  const autoSubmittedRef = useRef(false);
  const [submitting, setSubmitting] = useState(
    Boolean(!alreadySettled && formParams)
  );
  const [cancelling, setCancelling] = useState(false);
  const [settled, setSettled] = useState(alreadySettled);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (alreadySettled || !formParams || autoSubmittedRef.current) return;
    autoSubmittedRef.current = true;
    const timer = window.setTimeout(() => {
      formRef.current?.submit();
    }, 350);
    return () => window.clearTimeout(timer);
  }, [alreadySettled, formParams]);

  function handleManualSubmit() {
    if (!formRef.current || submitting || cancelling) return;
    setErrorMsg(null);
    setNoticeMsg(null);
    setSubmitting(true);
    formRef.current.submit();
  }

  async function handleCancelAndReturn() {
    if (cancelling) return;
    if (orderId && !settled) {
      setCancelling(true);
      setSubmitting(false);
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
          setSettled(true);
          window.setTimeout(() => {
            window.location.href = returnUrl;
          }, 700);
          return;
        }
      } catch {
        setErrorMsg("Returning to Food Direct...");
      } finally {
        setCancelling(false);
      }
    }
    window.location.href = topupOrderId ? "/app?tab=wallet" : "/app";
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-[#F4F5F7] px-4">
      <div className="w-full max-w-md space-y-4 rounded-3xl border border-[#EAECEF] bg-white p-6 text-center shadow-sm">
        <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-[#00A859]/10 text-[#00A859]">
          {settled ? (
            <CheckCircle2 className="size-6" />
          ) : submitting ? (
            <Loader2 className="size-6 animate-spin" />
          ) : (
            <ShieldCheck className="size-6" />
          )}
        </div>

        <div>
          <h1 className="text-lg font-extrabold text-[#111827]">
            {settled ? "Payment Verified!" : "Redirecting to PayU India"}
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

        {settled ? (
          <div className="space-y-2">
            <p className="text-[12px] font-semibold text-[#008F4C]">
              Confirmed with PayU India. You can return to the Food Direct app.
            </p>
            <Link
              href={returnUrl}
              className="inline-flex h-11 w-full items-center justify-center rounded-xl bg-[#00A859] text-[13px] font-extrabold text-white hover:bg-[#008F4C]"
            >
              Continue to Food Direct
            </Link>
          </div>
        ) : formParams ? (
          <>
            <form
              ref={formRef}
              method="POST"
              action={formParams.actionUrl}
              className="hidden"
            >
              <input type="hidden" name="key" value={formParams.key} />
              <input type="hidden" name="txnid" value={formParams.txnid} />
              <input type="hidden" name="amount" value={formParams.amount} />
              <input
                type="hidden"
                name="productinfo"
                value={formParams.productinfo}
              />
              <input
                type="hidden"
                name="firstname"
                value={formParams.firstname}
              />
              <input type="hidden" name="email" value={formParams.email} />
              <input type="hidden" name="phone" value={formParams.phone} />
              <input type="hidden" name="surl" value={formParams.surl} />
              <input type="hidden" name="furl" value={formParams.furl} />
              <input type="hidden" name="udf1" value={formParams.udf1} />
              <input type="hidden" name="udf2" value={formParams.udf2} />
              <input type="hidden" name="udf3" value={formParams.udf3} />
              <input type="hidden" name="udf4" value={formParams.udf4} />
              <input type="hidden" name="udf5" value={formParams.udf5} />
              <input type="hidden" name="hash" value={formParams.hash} />
            </form>

            <div className="space-y-2">
              <p className="text-[12px] text-[#686B78]">
                {submitting
                  ? "Opening secure PayU India Hosted Checkout..."
                  : "Click below if you were not redirected automatically."}
              </p>
              <button
                type="button"
                disabled={cancelling}
                onClick={handleManualSubmit}
                className="h-11 w-full rounded-xl bg-[#00A859] text-[13px] font-extrabold text-white hover:bg-[#008F4C] disabled:opacity-50"
              >
                {`Pay ${formatINR(amountPaise)} via PayU`}
              </button>
              <button
                type="button"
                disabled={cancelling}
                onClick={() => void handleCancelAndReturn()}
                className="inline-flex h-10 w-full items-center justify-center rounded-xl border border-[#EAECEF] text-[12px] font-bold text-[#686B78] hover:bg-[#F4F5F7] disabled:opacity-50"
              >
                {cancelling ? "Returning..." : "Cancel & Return"}
              </button>
            </div>
          </>
        ) : null}
      </div>
    </main>
  );
}
