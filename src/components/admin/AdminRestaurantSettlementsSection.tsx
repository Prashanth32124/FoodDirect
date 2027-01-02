"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  QrCode,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { formatINR } from "@/lib/money";
import {
  formatPayoutDestination,
  getSettlementStatusCopy,
  isPayuSplitReleaseConfirmed,
  resolveEffectiveSettlementMode,
} from "@/lib/settlement-display";

export interface PayuSettlementSyncRunLike {
  id: string;
  trigger_source: "CRON" | "ADMIN" | "WEBHOOK";
  status: "OK" | "PARTIAL" | "API_UNAVAILABLE" | "SKIPPED_UNCONFIGURED" | "ERROR";
  date_ist: string | null;
  fetched_count: number;
  matched_orders_count: number;
  gateway_utrs_recorded: number;
  merchant_utrs_recorded: number;
  http_status: number | null;
  message: string | null;
  finished_at: string;
}

export interface PayuSettlementSyncSummaryLike {
  last_run: PayuSettlementSyncRunLike | null;
  api_configured: boolean;
  flagged_customer_ref_count: number;
}

export interface SettlementSplitItem {
  id: string;
  order_id: string;
  order_code: string;
  order_status: string | null;
  customer_payu_payment_id?: string | null;
  restaurant_id: string;
  restaurant_name: string;
  restaurant_area: string;
  settlement_mode: string;
  raw_settlement_mode?: string;
  has_payu_child_merchant_key?: boolean;
  payout_upi_id: string | null;
  payout_bank_last4: string | null;
  payout_ifsc: string | null;
  payout_account_holder: string | null;
  gross_total_paise: number;
  restaurant_amount_paise: number;
  driver_delivery_paise: number;
  driver_tip_paise: number;
  platform_fee_paise: number;
  restaurant_status: string;
  driver_status: string;
  qr_scanned_at: string | null;
  qr_scan_distance_m: number | null;
  qr_proximity_flagged: boolean;
  payu_split_ref: string | null;
  settled_at: string | null;
  settlement_utr: string | null;
  gateway_payment_id?: string | null;
  gateway_settlement_id?: string | null;
  gateway_settlement_utr?: string | null;
  gateway_settlement_status?: string | null;
  gateway_settled_at?: string | null;
  gateway_synced_at?: string | null;
  gateway_sync_source?: string | null;
  outgoing_utr_source?: string | null;
  outgoing_utr_matches_customer_ref?: boolean;
  updated_at: string;
}

function splitStatusBadge(status: string): string {
  if (status === "SETTLED") return "bg-[#00A859]/10 text-[#008F4C]";
  if (status === "RELEASED_ON_QR_SCAN" || status === "PAYU_RELEASE_REQUESTED") {
    return "bg-[#FEF3C7] text-[#92400E]";
  }
  if (status === "REFUNDED_REVERSED") return "bg-[#D32F2F]/10 text-[#D32F2F]";
  return "bg-[#F4F5F7] text-[#686B78]";
}

function gatewayStatusBadge(status: string | null | undefined): string {
  if (status === "SETTLED") return "bg-[#00A859]/10 text-[#008F4C]";
  if (status === "IN_PROGRESS") return "bg-blue-50 text-blue-700";
  if (status === "API_UNAVAILABLE") return "bg-[#FEF3C7] text-[#92400E]";
  if (status === "FAILED") return "bg-[#D32F2F]/10 text-[#D32F2F]";
  return "bg-[#F4F5F7] text-[#686B78]";
}

function syncRunStatusBadge(status: string | null | undefined): string {
  if (status === "OK") return "bg-[#00A859]/10 text-[#008F4C]";
  if (status === "PARTIAL" || status === "API_UNAVAILABLE") {
    return "bg-[#FEF3C7] text-[#92400E]";
  }
  if (status === "ERROR") return "bg-[#D32F2F]/10 text-[#D32F2F]";
  return "bg-[#F4F5F7] text-[#374151]";
}

