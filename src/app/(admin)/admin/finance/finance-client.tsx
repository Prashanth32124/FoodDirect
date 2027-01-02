"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import { AdminRestaurantSettlementsSection } from "@/components/admin/AdminRestaurantSettlementsSection";
import { AdminWithdrawalsSection } from "@/components/admin/AdminWithdrawalsSection";
import { filterFinancePayouts } from "@/lib/admin-helpers";
import { formatINR } from "@/lib/money";
import { createClient as createSupabaseBrowserClient } from "@/lib/supabase/client";

interface ReconciliationSummary {
  date_ist: string;
  order_counts: {
    total: number;
    delivered: number;
    active: number;
    cancelled_free: number;
    cancelled_post_accept: number;
  };
  gross_customer_upi_paise: number;
  gross_wallet_credits_used_paise: number;
  total_inflow_paise: number;
  restaurant_payouts_settled_paise: number;
  restaurant_payouts_pending_paise: number;
  driver_earnings_paise: number;
  driver_travel_comp_paise: number;
  customer_refunds_paise: number;
  food_gst_payable_paise: number;
  delivery_gst_payable_paise: number;
  gst_payable_paise: number;
  net_platform_margin_paise: number;
  active_escrow_held_paise: number;
  reconciliation_diff_paise: number;
  is_reconciled: boolean;
}

interface PayoutItem {
  id: string;
  order_id: string;
  order_code: string;
  order_status: string | null;
  restaurant_id: string;
  restaurant_name: string;
  recipient_type: string;
  amount_paise: number;
  pg_transfer_ref: string | null;
  status: "INITIATED" | "SUCCESS" | "RETRY" | "FAILED" | "MANUAL_PAID" | "VOIDED";
  retry_count: number;
  last_error: string | null;
  overridden_by?: string | null;
  overridden_at?: string | null;
  override_note?: string | null;
  idempotency_key: string;
  created_at: string;
  updated_at: string;
  is_stale_initiated?: boolean;
}

interface WalletIntegritySummary {
  status: "OK" | "DRIFT";
  total_accounts: number;
  drifted_accounts: number;
  total_cached_paise: number;
  total_held_paise: number;
  total_actual_paise: number;
  total_expected_paise: number;
  total_diff_paise: number;
  total_held_diff_paise: number;
}

interface FinanceResponse {
  reconciliation: ReconciliationSummary;
  urgent_payouts: PayoutItem[];
  urgent_total_paise?: number;
  wallet_integrity?: WalletIntegritySummary;
  day_payouts: PayoutItem[];
}

