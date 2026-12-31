"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CheckCircle2, Loader2, QrCode, RefreshCw, X } from "lucide-react";
import { formatINR } from "@/lib/money";

interface SettlementSplitItem {
  id: string;
  order_id: string;
  order_code: string;
  order_status: string | null;
  restaurant_id: string;
  restaurant_name: string;
  restaurant_area: string;
  settlement_mode: string;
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

export function AdminRestaurantSettlementsSection() {
  const [items, setItems] = useState<SettlementSplitItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<string>("ALL");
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
        error?: string;
      };
      if (!res.ok) {
        setError(json.error ?? "Failed to load restaurant settlements.");
        return;
      }
      setItems(json.settlements ?? []);
    } catch {
      setError("Network error loading restaurant settlements.");
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleMarkSettled() {
    if (!target || utr.trim().length < 4) return;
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
            Restaurant Settlements (QR-Released)
          </h2>
          <p className="text-xs text-[#686B78]">
            Atomic 3-way splits held until pickup QR scan (restaurant) and Delivery OTP (driver + 100% tip).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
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
            <option value="RELEASED_ON_QR_SCAN">Released (QR Scan)</option>
            <option value="PAYU_RELEASE_REQUESTED">PayU Split Requested</option>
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
      ) : items.length === 0 ? (
        <p className="rounded-xl bg-[#F9FAFB] px-4 py-6 text-center text-xs text-[#686B78]">
          No settlement splits match this filter yet.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] text-left text-xs">
            <thead>
              <tr className="border-b border-[#EAECEF] text-[11px] font-bold text-[#686B78]">
                <th className="py-2 pr-3">Order</th>
                <th className="py-2 pr-3">Restaurant</th>
                <th className="py-2 pr-3">Restaurant Share</th>
                <th className="py-2 pr-3">Driver + Tip</th>
                <th className="py-2 pr-3">Platform / GST</th>
                <th className="py-2 pr-3">Scan GPS</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EAECEF]">
              {items.map((item) => {
                const canSettle =
                  item.restaurant_status === "RELEASED_ON_QR_SCAN" ||
                  item.restaurant_status === "PAYU_RELEASE_REQUESTED";
                return (
                  <tr key={item.id}>
                    <td className="py-3 pr-3 font-mono font-bold text-[#111827]">
                      {item.order_code}
                    </td>
                    <td className="py-3 pr-3">
                      <p className="font-bold text-[#111827]">
                        {item.restaurant_name}
                      </p>
                      <p className="text-[10px] text-[#686B78]">
                        {item.payout_upi_id ??
                          (item.payout_bank_last4
                            ? `Bank XXXX${item.payout_bank_last4}`
                            : item.settlement_mode)}
                      </p>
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
                        className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-extrabold ${splitStatusBadge(item.restaurant_status)}`}
                      >
                        {item.restaurant_status}
                      </span>
                      {item.settlement_utr && (
                        <p className="mt-0.5 font-mono text-[10px] text-[#686B78]">
                          UTR: {item.settlement_utr}
                        </p>
                      )}
                    </td>
                    <td className="py-3 text-right">
                      {canSettle ? (
                        <button
                          type="button"
                          onClick={() => {
                            setTarget(item);
                            setUtr("");
                          }}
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
                UTR / Bank Reference Number
              </label>
              <input
                id="settlement-utr-input"
                value={utr}
                onChange={(e) => setUtr(e.target.value)}
                placeholder="e.g. UTR1234567890"
                className="h-10 w-full rounded-xl border border-[#EAECEF] px-3 text-sm font-mono text-[#111827] focus:border-[#00A859] focus:outline-none"
              />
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
                disabled={saving || utr.trim().length < 4}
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