function formatOutgoingSourceLabel(source: string | null | undefined): string {
  if (source === "MANUAL_ADMIN") return "Manual Admin";
  if (source === "PAYU_SPLIT_SYNC") return "PayU Split Sync";
  if (source === "PAYU_SPLIT_WEBHOOK") return "PayU Split Webhook";
  return "";
}

export function PayuSettlementSyncBanner({
  summary,
  syncing,
  onSyncNow,
}: {
  summary: PayuSettlementSyncSummaryLike | null;
  syncing: boolean;
  onSyncNow: () => void;
}) {
  const lastRun = summary?.last_run ?? null;
  const flaggedCount = summary?.flagged_customer_ref_count ?? 0;

  return (
    <div
      data-testid="payu-settlement-sync-banner"
      className="flex flex-col gap-3 rounded-xl border border-[#EAECEF] bg-[#F9FAFB] p-3.5 sm:flex-row sm:items-start sm:justify-between"
    >
      <div className="space-y-1 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-extrabold text-[#111827]">
            PayU Settlement Sync
          </span>
          <span
            className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-extrabold ${syncRunStatusBadge(lastRun?.status)}`}
          >
            {lastRun?.status ?? "NEVER SYNCED"}
          </span>
          {lastRun?.trigger_source && (
            <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-semibold text-[#686B78] ring-1 ring-[#EAECEF]">
              {lastRun.trigger_source}
            </span>
          )}
          {lastRun?.finished_at && (
            <span className="text-[11px] text-[#686B78] tabular-nums">
              Last synced: {new Date(lastRun.finished_at).toLocaleString()}
            </span>
          )}
        </div>
        {lastRun ? (
          <p className="text-[11px] text-[#374151] tabular-nums">
            Fetched: <strong>{lastRun.fetched_count}</strong> &bull; Matched Orders:{" "}
            <strong>{lastRun.matched_orders_count}</strong> &bull; Inbound Gateway UTRs:{" "}
            <strong>{lastRun.gateway_utrs_recorded}</strong> &bull; Outgoing Split UTRs:{" "}
            <strong>{lastRun.merchant_utrs_recorded}</strong>
          </p>
        ) : (
          <p className="text-[11px] text-[#686B78]">
            Automated daily sync runs at 03:00 UTC (08:30 IST). Inbound gateway UTRs are tracked separately from outgoing restaurant payout UTRs.
          </p>
        )}
        {lastRun?.message && (
          <p className="text-[11px] text-[#686B78]">{lastRun.message}</p>
        )}
        {flaggedCount > 0 && (
          <p
            data-testid="flagged-customer-ref-warning"
            className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-bold text-amber-900"
          >
            <AlertTriangle className="size-3.5 shrink-0" />
            {flaggedCount} settled row{flaggedCount === 1 ? " matches" : "s match"} customer PayU ref — verify outgoing payout UTR
          </p>
        )}
      </div>
      <button
        type="button"
        data-testid="sync-payu-now-btn"
        onClick={onSyncNow}
        disabled={syncing}
        className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-[#00A859]/40 bg-white px-3 text-xs font-bold text-[#008F4C] hover:bg-[#00A859]/5 disabled:opacity-60"
      >
        {syncing ? (
          <Loader2 className="size-3.5 animate-spin" />
        ) : (
          <RefreshCw className="size-3.5" />
        )}
        Sync PayU Now
      </button>
    </div>
  );
}

export function AdminSettlementsTable({
  items,
  onMarkSettledClick,
}: {
  items: SettlementSplitItem[];
  onMarkSettledClick?: (item: SettlementSplitItem) => void;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[1120px] text-left text-xs">
        <thead>
          <tr className="border-b border-[#EAECEF] text-[11px] font-bold text-[#686B78]">
            <th className="py-2 pr-3">Order</th>
            <th className="py-2 pr-3">Restaurant &amp; Payout Details</th>
            <th className="py-2 pr-3">Mode</th>
            <th className="py-2 pr-3">Restaurant Share</th>
            <th className="py-2 pr-3">Driver + Tip</th>
            <th className="py-2 pr-3">Platform / GST</th>
            <th className="py-2 pr-3">Scan GPS</th>
            <th className="py-2 pr-3">Customer / Gateway (PayU &rarr; Food Direct)</th>
            <th className="py-2 pr-3">Outgoing Payout (Food Direct &rarr; Kitchen)</th>
            <th className="py-2 text-right">Action</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#EAECEF]">
          {items.map((item) => {
            const effectiveMode = resolveEffectiveSettlementMode(item);
            const destination = formatPayoutDestination(item);
            const splitConfirmed = isPayuSplitReleaseConfirmed(item);
            const statusCopy = getSettlementStatusCopy({
              settlement_mode: item.settlement_mode,
              has_payu_child_merchant_key: item.has_payu_child_merchant_key,
              payout_upi_id: item.payout_upi_id,
              payout_bank_last4: item.payout_bank_last4,
              payout_ifsc: item.payout_ifsc,
              payu_split_ref: item.payu_split_ref,
              restaurant_status: item.restaurant_status,
              settlement_utr: item.settlement_utr,
              settled_at: item.settled_at,
            });
            const canSettle =
              item.restaurant_status === "RELEASED_ON_QR_SCAN" ||
              (item.restaurant_status === "PAYU_RELEASE_REQUESTED" && Boolean(item.payu_split_ref));
            const customerPayuId =
              item.customer_payu_payment_id ?? item.gateway_payment_id ?? null;
            const gatewayStatus = item.gateway_settlement_status ?? "PENDING";
            const outgoingSourceLabel = formatOutgoingSourceLabel(
              item.outgoing_utr_source
            );

            return (
              <tr key={item.id}>
                <td className="py-3 pr-3 font-mono font-bold text-[#111827]">
                  {item.order_code}
                </td>
                <td className="py-3 pr-3">
                  <p className="font-bold text-[#111827]">
                    {item.restaurant_name}
                  </p>
                  {item.payout_account_holder && (
                    <p className="text-[10px] font-semibold text-[#374151]">
                      {item.payout_account_holder}
                    </p>
                  )}
                  <p className="text-[10px] text-[#686B78]">{destination}</p>
                </td>
                <td className="py-3 pr-3">
                  <span
                    className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      effectiveMode === "payu_split"
                        ? "bg-blue-50 text-blue-700"
                        : "bg-[#F4F5F7] text-[#374151]"
                    }`}
                  >
                    {effectiveMode === "payu_split"
                      ? "PayU Split"
                      : "Ledger Manual"}
                  </span>
                </td>
                <td className="py-3 pr-3 font-extrabold text-[#111827] tabular-nums">
                  {formatINR(item.restaurant_amount_paise)}
                </td>
                <td className="py-3 pr-3 tabular-nums">
                  <p className="font-bold text-[#111827]">
                    {formatINR(item.driver_delivery_paise + item.driver_tip_paise)}
                  </p>
                  {item.driver_tip_paise > 0 && (
                    <p className="text-[10px] font-bold text-[#008F4C]">
                      incl. {formatINR(item.driver_tip_paise)} tip
                    </p>
                  )}
                  <p className="text-[10px] text-[#686B78]">{item.driver_status}</p>
                </td>
                <td className="py-3 pr-3 text-[#686B78] tabular-nums">
                  {formatINR(item.platform_fee_paise)}
                </td>
                <td className="py-3 pr-3 text-[11px]">
                  {item.qr_scan_distance_m !== null ? (
                    <span
                      className={
                        item.qr_proximity_flagged
                          ? "font-bold text-[#D97706]"
                          : "text-[#008F4C]"
                      }
                    >
                      {item.qr_scan_distance_m}m
                      {item.qr_proximity_flagged ? " (flagged)" : ""}
                    </span>
                  ) : (
                    <span className="text-[#686B78]">
                      {item.qr_scanned_at ? "No GPS" : "—"}
                    </span>
                  )}
                </td>
                <td className="py-3 pr-3">
                  <span
                    className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-extrabold ${gatewayStatusBadge(gatewayStatus)}`}
                  >
                    {gatewayStatus}
                  </span>
                  {customerPayuId ? (
                    <p className="mt-0.5 font-mono text-[10px] text-[#374151]">
                      PayU ID: {customerPayuId}
                    </p>
                  ) : (
                    <p className="mt-0.5 text-[10px] text-[#686B78]">
                      PayU ID: —
                    </p>
                  )}
                  {item.gateway_settlement_utr ? (
                    <p className="mt-0.5 font-mono text-[10px] font-bold text-[#111827]">
                      Inbound UTR: {item.gateway_settlement_utr}
                    </p>
                  ) : (
                    <p className="mt-0.5 text-[10px] text-[#686B78]">
                      Inbound UTR pending
                    </p>
                  )}
                  {item.gateway_synced_at && (
                    <p className="mt-0.5 text-[10px] text-[#686B78] tabular-nums">
                      Synced: {new Date(item.gateway_synced_at).toLocaleString()}
                    </p>
                  )}
                </td>
                <td className="py-3 pr-3">
                  <span
                    className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-extrabold ${splitStatusBadge(item.restaurant_status)}`}
                  >
                    {statusCopy.badgeLabel}
                  </span>
                  <p className="mt-0.5 max-w-[240px] text-[10px] text-[#686B78]">
                    {statusCopy.detail}
                  </p>
                  {splitConfirmed && item.payu_split_ref && (
                    <p className="mt-0.5 font-mono text-[10px] text-blue-700">
                      Split Ref: {item.payu_split_ref}
                    </p>
                  )}
                  {item.settlement_utr && (
                    <p className="mt-0.5 font-mono text-[10px] font-bold text-[#111827]">
                      UTR: {item.settlement_utr}
                    </p>
                  )}
                  {outgoingSourceLabel && (
                    <span className="mt-0.5 inline-block rounded bg-[#F4F5F7] px-1.5 py-0.5 text-[9px] font-semibold text-[#374151]">
                      {outgoingSourceLabel}
                    </span>
                  )}
                  {item.outgoing_utr_matches_customer_ref && (
                    <p
                      data-testid="outgoing-utr-mismatch-badge"
                      className="mt-1 inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-900"
                    >
                      <AlertTriangle className="size-3 shrink-0" />
                      Matches Customer PayU Ref — Verify Outgoing Payout UTR
                    </p>
                  )}
                  {item.settled_at && (
                    <p className="mt-0.5 text-[10px] text-[#008F4C] tabular-nums">
                      Settled: {new Date(item.settled_at).toLocaleString()}
                    </p>
                  )}
                </td>
                <td className="py-3 text-right">
                  {canSettle ? (
                    <button
                      type="button"
                      onClick={() => onMarkSettledClick?.(item)}
                      className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#00A859] px-2.5 text-[11px] font-bold text-white hover:bg-[#008F4C]"
                    >
                      Mark Settled (UTR)
                    </button>
                  ) : item.restaurant_status === "SETTLED" ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#008F4C]">
                      <CheckCircle2 className="size-3.5" /> Done
                    </span>
                  ) : (
                    <span className="text-[#686B78]">—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function AdminRestaurantSettlementsSection({
  onSettled,
}: {
  onSettled?: () => void;
}) {
  const [items, setItems] = useState<SettlementSplitItem[]>([]);
  const [payuSync, setPayuSync] = useState<PayuSettlementSyncSummaryLike | null>(
    null
  );
  const [syncing, setSyncing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<string>("ALL");
  const [search, setSearch] = useState("");
  const [target, setTarget] = useState<SettlementSplitItem | null>(null);
  const [utr, setUtr] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = filter !== "ALL" ? `?status=${encodeURIComponent(filter)}` : "";
      const res = await fetch(`/api/admin/settlements${qs}`, { cache: "no-store" });
      const json = (await res.json()) as {
        settlements?: SettlementSplitItem[];
        payu_sync?: PayuSettlementSyncSummaryLike | null;
        error?: string;
      };
      if (!res.ok) {
        setError(json.error ?? "Failed to load restaurant settlements.");
        return;
      }
      setItems(json.settlements ?? []);
      if (json.payu_sync !== undefined) {
        setPayuSync(json.payu_sync ?? null);
      }
    } catch {
      setError("Network error loading restaurant settlements.");
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSyncPayuNow = useCallback(async () => {
    setSyncing(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/settlements/sync-payu", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(json.error ?? "Failed to sync PayU settlements.");
        return;
      }
      await load();
    } catch {
      setError("Network error syncing PayU settlements.");
    } finally {
      setSyncing(false);
    }
  }, [load]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.order_code.toLowerCase().includes(q) ||
        item.restaurant_name.toLowerCase().includes(q) ||
        (item.settlement_utr ?? "").toLowerCase().includes(q) ||
        (item.gateway_settlement_utr ?? "").toLowerCase().includes(q) ||
        (item.customer_payu_payment_id ?? "").toLowerCase().includes(q) ||
        (item.payout_upi_id ?? "").toLowerCase().includes(q)
    );
  }, [items, search]);

  const targetCustomerPayuRef =
    target?.customer_payu_payment_id ?? target?.gateway_payment_id ?? null;
  const targetGatewayUtr = target?.gateway_settlement_utr ?? null;
  const utrMatchesCustomerOrGateway = useMemo(() => {
    const trimmed = utr.trim().toLowerCase();
    if (!trimmed) return false;
    return [targetCustomerPayuRef, targetGatewayUtr]
      .filter((ref): ref is string => Boolean(ref && ref.trim()))
      .some((ref) => ref.trim().toLowerCase() === trimmed);
  }, [utr, targetCustomerPayuRef, targetGatewayUtr]);

  async function handleMarkSettled() {
    if (!target || utr.trim().length < 4 || utrMatchesCustomerOrGateway) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/settlements/${target.id}/settle`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settlement_utr: utr.trim() }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(json.error ?? "Failed to mark settlement as settled.");
        return;
      }
      setTarget(null);
      setUtr("");
      await load();
      onSettled?.();
    } catch {
      setError("Network error marking settlement.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-4 rounded-2xl border border-[#EAECEF] bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-extrabold text-[#111827]">
            Restaurant Settlements (Pickup QR Queue)
          </h2>
          <p className="text-xs text-[#686B78]">
            Manual ledger settlements are queued on pickup QR scan and completed here with outgoing bank payout UTR + settled timestamp. Inbound PayU gateway settlements are tracked separately.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[#686B78]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search order, kitchen, UTR, PayU ID..."
              aria-label="Search restaurant settlements"
              className="h-8 w-56 rounded-lg border border-[#EAECEF] bg-white pl-8 pr-2.5 text-xs text-[#111827] placeholder:text-[#686B78]"
            />
          </div>
          <Link
            href="/admin#restaurant-qr-stickers"
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#00A859]/40 bg-[#00A859]/5 px-3 text-xs font-bold text-[#008F4C] hover:bg-[#00A859]/10"
          >
            <QrCode className="size-3.5" />
            Restaurant QRs
          </Link>
          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            aria-label="Filter settlements by status"
            className="h-8 rounded-lg border border-[#EAECEF] bg-white px-2 text-xs font-semibold text-[#111827]"
          >
            <option value="ALL">All Splits</option>
            <option value="RELEASED_ON_QR_SCAN">Queued for Manual Settlement (QR Scanned)</option>
            <option value="PAYU_RELEASE_REQUESTED">PayU Split Release Requested</option>
            <option value="HELD_PENDING_PICKUP">Held Pending Pickup</option>
            <option value="SETTLED">Settled</option>
            <option value="REFUNDED_REVERSED">Refunded / Reversed</option>
          </select>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#EAECEF] bg-white px-2.5 text-xs font-bold text-[#111827] hover:bg-[#F4F5F7]"
          >
            {loading ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            Refresh
          </button>
        </div>
      </div>

      <PayuSettlementSyncBanner
        summary={payuSync}
        syncing={syncing}
        onSyncNow={() => void handleSyncPayuNow()}
      />

      {error && (
        <div className="rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-3 py-2 text-xs font-semibold text-[#D32F2F]">
          {error}
        </div>
      )}

      {loading && items.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-8 text-xs text-[#686B78]">
          <Loader2 className="size-4 animate-spin text-[#00A859]" />
          Loading settlement splits...
        </div>
      ) : filteredItems.length === 0 ? (
        <p className="rounded-xl bg-[#F9FAFB] px-4 py-6 text-center text-xs text-[#686B78]">
          No settlement splits match this filter yet.
        </p>
      ) : (
        <AdminSettlementsTable
          items={filteredItems}
          onMarkSettledClick={(item) => {
            setTarget(item);
            setUtr("");
          }}
        />
      )}

      {target && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-md space-y-4 rounded-2xl bg-white p-5 shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-extrabold text-[#111827]">
                  Mark Settled — {target.order_code}
                </h3>
                <p className="text-xs text-[#686B78]">
                  {target.restaurant_name} &bull;{" "}
                  <strong className="text-[#111827]">
                    {formatINR(target.restaurant_amount_paise)}
                  </strong>
                </p>
                <div className="mt-2 rounded-lg bg-[#F4F5F7] px-3 py-2 text-[11px] text-[#374151]">
                  {target.payout_account_holder && (
                    <p className="font-bold text-[#111827]">
                      {target.payout_account_holder}
                    </p>
                  )}
                  <p>{formatPayoutDestination(target)}</p>
                </div>
                {(targetCustomerPayuRef || targetGatewayUtr) && (
                  <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                    {targetCustomerPayuRef && (
                      <p className="font-mono font-bold">
                        Customer PayU Ref: {targetCustomerPayuRef}
                      </p>
                    )}
                    {targetGatewayUtr && (
                      <p className="font-mono">
                        Inbound Gateway UTR: {targetGatewayUtr}
                      </p>
                    )}
                    <p className="mt-0.5 text-[10px]">
                      Do not reuse these refs — enter the outgoing bank payout UTR sent to the restaurant.
                    </p>
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => !saving && setTarget(null)}
                aria-label="Close modal"
                className="rounded-lg p-1 text-[#686B78] hover:bg-[#F4F5F7]"
              >
                <X className="size-4" />
              </button>
            </div>
            <div>
              <label
                htmlFor="settlement-utr-input"
                className="mb-1 block text-xs font-bold text-[#111827]"
              >
                Outgoing Bank Payout UTR / Reference Number
              </label>
              <input
                id="settlement-utr-input"
                value={utr}
                onChange={(e) => setUtr(e.target.value)}
                placeholder="e.g. UTR1234567890"
                className="h-10 w-full rounded-xl border border-[#EAECEF] px-3 font-mono text-sm text-[#111827] focus:border-[#00A859] focus:outline-none"
              />
              {utrMatchesCustomerOrGateway && (
                <p className="mt-1 text-[11px] font-semibold text-[#D32F2F]">
                  This matches the customer PayU ref or inbound gateway UTR. Enter the outgoing restaurant payout UTR instead.
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => setTarget(null)}
                className="h-9 rounded-xl border border-[#EAECEF] px-4 text-xs font-bold text-[#111827]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving || utr.trim().length < 4 || utrMatchesCustomerOrGateway}
                onClick={() => void handleMarkSettled()}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#00A859] px-4 text-xs font-bold text-white hover:bg-[#008F4C] disabled:opacity-50"
              >
                {saving && <Loader2 className="size-3.5 animate-spin" />}
                Confirm Settled
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