function getTodayIst(): string {
  return new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

function payoutPillClass(status: PayoutItem["status"]): string {
  if (status === "SUCCESS" || status === "MANUAL_PAID") {
    return "bg-[#1BA672]/10 text-[#1BA672]";
  }
  if (status === "FAILED") {
    return "bg-[#D32F2F]/10 text-[#D32F2F]";
  }
  if (status === "RETRY") {
    return "bg-[#FF2E7E]/10 text-[#FF2E7E]";
  }
  return "bg-[#F4F5F7] text-[#686B78]";
}

export function FinanceClient() {
  const [selectedDate, setSelectedDate] = useState<string>(getTodayIst);
  const [data, setData] = useState<FinanceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  const [transferSearch, setTransferSearch] = useState("");
  const [transferStatusFilter, setTransferStatusFilter] = useState<string>("ALL");
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [runningBatch, setRunningBatch] = useState(false);

  const [overrideTarget, setOverrideTarget] = useState<PayoutItem | null>(null);
  const [externalUtr, setExternalUtr] = useState("");
  const [overrideNote, setOverrideNote] = useState("");
  const [submittingOverride, setSubmittingOverride] = useState(false);

  const financeInFlightRef = useRef(false);
  const retryInFlightRef = useRef<Set<string>>(new Set());
  const batchInFlightRef = useRef(false);
  const overrideInFlightRef = useRef(false);

  const loadFinance = useCallback(
    async (silent = false) => {
      if (silent && financeInFlightRef.current) return;
      financeInFlightRef.current = true;
      if (!silent) setLoading(true);
      setError(null);
      try {
        const res = await fetch(
          `/api/admin/finance?date=${encodeURIComponent(selectedDate)}`,
          { cache: "no-store" }
        );
        const json = await res.json();
        if (!res.ok) {
          throw new Error(
            json.error ?? `Failed to load finance (${res.status})`
          );
        }
        setData(json as FinanceResponse);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Failed to load finance data."
        );
      } finally {
        financeInFlightRef.current = false;
        setLoading(false);
      }
    },
    [selectedDate]
  );

  useEffect(() => {
    void loadFinance(false);
  }, [loadFinance]);

  useEffect(() => {
    const intervalId = setInterval(() => {
      if (
        overrideTarget === null &&
        document.visibilityState === "visible"
      ) {
        void loadFinance(true);
      }
    }, 10_000);

    let cleanupRealtime: (() => void) | undefined;
    if (
      process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    ) {
      try {
        const supabase = createSupabaseBrowserClient();
        const channel = supabase
          .channel("admin-finance-payouts")
          .on(
            "postgres_changes",
            { event: "*", schema: "public", table: "payout_transfers" },
            () => {
              if (overrideTarget === null) {
                void loadFinance(true);
              }
            }
          )
          .subscribe();

        cleanupRealtime = () => {
          void supabase.removeChannel(channel);
        };
      } catch {
        // Polling fallback
      }
    }

    return () => {
      clearInterval(intervalId);
      if (cleanupRealtime) cleanupRealtime();
    };
  }, [loadFinance, overrideTarget]);

  useEffect(() => {
    if (!overrideTarget) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !submittingOverride) {
        setOverrideTarget(null);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [overrideTarget, submittingOverride]);

  async function handleRetrySingle(transfer: PayoutItem) {
    if (retryInFlightRef.current.has(transfer.id)) return;
    retryInFlightRef.current.add(transfer.id);
    setRetryingId(transfer.id);
    setActionMsg(null);
    try {
      const res = await fetch(`/api/admin/payouts/${transfer.id}/retry`, {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error ?? "Retry failed.");
      }
      setActionMsg({
        type: "ok",
        text: `Settled ${transfer.order_code} (${formatINR(
          transfer.amount_paise
        )}) • Ref: ${json.pg_transfer_ref ?? "SUCCESS"}${
          json.order_advanced ? " • Driver unblocked -> OUT_FOR_DELIVERY" : ""
        }`,
      });
      await loadFinance(true);
    } catch (err) {
      setActionMsg({
        type: "err",
        text: err instanceof Error ? err.message : "Retry failed.",
      });
      await loadFinance(true);
    } finally {
      retryInFlightRef.current.delete(transfer.id);
      setRetryingId(null);
    }
  }

  async function handleRunRetryBatch() {
    if (batchInFlightRef.current) return;
    batchInFlightRef.current = true;
    setRunningBatch(true);
    setActionMsg(null);
    try {
      const res = await fetch("/api/admin/payouts/retry-pending", {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error ?? "Batch retry failed.");
      }
      setActionMsg({
        type: "ok",
        text: `Retry queue processed ${json.processed}: ${json.succeeded} succeeded, ${json.retried} rescheduled, ${json.failed} escalated to FAILED.`,
      });
      await loadFinance(true);
    } catch (err) {
      setActionMsg({
        type: "err",
        text: err instanceof Error ? err.message : "Batch retry failed.",
      });
    } finally {
      batchInFlightRef.current = false;
      setRunningBatch(false);
    }
  }

  async function handleSubmitManualOverride(e: React.FormEvent) {
    e.preventDefault();
    if (!overrideTarget || overrideInFlightRef.current) return;
    overrideInFlightRef.current = true;
    setSubmittingOverride(true);
    setActionMsg(null);
    try {
      const normalizedUtr = externalUtr.trim().toUpperCase();
      const res = await fetch(
        `/api/admin/payouts/${overrideTarget.id}/manual-override`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            external_utr: normalizedUtr,
            ...(overrideNote.trim() ? { note: overrideNote.trim() } : {}),
          }),
        }
      );
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error ?? "Manual override failed.");
      }
      setActionMsg({
        type: "ok",
        text: `Marked ${
          overrideTarget.order_code
        } MANUAL_PAID (UTR: ${normalizedUtr})${
          json.order_advanced ? " • Driver unblocked -> OUT_FOR_DELIVERY" : ""
        }`,
      });
      setOverrideTarget(null);
      setExternalUtr("");
      setOverrideNote("");
      await loadFinance(true);
    } catch (err) {
      setActionMsg({
        type: "err",
        text: err instanceof Error ? err.message : "Manual override failed.",
      });
    } finally {
      overrideInFlightRef.current = false;
      setSubmittingOverride(false);
    }
  }

  const recon = data?.reconciliation;
  const urgent = data?.urgent_payouts ?? [];
  const urgentTotalPaise =
    typeof data?.urgent_total_paise === "number"
      ? data.urgent_total_paise
      : urgent.reduce((sum, t) => sum + t.amount_paise, 0);
  const walletIntegrity = data?.wallet_integrity;
  const filteredDayPayouts = useMemo(
    () =>
      filterFinancePayouts(data?.day_payouts ?? [], {
        search: transferSearch,
        status: transferStatusFilter,
      }),
    [data?.day_payouts, transferSearch, transferStatusFilter]
  );

  return (
    <div className="space-y-6">
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[#111827]">
            Finance &amp; Payout Reconciliation
          </h1>
          <p className="mt-0.5 text-[13px] text-[#686B78]">
            Daily IST escrow audit (integer paise) and manual/retry payout
            queue.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label
            htmlFor="finance-ist-date"
            className="flex h-9 items-center gap-2 rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-semibold text-[#686B78]"
          >
            <span>IST Date</span>
            <input
              id="finance-ist-date"
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="border-none bg-transparent font-bold text-[#111827] tabular-nums outline-none"
            />
          </label>

          <button
            type="button"
            disabled={runningBatch}
            onClick={() => void handleRunRetryBatch()}
            className="h-9 rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7] disabled:opacity-50"
          >
            {runningBatch ? "Retrying..." : "Run Retry Queue"}
          </button>

          <button
            type="button"
            onClick={() => void loadFinance(false)}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
          >
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {actionMsg && (
        <div
          className={`rounded-xl border px-4 py-3 text-[13px] font-semibold ${
            actionMsg.type === "ok"
              ? "border-[#1BA672]/25 bg-[#1BA672]/10 text-[#111827]"
              : "border-[#D32F2F]/25 bg-[#D32F2F]/5 text-[#D32F2F]"
          }`}
        >
          {actionMsg.text}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-4 py-3 text-[13px] font-medium text-[#D32F2F]">
          {error}
        </div>
      )}

      {/* Top 4 KPI Row */}
      {loading && !recon ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-24 animate-pulse rounded-2xl border border-[#EAECEF] bg-[#F4F5F7]"
            />
          ))}
        </div>
      ) : recon ? (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-2xl border border-[#EAECEF] bg-white p-4">
              <p className="text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
                Gross Order Value
              </p>
              <p className="mt-1.5 text-2xl font-extrabold tracking-tight text-[#111827] tabular-nums">
                {formatINR(recon.total_inflow_paise)}
              </p>
              <p className="mt-1 text-[11px] text-[#686B78] tabular-nums">
                UPI {formatINR(recon.gross_customer_upi_paise)} • Wallet{" "}
                {formatINR(recon.gross_wallet_credits_used_paise)}
              </p>
            </div>

            <div className="rounded-2xl border border-[#EAECEF] bg-white p-4">
              <p className="text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
                Active Escrow Locked
              </p>
              <p className="mt-1.5 text-2xl font-extrabold tracking-tight text-[#111827] tabular-nums">
                {formatINR(recon.active_escrow_held_paise)}
              </p>
              <p className="mt-1 text-[11px] text-[#686B78] tabular-nums">
                {recon.order_counts.active} active orders
              </p>
            </div>

            <div className="rounded-2xl border border-[#EAECEF] bg-white p-4">
              <p className="text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
                Section 9(5) GST Ring-Fenced
              </p>
              <p className="mt-1.5 text-2xl font-extrabold tracking-tight text-[#111827] tabular-nums">
                {formatINR(recon.gst_payable_paise)}
              </p>
              <p className="mt-1 text-[11px] text-[#686B78] tabular-nums">
                Food {formatINR(recon.food_gst_payable_paise)} • Delivery{" "}
                {formatINR(recon.delivery_gst_payable_paise)}
              </p>
            </div>

            <div
              className={`rounded-2xl border bg-white p-4 ${
                urgent.length > 0 ? "border-[#FF2E7E]/40" : "border-[#EAECEF]"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
                  Pending Manual Payouts
                </p>
                {urgent.length > 0 && (
                  <span className="rounded-full bg-[#FF2E7E]/10 px-2 py-0.5 text-[10px] font-extrabold text-[#FF2E7E]">
                    Urgent
                  </span>
                )}
              </div>
              <p
                className={`mt-1.5 text-2xl font-extrabold tracking-tight tabular-nums ${
                  urgent.length > 0 ? "text-[#FF2E7E]" : "text-[#1BA672]"
                }`}
              >
                {urgent.length}
              </p>
              <p className="mt-1 text-[11px] text-[#686B78] tabular-nums">
                {formatINR(urgentTotalPaise)} across all dates
              </p>
            </div>
          </div>

          <p className="text-[11px] text-[#686B78]">
            Order cohort totals reflect orders created on{" "}
            <strong className="text-[#111827]">{recon.date_ist} IST</strong>.
            Pending manual payouts cover all dates.
          </p>

          {/* Audit Status Strip */}
          <div
            className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3.5 ${
              recon.is_reconciled
                ? "border-[#1BA672]/25 bg-[#1BA672]/5"
                : "border-[#D32F2F]/30 bg-[#D32F2F]/5"
            }`}
          >
            <div className="flex items-center gap-3">
              {recon.is_reconciled ? (
                <ShieldCheck className="size-5 shrink-0 text-[#1BA672]" />
              ) : (
                <AlertTriangle className="size-5 shrink-0 text-[#D32F2F]" />
              )}
              <div>
                <p className="text-[13px] font-bold text-[#111827] tabular-nums">
                  {recon.is_reconciled
                    ? "Zero Paise Discrepancy Across All Settled & Escrowed Orders"
                    : `Discrepancy Detected: ${formatINR(
                        Math.abs(recon.reconciliation_diff_paise)
                      )}`}
                </p>
                <p className="text-[11px] text-[#686B78] tabular-nums">
                  {recon.date_ist} IST • {recon.order_counts.total} total (
                  {recon.order_counts.delivered} delivered,{" "}
                  {recon.order_counts.active} active,{" "}
                  {recon.order_counts.cancelled_free} free cancel,{" "}
                  {recon.order_counts.cancelled_post_accept} stage-2 cancel)
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {walletIntegrity && (
                <span
                  title={`Accounts: ${walletIntegrity.total_accounts}, Drifted: ${walletIntegrity.drifted_accounts}, Diff: ${walletIntegrity.total_diff_paise}p, Held Diff: ${walletIntegrity.total_held_diff_paise}p`}
                  className={`rounded-full px-3 py-1 text-[11px] font-extrabold ${
                    walletIntegrity.status === "OK"
                      ? "bg-[#1BA672]/15 text-[#1BA672]"
                      : "bg-[#D32F2F] text-white"
                  }`}
                >
                  WALLET LEDGER: {walletIntegrity.status}
                </span>
              )}
              <span
                className={`rounded-full px-3 py-1 text-[11px] font-extrabold ${
                  recon.is_reconciled
                    ? "bg-[#1BA672] text-white"
                    : "bg-[#D32F2F] text-white"
                }`}
              >
                {recon.is_reconciled ? "RECONCILED" : "MISMATCH"}
              </span>
            </div>
          </div>
        </>
      ) : null}

      {/* Manual Payout & Retry Queue */}
      {urgent.length > 0 && (
        <section className="overflow-hidden rounded-2xl border border-[#FF2E7E]/40 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EAECEF] bg-[#F4F5F7] px-4 py-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="size-4 text-[#FF2E7E]" />
              <h2 className="text-[14px] font-extrabold text-[#111827]">
                Manual Payout &amp; Retry Queue ({urgent.length})
              </h2>
            </div>
            <span className="rounded-full bg-[#FF2E7E] px-2.5 py-0.5 text-[10px] font-extrabold text-white uppercase">
              Action Required
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="border-b border-[#EAECEF] bg-[#F4F5F7]/60 text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
                <tr>
                  <th className="px-4 py-2.5">Order ID</th>
                  <th className="px-4 py-2.5">Restaurant</th>
                  <th className="px-4 py-2.5">Type</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Amount</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAECEF]">
                {urgent.map((t) => (
                  <tr key={t.id} className="hover:bg-[#F9FAFB]">
                    <td className="px-4 py-3">
                      <p className="font-mono text-[12px] font-bold text-[#111827] tabular-nums">
                        {t.order_code}
                      </p>
                      <p className="text-[11px] text-[#686B78] tabular-nums">
                        Retries: {t.retry_count}/3
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-semibold text-[#111827]">
                        {t.restaurant_name}
                      </p>
                      {t.last_error && (
                        <p className="max-w-xs truncate text-[11px] text-[#D32F2F]">
                          {t.last_error}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3 text-[12px] text-[#686B78]">
                      {t.idempotency_key.startsWith("payout_")
                        ? "Pickup QR"
                        : "Cancel Comp"}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-bold ${payoutPillClass(
                            t.status
                          )}`}
                        >
                          {t.status}
                        </span>
                        {t.is_stale_initiated && (
                          <span className="inline-flex rounded-full bg-[#D32F2F]/10 px-2 py-0.5 text-[10px] font-extrabold text-[#D32F2F]">
                            STALE (&gt;5m)
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-extrabold text-[#111827] tabular-nums">
                      {formatINR(t.amount_paise)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex flex-wrap justify-end gap-1.5">
                        <button
                          type="button"
                          disabled={retryingId === t.id}
                          onClick={() => void handleRetrySingle(t)}
                          className="h-8 rounded-lg bg-[#00A859] px-3 text-[12px] font-bold text-white hover:bg-[#008F4C] disabled:opacity-50"
                        >
                          {retryingId === t.id ? "Retrying..." : "Retry"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setOverrideTarget(t);
                            setExternalUtr("");
                            setOverrideNote("");
                          }}
                          className="h-8 rounded-lg border border-[#EAECEF] bg-white px-3 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
                        >
                          Mark Settled (UTR)
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Escrow Split Breakdown Table */}
      {recon && (
        <section className="overflow-hidden rounded-2xl border border-[#EAECEF] bg-white">
          <div className="border-b border-[#EAECEF] bg-[#F4F5F7] px-4 py-3">
            <h2 className="text-[14px] font-extrabold text-[#111827]">
              Escrow Split Breakdown ({recon.date_ist} IST)
            </h2>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="border-b border-[#EAECEF] bg-[#F4F5F7]/50 text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
                <tr>
                  <th className="px-4 py-2.5">Component</th>
                  <th className="px-4 py-2.5">Recipient / Bucket</th>
                  <th className="px-4 py-2.5 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAECEF]">
                <tr className="bg-[#F9FAFB] font-bold">
                  <td className="px-4 py-3 text-[#111827]">
                    Customer Paid (Gross Inflow)
                  </td>
                  <td className="px-4 py-3 text-[12px] font-medium text-[#686B78] tabular-nums">
                    UPI {formatINR(recon.gross_customer_upi_paise)} + Wallet{" "}
                    {formatINR(recon.gross_wallet_credits_used_paise)}
                  </td>
                  <td className="px-4 py-3 text-right text-[#111827] tabular-nums">
                    {formatINR(recon.total_inflow_paise)}
                  </td>
                </tr>
                <tr className="hover:bg-[#F9FAFB]">
                  <td className="px-4 py-2.5 text-[#111827]">
                    Food Base (Settled)
                  </td>
                  <td className="px-4 py-2.5 text-[12px] text-[#686B78]">
                    Restaurant Food Base (Settled)
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold text-[#1BA672] tabular-nums">
                    {formatINR(recon.restaurant_payouts_settled_paise)}
                  </td>
                </tr>
                <tr className="hover:bg-[#F9FAFB]">
                  <td className="px-4 py-2.5 text-[#111827]">
                    Food Base (Pending / Retry)
                  </td>
                  <td className="px-4 py-2.5 text-[12px] text-[#686B78]">
                    Restaurant Pending Settlement Queue
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold text-[#111827] tabular-nums">
                    {formatINR(recon.restaurant_payouts_pending_paise)}
                  </td>
                </tr>
                <tr className="hover:bg-[#F9FAFB]">
                  <td className="px-4 py-2.5 text-[#111827]">
                    Delivery Base (Earnings + Travel Comp)
                  </td>
                  <td className="px-4 py-2.5 text-[12px] text-[#686B78] tabular-nums">
                    Driver ({formatINR(recon.driver_earnings_paise)} +{" "}
                    {formatINR(recon.driver_travel_comp_paise)})
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold text-[#111827] tabular-nums">
                    {formatINR(
                      recon.driver_earnings_paise +
                        recon.driver_travel_comp_paise
                    )}
                  </td>
                </tr>
                <tr className="hover:bg-[#F9FAFB]">
                  <td className="px-4 py-2.5 text-[#111827]">
                    5% Food GST (Section 9(5))
                  </td>
                  <td className="px-4 py-2.5 text-[12px] text-[#686B78]">
                    GST Liability Ring-Fenced
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold text-[#111827] tabular-nums">
                    {formatINR(recon.food_gst_payable_paise)}
                  </td>
                </tr>
                <tr className="hover:bg-[#F9FAFB]">
                  <td className="px-4 py-2.5 text-[#111827]">
                    5% Delivery GST (Section 9(5))
                  </td>
                  <td className="px-4 py-2.5 text-[12px] text-[#686B78]">
                    GST Liability Ring-Fenced
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold text-[#111827] tabular-nums">
                    {formatINR(recon.delivery_gst_payable_paise)}
                  </td>
                </tr>
                <tr className="hover:bg-[#F9FAFB]">
                  <td className="px-4 py-2.5 text-[#111827]">
                    Platform Margin
                  </td>
                  <td className="px-4 py-2.5 text-[12px] text-[#686B78]">
                    Flat Platform Handling Fees
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold text-[#111827] tabular-nums">
                    {formatINR(recon.net_platform_margin_paise)}
                  </td>
                </tr>
                <tr className="hover:bg-[#F9FAFB]">
                  <td className="px-4 py-2.5 text-[#111827]">
                    Customer Refunds
                  </td>
                  <td className="px-4 py-2.5 text-[12px] text-[#686B78]">
                    Stage 1 / Timeout Wallet Credits
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold text-[#111827] tabular-nums">
                    {formatINR(recon.customer_refunds_paise)}
                  </td>
                </tr>
                <tr className="hover:bg-[#F9FAFB]">
                  <td className="px-4 py-2.5 text-[#111827]">
                    Active Escrow Locked
                  </td>
                  <td className="px-4 py-2.5 text-[12px] text-[#686B78]">
                    In-Flight Order Obligations
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold text-[#111827] tabular-nums">
                    {formatINR(recon.active_escrow_held_paise)}
                  </td>
                </tr>
                <tr className="border-t-2 border-[#EAECEF] bg-[#F4F5F7]/60 font-extrabold">
                  <td className="px-4 py-3 text-[#111827]">
                    Reconciliation Difference
                  </td>
                  <td className="px-4 py-3 text-[12px]">
                    <span
                      className={
                        recon.is_reconciled
                          ? "text-[#1BA672]"
                          : "text-[#D32F2F]"
                      }
                    >
                      {recon.is_reconciled ? "Balanced (0 paise)" : "Mismatch"}
                    </span>
                  </td>
                  <td
                    className={`px-4 py-3 text-right tabular-nums ${
                      recon.is_reconciled
                        ? "text-[#1BA672]"
                        : "text-[#D32F2F]"
                    }`}
                  >
                    {formatINR(recon.reconciliation_diff_paise)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Day Payout Transfers Table */}
      <section className="overflow-hidden rounded-2xl border border-[#EAECEF] bg-white">
        <div className="flex flex-col gap-2 border-b border-[#EAECEF] bg-[#F4F5F7] px-4 py-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[14px] font-extrabold text-[#111827]">
              Payout Transfers ({selectedDate} IST)
            </h2>
            <div className="flex flex-wrap gap-1">
              {(
                [
                  "ALL",
                  "SUCCESS",
                  "MANUAL_PAID",
                  "RETRY",
                  "FAILED",
                  "INITIATED",
                ] as const
              ).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setTransferStatusFilter(st)}
                  className={`h-6 rounded-full px-2.5 text-[10px] font-bold transition-colors ${
                    transferStatusFilter === st
                      ? "bg-[#111827] text-white"
                      : "border border-[#EAECEF] bg-white text-[#686B78] hover:text-[#111827]"
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>
          <div className="relative w-full sm:w-56">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[#686B78]" />
            <input
              type="text"
              aria-label="Filter payout transfers by order, restaurant, or UTR"
              value={transferSearch}
              onChange={(e) => setTransferSearch(e.target.value)}
              placeholder="Filter order or UTR..."
              className="h-8 w-full rounded-lg border border-[#EAECEF] bg-white pl-8 pr-2.5 text-[12px] text-[#111827] placeholder:text-[#686B78] focus:border-[#00A859] focus:outline-none"
            />
          </div>
        </div>

        {filteredDayPayouts.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-10 text-[13px] text-[#686B78]">
            <CheckCircle2 className="size-4 text-[#1BA672]" />
            <span>No restaurant payout transfers recorded for this date.</span>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="sticky top-0 border-b border-[#EAECEF] bg-[#F4F5F7]/60 text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
                <tr>
                  <th className="px-4 py-2.5">Order ID</th>
                  <th className="px-4 py-2.5">Restaurant</th>
                  <th className="px-4 py-2.5">Type</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">UTR / Ref</th>
                  <th className="px-4 py-2.5 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAECEF]">
                {filteredDayPayouts.map((t) => (
                  <tr key={t.id} className="hover:bg-[#F9FAFB]">
                    <td className="px-4 py-3 font-mono text-[12px] font-bold text-[#111827] tabular-nums">
                      {t.order_code}
                    </td>
                    <td className="px-4 py-3 text-[12px] font-semibold text-[#111827]">
                      {t.restaurant_name}
                    </td>
                    <td className="px-4 py-3 text-[12px] text-[#686B78]">
                      {t.idempotency_key.startsWith("payout_")
                        ? "Pickup QR"
                        : "Cancel Comp"}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-bold ${payoutPillClass(
                            t.status
                          )}`}
                        >
                          {t.status}
                        </span>
                        {t.is_stale_initiated && (
                          <span className="inline-flex rounded-full bg-[#D32F2F]/10 px-2 py-0.5 text-[10px] font-extrabold text-[#D32F2F]">
                            STALE (&gt;5m)
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-[12px] text-[#686B78] tabular-nums">
                      {t.pg_transfer_ref ?? "—"}
                    </td>
                    <td className="px-4 py-3 text-right font-extrabold text-[#111827] tabular-nums">
                      {formatINR(t.amount_paise)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Manual UTR Override Modal */}
      {overrideTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => {
            if (!submittingOverride) setOverrideTarget(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="manual-utr-modal-title"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-[#EAECEF] bg-white p-6"
          >
            <div className="flex items-center justify-between border-b border-[#EAECEF] pb-3">
              <h3
                id="manual-utr-modal-title"
                className="text-[16px] font-extrabold text-[#111827]"
              >
                Mark Manually Paid (UTR Override)
              </h3>
              <button
                type="button"
                disabled={submittingOverride}
                onClick={() => setOverrideTarget(null)}
                aria-label="Close modal"
                className="rounded-full p-1 text-[#686B78] hover:bg-[#F4F5F7] disabled:opacity-50"
              >
                <X className="size-4" />
              </button>
            </div>
            <p className="mt-3 text-[12px] text-[#686B78]">
              Order{" "}
              <span className="font-mono font-bold text-[#111827] tabular-nums">
                {overrideTarget.order_code}
              </span>{" "}
              • {overrideTarget.restaurant_name} •{" "}
              <span className="font-bold text-[#111827] tabular-nums">
                {formatINR(overrideTarget.amount_paise)}
              </span>
            </p>

            <form
              onSubmit={(e) => void handleSubmitManualOverride(e)}
              className="mt-4 space-y-3"
            >
              <div>
                <label
                  htmlFor="manual-utr-input"
                  className="mb-1 block text-[12px] font-bold text-[#111827]"
                >
                  External Bank / UPI UTR (6–64 chars)
                </label>
                <input
                  id="manual-utr-input"
                  type="text"
                  required
                  minLength={6}
                  maxLength={64}
                  value={externalUtr}
                  onChange={(e) => setExternalUtr(e.target.value)}
                  placeholder="e.g. UTR429912345678"
                  className="h-10 w-full rounded-xl bg-[#F4F5F7] px-3 font-mono text-[13px] text-[#111827] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#00A859]/30"
                />
              </div>
              <div>
                <label
                  htmlFor="manual-utr-note"
                  className="mb-1 block text-[12px] font-bold text-[#111827]"
                >
                  Optional Note
                </label>
                <input
                  id="manual-utr-note"
                  type="text"
                  value={overrideNote}
                  onChange={(e) => setOverrideNote(e.target.value)}
                  placeholder="Paid manually via NetBanking"
                  className="h-10 w-full rounded-xl bg-[#F4F5F7] px-3 text-[13px] text-[#111827] focus:outline-none focus:ring-2 focus:ring-[#00A859]/30"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={submittingOverride}
                  onClick={() => setOverrideTarget(null)}
                  className="h-10 rounded-xl border border-[#EAECEF] bg-white px-4 text-[13px] font-semibold text-[#111827] hover:bg-[#F4F5F7]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingOverride}
                  className="h-10 rounded-xl bg-[#00A859] px-5 text-[13px] font-bold text-white hover:bg-[#008F4C] disabled:opacity-50"
                >
                  {submittingOverride ? "Saving..." : "Confirm MANUAL_PAID"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <AdminRestaurantSettlementsSection
        onSettled={() => {
          void loadFinance(true);
        }}
      />

      <AdminWithdrawalsSection
        onSettled={() => {
          void loadFinance(true);
        }}
      />
    </div>
  );
}
