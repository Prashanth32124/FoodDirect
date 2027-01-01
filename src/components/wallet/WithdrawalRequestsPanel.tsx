"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowDownLeft, CheckCircle2, ChevronDown, ChevronUp, Loader2, RefreshCw, XCircle } from "lucide-react";
import { RefundProgressStepper } from "@/components/wallet/RefundProgressStepper";
import { formatINR, rupeesToPaise } from "@/lib/money";
import {
  BANK_ACCOUNT_REGEX,
  formatWithdrawalStatusLabel,
  formatWithdrawalTypeLabel,
  IFSC_REGEX,
  isManualPaidSourceRefund,
  UPI_VPA_REGEX,
  type SanitizedWithdrawalRow,
} from "@/lib/withdrawals";

interface EligibleRefundOrder {
  order_id: string;
  order_code: string;
  status: string;
  max_refund_paise: number;
  has_online_payment_ref: boolean;
  created_at: string;
}

interface CancelledOrderRefundOption {
  order_id: string;
  order_code: string;
  status: string;
  cancel_stage: string | null;
  created_at: string;
  total_paise: number;
  wallet_used_paise: number;
  paid_online_paise: number;
  already_committed_paise: number;
  remaining_refundable_paise: number;
  eligible: boolean;
  ineligible_reason: string | null;
  active_withdrawal_id: string | null;
  latest_withdrawal_status: SanitizedWithdrawalRow["status"] | null;
  latest_payu_request_id: string | null;
}

interface WithdrawalsApiResponse {
  withdrawals: SanitizedWithdrawalRow[];
  min_driver_payout_paise: number;
  can_withdraw_driver_earnings: boolean;
  cached_balance_paise: number;
  held_balance_paise: number;
  eligible_refund_orders: EligibleRefundOrder[];
  cancelled_orders_refund_options?: CancelledOrderRefundOption[];
}

function statusBadgeClass(
  status: SanitizedWithdrawalRow["status"],
  isManualPaid?: boolean
): string {
  if (isManualPaid) return "border border-sky-200 bg-sky-50 text-sky-800";
  if (status === "PAID") return "bg-[#00A859]/10 text-[#008F4C]";
  if (status === "FAILED" || status === "REJECTED" || status === "CANCELLED") {
    return "bg-[#D32F2F]/10 text-[#D32F2F]";
  }
  return "bg-amber-100 text-amber-800";
}

