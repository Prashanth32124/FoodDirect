"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronUp, Loader2, RefreshCw, X } from "lucide-react";
import { RefundProgressStepper } from "@/components/wallet/RefundProgressStepper";
import { formatINR, rupeesToPaise } from "@/lib/money";
import {
  formatWithdrawalStatusLabel,
  formatWithdrawalTypeLabel,
  isManualPaidSourceRefund,
  type SanitizedWithdrawalRow,
} from "@/lib/withdrawals";

interface AdminWithdrawalItem extends SanitizedWithdrawalRow {
  user: {
    id: string;
    full_name: string | null;
    phone: string;
    email: string | null;
    role: string;
  } | null;
  source_order: {
    id: string;
    order_code: string;
    status: string;
    cancel_stage?: string | null;
    upi_paid_paise: number;
    pg_payment_id: string | null;
  } | null;
  has_bank_details?: boolean;
}

interface RevealedPayoutDetails {
  payout_method?: string;
  upi_id: string | null;
  account_holder_name: string | null;
  bank_account_number: string | null;
  ifsc_code: string | null;
}

export function AdminWithdrawalsSection({
  onSettled,
}: {
  onSettled?: () => void;
}) {
  const [items, setItems] = useState<AdminWithdrawalItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<AdminWithdrawalItem | null>(null);
  const [utr, setUtr] = useState("");
  const [note, setNote] = useState("");
  const [partialAmountRupees, setPartialAmountRupees] = useState("");
  const [manualUtrExpanded, setManualUtrExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refreshingPayuId, setRefreshingPayuId] = useState<string | null>(null);
  const [revealedPayout, setRevealedPayout] =
    useState<RevealedPayoutDetails | null>(null);
  const [revealingPayout, setRevealingPayout] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(
    null
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/withdrawals", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as { withdrawals?: AdminWithdrawalItem[] };
      setItems(json.withdrawals ?? []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function runAction(
    action: "approve_payu_refund" | "mark_paid" | "reject"
  ) {
    if (!selected) return;
    let amountPaiseOverride: number | undefined;
    if (action === "mark_paid" && partialAmountRupees.trim()) {
      try {
        amountPaiseOverride = rupeesToPaise(partialAmountRupees.trim());
      } catch {
        setMsg({
          type: "err",
          text: "Enter a valid partial refund amount in ₹ (or leave blank for full amount).",
        });
        return;
      }
      if (amountPaiseOverride <= 0 || amountPaiseOverride > selected.amount_paise) {
        setMsg({
          type: "err",
          text: `Partial amount must be between ₹0.01 and ${formatINR(selected.amount_paise)}.`,
        });
        return;
      }
    }

    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(
        `/api/admin/withdrawals/${encodeURIComponent(selected.id)}/action`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            utr_or_ref: utr.trim() || undefined,
            admin_note: note.trim() || undefined,
            amount_paise: amountPaiseOverride,
          }),
        }
      );
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        withdrawal?: { status?: string };
      };
      if (!res.ok) {
        setMsg({ type: "err", text: json.error ?? "Action failed." });
        return;
      }
      setMsg({
        type: "ok",
        text:
          json.message ??
          (action === "reject"
            ? "Request rejected and held credits released."
            : action === "approve_payu_refund"
              ? "Refund initiated with PayU (usually 5–7 business days to reach bank)."
              : "Request settled and marked PAID."),
      });
      setSelected(null);
      setRevealedPayout(null);
      setUtr("");
      setNote("");
      setPartialAmountRupees("");
      await load();
      onSettled?.();
    } finally {
      setBusy(false);
    }
  }

  async function refreshPayuStatus(id: string) {
    setRefreshingPayuId(id);
    setMsg(null);
    try {
      const res = await fetch(
        `/api/admin/withdrawals/${encodeURIComponent(id)}/action`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "refresh_payu_status" }),
        }
      );
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        withdrawal?: { status?: string };
      };
      if (!res.ok) {
        setMsg({
          type: "err",
          text: json.error ?? "Could not refresh PayU status.",
        });
        return;
      }
      setMsg({
        type: json.withdrawal?.status === "FAILED" ? "err" : "ok",
        text: json.message ?? "PayU refund status refreshed.",
      });
      await load();
      if (selected && selected.id === id) {
        const latestRes = await fetch("/api/admin/withdrawals", { cache: "no-store" });
        if (latestRes.ok) {
          const latestJson = (await latestRes.json()) as {
            withdrawals?: AdminWithdrawalItem[];
          };
          const updated = latestJson.withdrawals?.find((w) => w.id === id);
          if (updated) setSelected(updated);
        }
      }
      onSettled?.();
    } finally {
      setRefreshingPayuId(null);
    }
  }

  async function revealBankDetails(id: string) {
    if (revealedPayout) {
      setRevealedPayout(null);
      return;
    }
    setRevealingPayout(true);
    setMsg(null);
    try {
      const res = await fetch(
        `/api/admin/withdrawals/${encodeURIComponent(id)}/payout-details`,
        { cache: "no-store" }
      );
      const json = (await res.json().catch(() => ({}))) as {
        payout_details?: RevealedPayoutDetails;
        error?: string;
      };
      if (!res.ok || !json.payout_details) {
        setMsg({
          type: "err",
          text: json.error ?? "Could not load bank details.",
        });
        return;
      }
      setRevealedPayout(json.payout_details);
    } finally {
      setRevealingPayout(false);
    }
  }

  return (
    <section className="space-y-3 rounded-2xl border border-[#EAECEF] bg-white p-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-[16px] font-extrabold text-[#111827]">
            Withdrawal &amp; Source Refund Requests
          </h2>
          <p className="text-[12px] text-[#686B78]">
            Bank account numbers stay masked in list views; open Process to
            inspect details and settle or reject.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#EAECEF] px-3 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
        >
          <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </button>
      </div>

      {msg && (
        <div
          className={`rounded-xl px-3 py-2 text-[12px] font-semibold ${
            msg.type === "ok"
              ? "border border-[#00A859]/30 bg-[#00A859]/10 text-[#008F4C]"
              : "border border-[#D32F2F]/30 bg-[#D32F2F]/5 text-[#D32F2F]"
          }`}
        >
          {msg.text}
        </div>
      )}

      {items.length === 0 ? (
        <p className="rounded-xl bg-[#F4F5F7] px-3 py-4 text-center text-[12px] text-[#686B78]">
          {loading
            ? "Loading withdrawal requests..."
            : "No withdrawal or source refund requests yet."}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[12px]">
            <thead>
              <tr className="border-b border-[#EAECEF] text-[11px] font-bold text-[#686B78] uppercase">
                <th className="py-2 pr-3">User</th>
                <th className="py-2 pr-3">Type</th>
                <th className="py-2 pr-3">Amount</th>
                <th className="py-2 pr-3">Destination</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {items.map((row) => (
                <tr key={row.id} className="border-b border-[#F4F5F7]">
                  <td className="py-2.5 pr-3 font-semibold text-[#111827]">
                    {row.user?.full_name ?? row.user?.phone ?? row.user_id.slice(0, 8)}
                    <div className="text-[11px] font-normal text-[#686B78]">
                      {row.role_context}
                    </div>
                  </td>
                  <td className="py-2.5 pr-3">
                    {formatWithdrawalTypeLabel(row.request_type)}
                    {row.source_order && (
                      <div className="font-mono text-[11px] text-[#686B78]">
                        {row.source_order.order_code}
                      </div>
                    )}
                  </td>
                  <td className="py-2.5 pr-3 font-extrabold text-[#111827] tabular-nums">
                    {formatINR(row.amount_paise)}
                  </td>
                  <td className="py-2.5 pr-3 font-mono text-[11px] text-[#686B78]">
                    {row.bank_account_masked ?? row.upi_id ?? "Original Source"}
                  </td>
                  <td className="py-2.5 pr-3 font-bold">
                    {(() => {
                      const isManualPaid = isManualPaidSourceRefund({
                        status: row.status,
                        requestType: row.request_type,
                        payuRequestId: row.payu_request_id,
                      });
                      return (
                        <span
                          className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            isManualPaid
                              ? "border border-sky-200 bg-sky-50 text-sky-800"
                              : row.status === "PAID"
                                ? "bg-[#00A859]/10 text-[#008F4C]"
                                : row.status === "PROCESSING_PAYU"
                                  ? "bg-amber-100 text-amber-800"
                                  : row.status === "FAILED" ||
                                      row.status === "REJECTED" ||
                                      row.status === "CANCELLED"
                                    ? "bg-[#D32F2F]/10 text-[#D32F2F]"
                                    : "bg-[#F4F5F7] text-[#111827]"
                          }`}
                        >
                          {formatWithdrawalStatusLabel(row.status, row.request_type, {
                            payuRequestId: row.payu_request_id,
                          })}
                        </span>
                      );
                    })()}
                    {row.payu_request_id && (
                      <div className="mt-0.5 font-mono text-[10px] font-normal text-amber-800">
                        PayU Req: {row.payu_request_id}
                      </div>
                    )}
                    {row.utr_or_ref &&
                      row.utr_or_ref !== row.payu_request_id && (
                        <div className="mt-0.5 font-mono text-[10px] font-normal text-[#008F4C]">
                          Ref: {row.utr_or_ref}
                        </div>
                      )}
                  </td>
                  <td className="py-2.5 text-right">
                    <div className="flex flex-wrap justify-end gap-1.5">
                      {row.status === "PROCESSING_PAYU" && (
                        <button
                          type="button"
                          disabled={refreshingPayuId === row.id}
                          onClick={() => void refreshPayuStatus(row.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-400 bg-amber-50 px-2.5 py-1.5 text-[11px] font-bold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`size-3 ${
                              refreshingPayuId === row.id ? "animate-spin" : ""
                            }`}
                          />
                          <span>Refresh PayU Status</span>
                        </button>
                      )}
                      {(row.status === "PENDING" ||
                        row.status === "APPROVED_PROCESSING" ||
                        row.status === "PROCESSING_PAYU" ||
                        row.status === "FAILED" ||
                        (row.status === "PAID" &&
                          row.request_type === "order_source_refund")) && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelected(row);
                            setRevealedPayout(null);
                            setUtr("");
                            setNote("");
                            setPartialAmountRupees("");
                            setManualUtrExpanded(false);
                            setMsg(null);
                          }}
                          className={`rounded-lg px-3 py-1.5 text-[11px] font-bold ${
                            row.status === "PAID" || row.status === "PROCESSING_PAYU"
                              ? "border border-[#EAECEF] bg-white text-[#111827] hover:bg-[#F4F5F7]"
                              : "bg-[#00A859] text-white hover:bg-[#008F4C]"
                          }`}
                        >
                          {row.status === "FAILED"
                            ? "Retry / Release"
                            : row.status === "PROCESSING_PAYU"
                              ? "View / Refresh"
                              : row.status === "PAID"
                                ? "View"
                                : "Process"}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {selected && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="max-h-[90dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-2xl bg-white p-5">
            <div className="flex items-center justify-between border-b border-[#EAECEF] pb-2">
              <h3 className="text-[15px] font-extrabold text-[#111827]">
                {selected.status === "PAID" ? "Refund Details — " : "Process "}
                {formatWithdrawalTypeLabel(selected.request_type)}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setSelected(null);
                  setRevealedPayout(null);
                }}
                className="rounded-full p-1 text-[#686B78] hover:bg-[#F4F5F7]"
              >
                <X className="size-4" />
              </button>
            </div>

            {selected.request_type === "order_source_refund" && (
              <RefundProgressStepper
                status={selected.status}
                creditIssuedAt={selected.credit_issued_at}
                requestedAt={selected.created_at}
                processedAt={selected.processed_at}
                payuRequestId={selected.payu_request_id}
                utrOrRef={selected.utr_or_ref}
                adminNote={selected.admin_note}
                hasPayuPaymentId={Boolean(selected.source_order?.pg_payment_id?.trim())}
              />
            )}

            <div className="space-y-1.5 rounded-xl bg-[#F4F5F7] p-3 text-[12px]">
              <p className="font-extrabold text-[#111827]">
                Amount: {formatINR(selected.amount_paise)}
              </p>
              {selected.source_order && (
                <>
                  <p>
                    Order: <span className="font-mono">{selected.source_order.order_code}</span>{" "}
                    (PayU ID: {selected.source_order.pg_payment_id ?? "none"})
                  </p>
                  {selected.source_order.cancel_stage && (
                    <p className="text-[11px] text-[#686B78]">
                      Cancel stage:{" "}
                      <span className="font-mono">{selected.source_order.cancel_stage}</span>
                    </p>
                  )}
                </>
              )}
              {selected.upi_id && (
                <p>
                  UPI ID:{" "}
                  <span className="font-mono font-bold">{selected.upi_id}</span>
                </p>
              )}
              {(selected.has_bank_details || selected.bank_account_masked) && (
                <div className="space-y-1 pt-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p>Holder: {selected.account_holder_name ?? "—"}</p>
                    <button
                      type="button"
                      disabled={revealingPayout}
                      onClick={() => void revealBankDetails(selected.id)}
                      className="rounded-md border border-[#EAECEF] bg-white px-2 py-0.5 text-[11px] font-bold text-[#111827] hover:bg-[#EAECEF]/60 disabled:opacity-50"
                    >
                      {revealingPayout
                        ? "Loading..."
                        : revealedPayout
                          ? "Hide"
                          : "Reveal Bank Details"}
                    </button>
                  </div>
                  <p>
                    Account:{" "}
                    <span className="font-mono font-bold">
                      {revealedPayout?.bank_account_number ??
                        selected.bank_account_masked ??
                        "—"}
                    </span>
                  </p>
                  <p>
                    IFSC:{" "}
                    <span className="font-mono font-bold">
                      {revealedPayout?.ifsc_code ??
                        selected.ifsc_code_masked ??
                        "—"}
                    </span>
                  </p>
                </div>
              )}
            </div>

            {selected.request_type === "order_source_refund" ? (
              <div className="space-y-2.5">
                {selected.status !== "PAID" &&
                  !selected.source_order?.pg_payment_id?.trim() && (
                    <div
                      role="alert"
                      className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-[12px] leading-snug text-amber-900"
                    >
                      <p className="font-bold">
                        Automated PayU refund unavailable
                      </p>
                      <p className="mt-0.5 text-[11px]">
                        No PayU payment ID is linked to this order (likely paid
                        with Wallet Credits or an older gateway). Automated PayU
                        refund is unavailable — verify the order before rejecting
                        or recording a manual refund.
                      </p>
                    </div>
                  )}

                {(selected.status === "PROCESSING_PAYU" ||
                  selected.status === "FAILED") && (
                  <button
                    type="button"
                    disabled={refreshingPayuId === selected.id}
                    onClick={() => void refreshPayuStatus(selected.id)}
                    className="flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-amber-400 bg-amber-50 text-[12px] font-extrabold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`size-4 ${
                        refreshingPayuId === selected.id ? "animate-spin" : ""
                      }`}
                    />
                    <span>Refresh PayU Status</span>
                  </button>
                )}

                {selected.status !== "PAID" && (
                  <>
                    {/* Option 1: Trigger PayU Source Refund (always visible) */}
                    <div className="space-y-1">
                      <button
                        type="button"
                        disabled={
                          busy ||
                          selected.status === "PROCESSING_PAYU" ||
                          !selected.source_order?.pg_payment_id?.trim()
                        }
                        onClick={() => void runAction("approve_payu_refund")}
                        className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-[#00A859] text-[12px] font-extrabold text-white hover:bg-[#008F4C] disabled:cursor-not-allowed disabled:bg-[#9CA3AF] disabled:text-white"
                      >
                        {busy && <Loader2 className="size-4 animate-spin" />}
                        <span>
                          {selected.status === "FAILED"
                            ? "Retry PayU Source Refund"
                            : "Trigger PayU Source Refund"}
                        </span>
                      </button>
                      <p
                        className={`text-center text-[11px] ${
                          !selected.source_order?.pg_payment_id?.trim()
                            ? "font-semibold text-amber-800"
                            : "text-[#686B78]"
                        }`}
                      >
                        {!selected.source_order?.pg_payment_id?.trim()
                          ? "No PayU payment ID linked — automated PayU refund unavailable."
                          : selected.status === "PROCESSING_PAYU"
                            ? "Already submitted to PayU — use Refresh PayU Status above."
                            : "No UTR needed — PayU assigns a Request ID automatically."}
                      </p>
                    </div>

                    {/* Option 2: Record Manual PayU Refund (UTR) */}
                    <div className="rounded-xl border border-[#EAECEF] p-2.5">
                      <button
                        type="button"
                        onClick={() => setManualUtrExpanded((v) => !v)}
                        className="flex w-full items-center justify-between text-left text-[11px] font-bold text-[#111827] hover:text-[#008F4C]"
                      >
                        <span>
                          Record Manual PayU Refund (UTR) — already issued in PayU Dashboard
                        </span>
                        {manualUtrExpanded ? (
                          <ChevronUp className="size-4 shrink-0" />
                        ) : (
                          <ChevronDown className="size-4 shrink-0" />
                        )}
                      </button>
                      {manualUtrExpanded && (
                        <div className="mt-2.5 space-y-2">
                          <input
                            type="text"
                            placeholder="PayU / Bank Reference / UTR"
                            value={utr}
                            onChange={(e) => setUtr(e.target.value)}
                            className="h-10 w-full rounded-lg border border-[#EAECEF] px-3 text-[13px]"
                          />
                          <input
                            type="text"
                            inputMode="decimal"
                            placeholder={`Optional partial ₹ (default full ${formatINR(selected.amount_paise)})`}
                            value={partialAmountRupees}
                            onChange={(e) => setPartialAmountRupees(e.target.value)}
                            className="h-10 w-full rounded-lg border border-[#EAECEF] px-3 text-[13px]"
                          />
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void runAction("mark_paid")}
                            className="flex h-9 w-full items-center justify-center gap-2 rounded-xl bg-[#111827] text-[12px] font-extrabold text-white disabled:opacity-50"
                          >
                            <span>Mark Paid (Manual UTR)</span>
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Option 3: Reject & Return to Wallet Credits */}
                    <div className="space-y-2 border-t border-[#EAECEF] pt-2">
                      <input
                        type="text"
                        disabled={selected.status === "PROCESSING_PAYU"}
                        placeholder="Rejection reason (required to reject)"
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        className="h-10 w-full rounded-lg border border-[#EAECEF] px-3 text-[13px] disabled:bg-[#F4F5F7]"
                      />
                      <button
                        type="button"
                        disabled={busy || selected.status === "PROCESSING_PAYU"}
                        onClick={() => void runAction("reject")}
                        className="flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-[#D32F2F]/40 text-[12px] font-extrabold text-[#D32F2F] hover:bg-[#D32F2F]/5 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <span>Reject &amp; Return to Wallet Credits</span>
                      </button>
                      {selected.status === "PROCESSING_PAYU" && (
                        <p className="text-center text-[11px] text-[#686B78]">
                          Wait for PayU status check before rejecting an in-flight refund.
                        </p>
                      )}
                    </div>
                  </>
                )}
              </div>
            ) : (
              <>
                <input
                  type="text"
                  placeholder="UTR / Reference Number (required for Mark Paid)"
                  value={utr}
                  onChange={(e) => setUtr(e.target.value)}
                  className="h-10 w-full rounded-lg border border-[#EAECEF] px-3 text-[13px]"
                />
                <input
                  type="text"
                  placeholder="Admin note / rejection reason"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  className="h-10 w-full rounded-lg border border-[#EAECEF] px-3 text-[13px]"
                />
                <div className="space-y-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void runAction("mark_paid")}
                    className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-[#111827] text-[12px] font-extrabold text-white disabled:opacity-50"
                  >
                    <span>Mark Paid (Enter UTR)</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void runAction("reject")}
                    className="flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-[#D32F2F]/40 text-[12px] font-extrabold text-[#D32F2F] hover:bg-[#D32F2F]/5 disabled:opacity-50"
                  >
                    <span>Reject &amp; Release Hold</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