export function WithdrawalRequestsPanel({
  mode,
  onMutated,
}: {
  mode: "customer" | "driver";
  onMutated?: () => void;
}) {
  const [data, setData] = useState<WithdrawalsApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [expandedSteppers, setExpandedSteppers] = useState<Record<string, boolean>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Driver payout form
  const [payoutMethod, setPayoutMethod] = useState<"upi" | "bank_transfer">("bank_transfer");
  const [amountRupees, setAmountRupees] = useState("");
  const [upiId, setUpiId] = useState("");
  const [holderName, setHolderName] = useState("");
  const [bankAccount, setBankAccount] = useState("");
  const [confirmBankAccount, setConfirmBankAccount] = useState("");
  const [ifscCode, setIfscCode] = useState("");

  // Customer per-order refund choices (allows concurrent refunds across different orders)
  const [expandedRefundOrderId, setExpandedRefundOrderId] = useState<string | null>(null);
  const [orderRefundAmounts, setOrderRefundAmounts] = useState<Record<string, string>>({});
  const [submittingOrderId, setSubmittingOrderId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/wallet/withdrawals", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as WithdrawalsApiResponse;
      setData(json);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const hasActiveDriverWithdrawal = (data?.withdrawals ?? []).some(
    (w) =>
      w.request_type !== "order_source_refund" &&
      (w.status === "PENDING" ||
        w.status === "APPROVED_PROCESSING" ||
        w.status === "PROCESSING_PAYU")
  );

  async function submitDriverWithdrawal() {
    setErr(null);
    setMsg(null);
    let amountPaise = 0;
    try {
      amountPaise = rupeesToPaise(amountRupees.trim());
    } catch {
      setErr("Enter a valid withdrawal amount in ₹ (e.g. 100 or 250.50).");
      return;
    }

    if (amountPaise < minPayout) {
      setErr(`Minimum driver withdrawal is ${formatINR(minPayout)}.`);
      return;
    }

    const cleanUpi = upiId.trim();
    const cleanHolder = holderName.trim();
    const cleanAcct = bankAccount.replace(/\D/g, "");
    const cleanConfirmAcct = confirmBankAccount.replace(/\D/g, "");
    const cleanIfsc = ifscCode.trim().toUpperCase();

    if (payoutMethod === "bank_transfer") {
      if (cleanHolder.length < 2) {
        setErr("Account holder name is required.");
        return;
      }
      if (!BANK_ACCOUNT_REGEX.test(cleanAcct)) {
        setErr("Bank account number must be 9 to 18 digits.");
        return;
      }
      if (cleanAcct !== cleanConfirmAcct) {
        setErr("Bank account numbers do not match.");
        return;
      }
      if (!IFSC_REGEX.test(cleanIfsc)) {
        setErr("Enter a valid 11-character Indian IFSC code (e.g. HDFC0001234).");
        return;
      }
    } else if (!UPI_VPA_REGEX.test(cleanUpi)) {
      setErr("Please enter a valid UPI ID (e.g. name@okaxis).");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/wallet/withdrawals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role_context: "driver",
          request_type: "driver_payout",
          amount_paise: amountPaise,
          payout_method: payoutMethod,
          upi_id: payoutMethod === "upi" ? cleanUpi : null,
          account_holder_name:
            payoutMethod === "bank_transfer" ? cleanHolder : null,
          bank_account_number:
            payoutMethod === "bank_transfer" ? cleanAcct : null,
          ifsc_code:
            payoutMethod === "bank_transfer" ? cleanIfsc : null,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setErr(json.error ?? "Could not submit withdrawal request.");
        return;
      }
      setMsg("Withdrawal request submitted. Amount is held until paid.");
      setAmountRupees("");
      setUpiId("");
      setHolderName("");
      setBankAccount("");
      setConfirmBankAccount("");
      setIfscCode("");
      await load();
      onMutated?.();
    } finally {
      setSubmitting(false);
    }
  }

  async function submitSourceRefund(order: {
    order_id: string;
    order_code: string;
    remaining_refundable_paise: number;
  }) {
    const maxAllowed = Math.min(
      order.remaining_refundable_paise,
      data?.cached_balance_paise ?? 0
    );
    if (maxAllowed <= 0) {
      setErr("No available refund credits to transfer back to source.");
      return;
    }

    const rawAmount = (orderRefundAmounts[order.order_id] ?? "").trim();
    let requestedPaise = maxAllowed;
    if (rawAmount) {
      try {
        requestedPaise = rupeesToPaise(rawAmount);
      } catch {
        setErr("Enter a valid refund amount in ₹ (e.g. 57.75).");
        return;
      }
    }
    if (requestedPaise <= 0 || requestedPaise > maxAllowed) {
      setErr(
        `Refund amount must be between ₹1.00 and ${formatINR(maxAllowed)} for ${order.order_code}.`
      );
      return;
    }

    setErr(null);
    setMsg(null);
    setSubmitting(true);
    setSubmittingOrderId(order.order_id);
    try {
      const res = await fetch("/api/wallet/withdrawals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role_context: "customer",
          request_type: "order_source_refund",
          amount_paise: requestedPaise,
          source_order_id: order.order_id,
          payout_method: "original_source",
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setErr(json.error ?? "Could not submit refund request.");
        return;
      }
      setMsg(
        `Refund to original source requested for ${order.order_code} (${formatINR(requestedPaise)}).`
      );
      setExpandedRefundOrderId(null);
      setOrderRefundAmounts((prev) => {
        const next = { ...prev };
        delete next[order.order_id];
        return next;
      });
      await load();
      onMutated?.();
    } finally {
      setSubmitting(false);
      setSubmittingOrderId(null);
    }
  }

  async function handleCancel(id: string) {
    setCancellingId(id);
    setErr(null);
    setMsg(null);
    try {
      const res = await fetch(
        `/api/wallet/withdrawals/${encodeURIComponent(id)}/cancel`,
        { method: "POST" }
      );
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setErr(json.error ?? "Could not cancel request.");
        return;
      }
      setMsg("Request cancelled and held credits returned to your balance.");
      await load();
      onMutated?.();
    } finally {
      setCancellingId(null);
    }
  }

  const minPayout = data?.min_driver_payout_paise ?? 5000;
  const orderOptions: CancelledOrderRefundOption[] =
    data?.cancelled_orders_refund_options ??
    (data?.eligible_refund_orders ?? []).map((o) => ({
      order_id: o.order_id,
      order_code: o.order_code,
      status: o.status,
      cancel_stage: null,
      created_at: o.created_at,
      total_paise: o.max_refund_paise,
      wallet_used_paise: 0,
      paid_online_paise: o.max_refund_paise,
      already_committed_paise: 0,
      remaining_refundable_paise: o.max_refund_paise,
      eligible: true,
      ineligible_reason: null,
      active_withdrawal_id: null,
      latest_withdrawal_status: null,
      latest_payu_request_id: null,
    }));
  const eligibleOptions = orderOptions.filter((o) => o.eligible);
  const ineligibleOptions = orderOptions.filter((o) => !o.eligible);

  return (
    <div className="space-y-4 rounded-2xl border border-[#EAECEF] bg-white p-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-[15px] font-extrabold text-[#111827]">
            <ArrowDownLeft className="size-4 text-[#00A859]" />
            <span>
              {mode === "driver"
                ? "Withdraw Earnings to Bank / UPI"
                : "Refund to Original Payment Source"}
            </span>
          </h3>
          <p className="mt-0.5 text-[12px] text-[#686B78]">
            {mode === "driver"
              ? `Minimum ${formatINR(minPayout)}. Requested amount is held atomically until settled.`
              : "Eligible cancelled online orders can be refunded back to your original payment method."}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#EAECEF] px-2.5 text-[11px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
        >
          <RefreshCw className={`size-3 ${loading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </button>
      </div>

      {msg && (
        <div className="flex items-center gap-2 rounded-xl border border-[#00A859]/30 bg-[#00A859]/10 px-3 py-2 text-[12px] font-semibold text-[#008F4C]">
          <CheckCircle2 className="size-4 shrink-0" />
          <span>{msg}</span>
        </div>
      )}

      {err && (
        <div className="flex items-center gap-2 rounded-xl border border-[#D32F2F]/30 bg-[#D32F2F]/5 px-3 py-2 text-[12px] font-semibold text-[#D32F2F]">
          <XCircle className="size-4 shrink-0" />
          <span>{err}</span>
        </div>
      )}

      {mode === "driver" && !hasActiveDriverWithdrawal && (
        <div className="space-y-3 rounded-xl border border-[#EAECEF] bg-[#F9FAFB] p-3">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setPayoutMethod("bank_transfer")}
              className={`h-9 flex-1 rounded-lg text-[12px] font-bold ${
                payoutMethod === "bank_transfer"
                  ? "bg-[#00A859] text-white"
                  : "border border-[#EAECEF] bg-white text-[#111827]"
              }`}
            >
              Bank Transfer
            </button>
            <button
              type="button"
              onClick={() => setPayoutMethod("upi")}
              className={`h-9 flex-1 rounded-lg text-[12px] font-bold ${
                payoutMethod === "upi"
                  ? "bg-[#00A859] text-white"
                  : "border border-[#EAECEF] bg-white text-[#111827]"
              }`}
            >
              UPI ID
            </button>
          </div>

          <input
            type="text"
            inputMode="decimal"
            placeholder={`Amount in ₹ (min ${minPayout / 100})`}
            value={amountRupees}
            onChange={(e) => setAmountRupees(e.target.value)}
            className="h-10 w-full rounded-lg border border-[#EAECEF] bg-white px-3 text-[13px] font-medium text-[#111827]"
          />

          {payoutMethod === "upi" ? (
            <input
              type="text"
              placeholder="UPI ID (e.g. name@okaxis)"
              value={upiId}
              onChange={(e) => setUpiId(e.target.value)}
              className="h-10 w-full rounded-lg border border-[#EAECEF] bg-white px-3 text-[13px] font-medium text-[#111827]"
            />
          ) : (
            <div className="space-y-2">
              <input
                type="text"
                autoComplete="off"
                placeholder="Account Holder Name"
                value={holderName}
                onChange={(e) => setHolderName(e.target.value)}
                className="h-10 w-full rounded-lg border border-[#EAECEF] bg-white px-3 text-[13px] font-medium text-[#111827]"
              />
              <input
                type="text"
                inputMode="numeric"
                autoComplete="off"
                maxLength={18}
                placeholder="Bank Account Number (9–18 digits)"
                value={bankAccount}
                onChange={(e) =>
                  setBankAccount(e.target.value.replace(/\D/g, ""))
                }
                className="h-10 w-full rounded-lg border border-[#EAECEF] bg-white px-3 text-[13px] font-medium text-[#111827]"
              />
              <input
                type="text"
                inputMode="numeric"
                autoComplete="off"
                maxLength={18}
                placeholder="Confirm Bank Account Number"
                value={confirmBankAccount}
                onChange={(e) =>
                  setConfirmBankAccount(e.target.value.replace(/\D/g, ""))
                }
                className="h-10 w-full rounded-lg border border-[#EAECEF] bg-white px-3 text-[13px] font-medium text-[#111827]"
              />
              <input
                type="text"
                autoComplete="off"
                maxLength={11}
                placeholder="IFSC Code (e.g. HDFC0001234)"
                value={ifscCode}
                onChange={(e) => setIfscCode(e.target.value.toUpperCase())}
                className="h-10 w-full rounded-lg border border-[#EAECEF] bg-white px-3 text-[13px] font-medium text-[#111827] uppercase"
              />
            </div>
          )}

          <button
            type="button"
            disabled={submitting}
            onClick={() => void submitDriverWithdrawal()}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-[#00A859] text-[13px] font-extrabold text-white hover:bg-[#008F4C] disabled:opacity-50"
          >
            {submitting && <Loader2 className="size-4 animate-spin" />}
            <span>Request Withdrawal</span>
          </button>
        </div>
      )}

      {mode === "customer" && eligibleOptions.length > 0 && (
        <div className="space-y-2.5">
          <p className="text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
            Cancelled Online Orders (One Active Refund Per Order)
          </p>
          {eligibleOptions.map((o) => {
            const hasActiveForOrder = Boolean(o.active_withdrawal_id);
            const isFullyRefunded =
              !hasActiveForOrder &&
              o.remaining_refundable_paise === 0 &&
              o.latest_withdrawal_status === "PAID";
            const maxAllowed = Math.min(
              o.remaining_refundable_paise,
              data?.cached_balance_paise ?? 0
            );
            const isExpanded = expandedRefundOrderId === o.order_id;
            const amountValue =
              orderRefundAmounts[o.order_id] ??
              (maxAllowed > 0 ? (maxAllowed / 100).toFixed(2) : "");

            return (
              <div
                key={o.order_id}
                className="space-y-2.5 rounded-xl border border-[#EAECEF] bg-[#F9FAFB] p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-mono text-[13px] font-extrabold text-[#111827]">
                      {o.order_code}
                    </p>
                    <p className="text-[11px] text-[#686B78]">
                      Paid online: {formatINR(o.paid_online_paise)}
                      {o.already_committed_paise > 0
                        ? ` • Remaining: ${formatINR(o.remaining_refundable_paise)}`
                        : ""}
                    </p>
                  </div>

                  {hasActiveForOrder && o.latest_withdrawal_status ? (
                    <span
                      className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${statusBadgeClass(
                        o.latest_withdrawal_status,
                        isManualPaidSourceRefund({
                          status: o.latest_withdrawal_status,
                          requestType: "order_source_refund",
                          payuRequestId: o.latest_payu_request_id,
                        })
                      )}`}
                    >
                      {formatWithdrawalStatusLabel(
                        o.latest_withdrawal_status,
                        "order_source_refund",
                        { payuRequestId: o.latest_payu_request_id }
                      )}
                    </span>
                  ) : isFullyRefunded ? (
                    (() => {
                      const isManualPaid = isManualPaidSourceRefund({
                        status: "PAID",
                        requestType: "order_source_refund",
                        payuRequestId: o.latest_payu_request_id,
                      });
                      return (
                        <span
                          className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${statusBadgeClass(
                            "PAID",
                            isManualPaid
                          )}`}
                        >
                          {formatWithdrawalStatusLabel(
                            "PAID",
                            "order_source_refund",
                            { payuRequestId: o.latest_payu_request_id }
                          )}
                        </span>
                      );
                    })()
                  ) : (
                    <span className="rounded-full bg-[#00A859]/10 px-2.5 py-1 text-[10px] font-bold text-[#008F4C]">
                      Eligible
                    </span>
                  )}
                </div>

                {!hasActiveForOrder && !isFullyRefunded && o.remaining_refundable_paise > 0 && (
                  <>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (isExpanded) setExpandedRefundOrderId(null);
                        }}
                        className={`h-8 rounded-lg px-3 text-[11px] font-bold ${
                          !isExpanded
                            ? "border border-[#00A859] bg-[#00A859]/10 text-[#008F4C]"
                            : "border border-[#EAECEF] bg-white text-[#111827]"
                        }`}
                      >
                        Keep as Instant Credits
                      </button>
                      <button
                        type="button"
                        disabled={maxAllowed <= 0}
                        onClick={() => {
                          setErr(null);
                          setExpandedRefundOrderId(
                            isExpanded ? null : o.order_id
                          );
                        }}
                        className={`h-8 rounded-lg px-3 text-[11px] font-bold disabled:opacity-50 ${
                          isExpanded
                            ? "bg-[#00A859] text-white"
                            : "border border-[#EAECEF] bg-white text-[#111827] hover:border-[#00A859]"
                        }`}
                      >
                        Refund to Original Source
                      </button>
                    </div>
                    {!isExpanded && maxAllowed > 0 && (
                      <p className="text-[11px] text-[#008F4C]">
                        Ready to spend now at checkout — or tap Refund to Original Source.
                      </p>
                    )}
                    {maxAllowed <= 0 && (
                      <p className="text-[11px] text-[#686B78]">
                        No available Refund Credits balance right now (already held or spent).
                      </p>
                    )}

                    {isExpanded && maxAllowed > 0 && (
                      <div className="space-y-2 rounded-lg border border-[#EAECEF] bg-white p-2.5">
                        <label
                          htmlFor={`refund-amt-${o.order_id}`}
                          className="block text-[11px] font-bold text-[#111827]"
                        >
                          Amount to refund (₹, max {formatINR(maxAllowed)})
                        </label>
                        <input
                          id={`refund-amt-${o.order_id}`}
                          type="text"
                          inputMode="decimal"
                          value={amountValue}
                          onChange={(e) =>
                            setOrderRefundAmounts((prev) => ({
                              ...prev,
                              [o.order_id]: e.target.value,
                            }))
                          }
                          placeholder={(maxAllowed / 100).toFixed(2)}
                          className="h-9 w-full rounded-lg border border-[#EAECEF] bg-white px-3 text-[13px] font-medium text-[#111827]"
                        />
                        <button
                          type="button"
                          disabled={submitting && submittingOrderId === o.order_id}
                          onClick={() => void submitSourceRefund(o)}
                          className="flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-[#00A859] text-[12px] font-extrabold text-white hover:bg-[#008F4C] disabled:opacity-50"
                        >
                          {submitting && submittingOrderId === o.order_id && (
                            <Loader2 className="size-3.5 animate-spin" />
                          )}
                          <span>Submit Source Refund</span>
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      {mode === "customer" && ineligibleOptions.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
            Ineligible Cancelled Orders
          </p>
          {ineligibleOptions.map((o) => (
            <div
              key={o.order_id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#EAECEF] bg-[#F4F5F7] px-3 py-2 text-[11px] text-[#686B78]"
            >
              <span className="font-mono font-bold text-[#111827]">
                {o.order_code}
              </span>
              <span>{o.ineligible_reason ?? "Not eligible for bank refund"}</span>
            </div>
          ))}
        </div>
      )}

      {mode === "customer" &&
        !loading &&
        eligibleOptions.length === 0 &&
        ineligibleOptions.length === 0 &&
        (data?.withdrawals ?? []).length === 0 && (
          <p className="rounded-xl bg-[#F4F5F7] px-3 py-2.5 text-[12px] text-[#686B78]">
            No cancelled online orders currently eligible for source refund. Refund
            credits are applied automatically at checkout.
          </p>
        )}

      {(data?.withdrawals ?? []).length > 0 && (
        <div className="space-y-2">
          <p className="text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
            Request History
          </p>
          {(data?.withdrawals ?? []).map((w, idx) => {
            const isSourceRefund = w.request_type === "order_source_refund";
            const isActiveOrRecent =
              idx === 0 ||
              w.status === "PENDING" ||
              w.status === "APPROVED_PROCESSING" ||
              w.status === "PROCESSING_PAYU" ||
              w.status === "FAILED";
            const stepperOpen =
              expandedSteppers[w.id] !== undefined
                ? expandedSteppers[w.id]
                : isActiveOrRecent;

            return (
              <div
                key={w.id}
                className="space-y-3 rounded-xl border border-[#EAECEF] bg-white p-3 text-[12px]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-extrabold text-[#111827] tabular-nums">
                        {formatINR(w.amount_paise)}
                      </span>
                      {(() => {
                        const isManualPaid = isManualPaidSourceRefund({
                          status: w.status,
                          requestType: w.request_type,
                          payuRequestId: w.payu_request_id,
                        });
                        return (
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${statusBadgeClass(
                              w.status,
                              isManualPaid
                            )}`}
                          >
                            {formatWithdrawalStatusLabel(w.status, w.request_type, {
                              payuRequestId: w.payu_request_id,
                            })}
                          </span>
                        );
                      })()}
                    </div>
                    <p className="text-[11px] text-[#686B78]">
                      {formatWithdrawalTypeLabel(w.request_type)}
                      {w.source_order_code ? ` • ${w.source_order_code}` : ""}
                      {w.bank_account_masked
                        ? ` • ${w.bank_account_masked}`
                        : w.upi_id
                          ? ` • ${w.upi_id}`
                          : ""}
                    </p>
                    {w.payu_request_id && (
                      <p className="font-mono text-[11px] font-semibold text-amber-800">
                        PayU Request ID: {w.payu_request_id}
                      </p>
                    )}
                    {w.utr_or_ref && w.utr_or_ref !== w.payu_request_id && (
                      <p className="font-mono text-[11px] font-semibold text-[#008F4C]">
                        Ref/ARN/UTR: {w.utr_or_ref}
                      </p>
                    )}
                    {w.admin_note && !isSourceRefund && (
                      <p className="text-[11px] text-[#686B78]">Note: {w.admin_note}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {isSourceRefund && (
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedSteppers((prev) => ({
                            ...prev,
                            [w.id]: !stepperOpen,
                          }))
                        }
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#EAECEF] px-2.5 text-[11px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
                      >
                        <span>{stepperOpen ? "Hide Status" : "Track Status"}</span>
                        {stepperOpen ? (
                          <ChevronUp className="size-3.5" />
                        ) : (
                          <ChevronDown className="size-3.5" />
                        )}
                      </button>
                    )}
                    {w.status === "PENDING" && (
                      <button
                        type="button"
                        disabled={cancellingId === w.id}
                        onClick={() => void handleCancel(w.id)}
                        className="h-8 rounded-lg border border-[#D32F2F]/30 px-3 text-[11px] font-bold text-[#D32F2F] hover:bg-[#D32F2F]/5 disabled:opacity-50"
                      >
                        {cancellingId === w.id ? "Cancelling..." : "Cancel"}
                      </button>
                    )}
                  </div>
                </div>

                {isSourceRefund && stepperOpen && (
                  <RefundProgressStepper
                    status={w.status}
                    creditIssuedAt={w.credit_issued_at}
                    requestedAt={w.created_at}
                    processedAt={w.processed_at}
                    payuRequestId={w.payu_request_id}
                    utrOrRef={w.utr_or_ref}
                    adminNote={w.admin_note}
                    hasPayuPaymentId={w.has_payu_payment_id ?? true}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
