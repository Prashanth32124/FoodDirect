"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Loader2, Navigation, RefreshCw, Search } from "lucide-react";
import { ConfirmActionModal } from "@/components/admin/ConfirmActionModal";
import { buildAdminOrdersQueryParams } from "@/lib/admin-helpers";
import {
  buildGoogleMapsTwoWheelerUrl,
  formatAccuracyBadge,
  hasStructuredAddress,
  isNullIsland,
  type LocationSource,
} from "@/lib/delivery-address";
import { formatINR } from "@/lib/money";
import { getSettlementStatusCopy } from "@/lib/settlement-display";

interface AdminPayoutSummary {
  id: string;
  status: string;
  amount_paise: number;
  pg_transfer_ref: string | null;
  idempotency_key: string;
  retry_count: number;
}

interface AdminSettlementSplitSummary {
  id: string;
  restaurant_status: string;
  driver_status: string;
  restaurant_amount_paise: number;
  payu_split_ref: string | null;
  settlement_utr: string | null;
  settled_at: string | null;
  qr_scanned_at: string | null;
}

interface AdminOrderItem {
  id: string;
  order_code: string;
  status: string;
  delivery_address: string;
  delivery_lat?: number | null;
  delivery_lng?: number | null;
  house_flat_no?: string | null;
  building_street?: string | null;
  landmark?: string | null;
  area_locality?: string | null;
  city?: string | null;
  pincode?: string | null;
  delivery_accuracy_m?: number | null;
  location_source?: LocationSource | null;
  distance_meters: number;
  food_subtotal_paise: number;
  delivery_fee_paise: number;
  platform_fee_paise: number;
  wallet_used_paise: number;
  upi_paid_paise: number;
  total_paise: number;
  cancel_stage: string | null;
  pickup_bill_photo_url?: string | null;
  handover_photo_url?: string | null;
  dispute_open_bag_photo_url?: string | null;
  handover_mode?: string | null;
  merchant_ready_at?: string | null;
  created_at: string;
  item_count: number;
  restaurant: {
    id: string;
    name: string;
    area: string;
    settlement_mode?: string | null;
    has_payu_child_merchant_key?: boolean | null;
    payout_upi_id?: string | null;
    payout_bank_last4?: string | null;
    payout_ifsc?: string | null;
  } | null;
  customer: { id: string; full_name: string | null; phone: string } | null;
  driver: { id: string; full_name: string | null; phone: string } | null;
  payout: AdminPayoutSummary | null;
  payout_transfers?: AdminPayoutSummary[];
  settlement_split?: AdminSettlementSplitSummary | null;
}

const FILTER_PILLS = [
  { key: "ALL", label: "All" },
  { key: "ACTIVE", label: "Active" },
  { key: "PAID_ESCROW", label: "Paid Escrow" },
  { key: "CONFIRMED", label: "Confirmed" },
  { key: "DRIVER_ASSIGNED", label: "Driver Assigned" },
  { key: "DRIVER_AT_RESTAURANT", label: "At Restaurant" },
  { key: "QR_SCANNED_PAID", label: "QR Verified" },
  { key: "OUT_FOR_DELIVERY", label: "Out for Delivery" },
  { key: "DELIVERED", label: "Delivered" },
  { key: "CANCELLED", label: "Cancelled" },
];

const ORDERS_PAGE_SIZE = 50;
const READY_ELIGIBLE_STATUSES = new Set([
  "CONFIRMED",
  "DRIVER_ASSIGNED",
  "DRIVER_AT_RESTAURANT",
]);

function orderStatusPillClass(status: string): string {
  if (
    status === "DELIVERED" ||
    status === "PAID_ESCROW" ||
    status === "CONFIRMED"
  ) {
    return "bg-[#1BA672]/10 text-[#1BA672]";
  }
  if (status.startsWith("CANCELLED")) {
    return "bg-[#D32F2F]/10 text-[#D32F2F]";
  }
  if (status === "CREATED") {
    return "bg-[#F4F5F7] text-[#686B78]";
  }
  return "bg-[#00A859]/10 text-[#008F4C]";
}

export function OrdersClient() {
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [orders, setOrders] = useState<AdminOrderItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actingOrderId, setActingOrderId] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<AdminOrderItem | null>(null);
  const [rejectSubmitting, setRejectSubmitting] = useState(false);
  const [rejectError, setRejectError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  const loadOrders = useCallback(
    async (opts?: { silent?: boolean; appendOffset?: number }) => {
      const silent = Boolean(opts?.silent);
      const appendOffset = opts?.appendOffset ?? 0;
      if ((silent || appendOffset > 0) && inFlightRef.current) return;
      inFlightRef.current = true;
      if (appendOffset > 0) {
        setLoadingMore(true);
      } else if (!silent) {
        setLoading(true);
      }
      setError(null);
      try {
        const qs = buildAdminOrdersQueryParams({
          status: statusFilter,
          search: debouncedSearch,
          limit: ORDERS_PAGE_SIZE,
          offset: appendOffset,
        });

        const res = await fetch(`/api/admin/orders?${qs}`, {
          cache: "no-store",
        });
        const json = await res.json();
        if (!res.ok) {
          throw new Error(json.error ?? "Failed to load orders.");
        }
        const incoming = (json.orders ?? []) as AdminOrderItem[];
        setHasMore(Boolean(json.has_more));
        if (appendOffset > 0) {
          setOrders((prev) => {
            const seen = new Set(prev.map((o) => o.id));
            return [...prev, ...incoming.filter((o) => !seen.has(o.id))];
          });
        } else {
          setOrders(incoming);
        }
      } catch (err) {
        if (!silent) {
          setError(
            err instanceof Error ? err.message : "Failed to load orders."
          );
        }
      } finally {
        inFlightRef.current = false;
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [statusFilter, debouncedSearch]
  );

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  useEffect(() => {
    if (!autoRefresh || orders.length > ORDERS_PAGE_SIZE || rejectTarget) return;
    const intervalId = setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadOrders({ silent: true });
      }
    }, 15_000);
    return () => clearInterval(intervalId);
  }, [autoRefresh, orders.length, rejectTarget, loadOrders]);

  async function runMerchantOverride(
    order: AdminOrderItem,
    action: "accept" | "reject" | "mark_ready",
    rejectReason?: string
  ) {
    setError(null);
    setNotice(null);
    if (action === "reject") {
      setRejectError(null);
      setRejectSubmitting(true);
    } else {
      setActingOrderId(order.id);
    }

    try {
      const res = await fetch(
        `/api/admin/orders/${encodeURIComponent(order.id)}/merchant-action`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            ...(action === "reject" && rejectReason?.trim()
              ? { reject_reason: rejectReason.trim() }
              : {}),
          }),
        }
      );
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        refunded_paise?: number;
        already_ready?: boolean;
      };
      if (!res.ok) {
        const message = json.error ?? "Failed to update order status.";
        if (action === "reject") {
          setRejectError(message);
        } else {
          setError(message);
        }
        return;
      }

      if (action === "accept") {
        setNotice(`Accepted ${order.order_code} on behalf of ${order.restaurant?.name ?? "restaurant"}.`);
      } else if (action === "reject") {
        setRejectTarget(null);
        setNotice(
          `Rejected ${order.order_code} and triggered wallet refund (${formatINR(json.refunded_paise ?? order.total_paise)}).`
        );
      } else {
        setNotice(
          json.already_ready
            ? `${order.order_code} was already marked ready.`
            : `Marked ${order.order_code} ready for pickup.`
        );
      }
      await loadOrders({ silent: true });
    } catch {
      const msg = "Network error executing merchant override.";
      if (action === "reject") {
        setRejectError(msg);
      } else {
        setError(msg);
      }
    } finally {
      setActingOrderId(null);
      setRejectSubmitting(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[#111827]">
            Live Order Monitor
          </h1>
          <p className="mt-0.5 text-[13px] text-[#686B78]">
            Inspect active deliveries, escrow splits, assigned drivers, and
            restaurant settlements.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setAutoRefresh((v) => !v)}
            aria-pressed={autoRefresh}
            className={`inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-[12px] font-bold transition-colors ${
              autoRefresh
                ? "border-[#00A859]/30 bg-[#00A859]/10 text-[#008F4C]"
                : "border-[#EAECEF] bg-white text-[#686B78]"
            }`}
          >
            <span>Auto-refresh (15s): {autoRefresh ? "ON" : "OFF"}</span>
          </button>
          <button
            type="button"
            onClick={() => void loadOrders()}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
          >
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Filters & Search */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-1.5">
          {FILTER_PILLS.map((pill) => (
            <button
              key={pill.key}
              type="button"
              onClick={() => setStatusFilter(pill.key)}
              className={`rounded-full border px-3 py-1.5 text-[12px] font-bold transition-colors ${
                statusFilter === pill.key
                  ? "border-[#111827] bg-[#111827] text-white"
                  : "border-[#EAECEF] bg-white text-[#111827] hover:bg-[#F4F5F7]"
              }`}
            >
              {pill.label}
            </button>
          ))}
        </div>

        <div className="relative w-full shrink-0 sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[#686B78]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search orders by order code"
            placeholder="Search order code..."
            className="h-9 w-full rounded-xl bg-[#F4F5F7] pl-9 pr-3 text-[12px] font-medium text-[#111827] placeholder:text-[#686B78] focus:outline-none focus:ring-2 focus:ring-[#00A859]/30"
          />
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-4 py-3 text-[13px] font-medium text-[#D32F2F]">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-[#00A859]/25 bg-[#00A859]/10 px-4 py-3 text-[13px] font-semibold text-[#008F4C]">
          {notice}
        </div>
      )}

      {/* Orders Table */}
      <div className="overflow-hidden rounded-2xl border border-[#EAECEF] bg-white">
        {loading ? (
          <div className="space-y-3 p-4">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="h-12 animate-pulse rounded-xl bg-[#F4F5F7]"
              />
            ))}
          </div>
        ) : orders.length === 0 ? (
          <p className="py-12 text-center text-[13px] text-[#686B78]">
            No orders match the current filter.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="sticky top-0 border-b border-[#EAECEF] bg-[#F4F5F7] text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
                <tr>
                  <th className="px-4 py-3">Order ID</th>
                  <th className="px-4 py-3">Restaurant</th>
                  <th className="px-4 py-3">Customer / Driver</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Payout</th>
                  <th className="px-4 py-3 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAECEF]">
                {orders.map((order) => {
                  const isExpanded = expandedId === order.id;
                  return (
                    <Fragment key={order.id}>
                      <tr
                        onClick={() =>
                          setExpandedId(isExpanded ? null : order.id)
                        }
                        className="cursor-pointer hover:bg-[#F9FAFB]"
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5">
                            {isExpanded ? (
                              <ChevronUp className="size-3.5 text-[#686B78]" />
                            ) : (
                              <ChevronDown className="size-3.5 text-[#686B78]" />
                            )}
                            <span className="font-mono text-[12px] font-bold text-[#111827] tabular-nums">
                              {order.order_code}
                            </span>
                          </div>
                          <p className="pl-5 text-[11px] text-[#686B78] tabular-nums">
                            {new Date(order.created_at).toLocaleString()}
                          </p>
                        </td>
                        <td className="px-4 py-3">
                          <p className="font-semibold text-[#111827]">
                            {order.restaurant?.name ?? "Restaurant"}
                          </p>
                          <p className="text-[11px] text-[#686B78] tabular-nums">
                            {order.item_count} items
                          </p>
                        </td>
                        <td className="px-4 py-3 text-[12px] text-[#686B78] tabular-nums">
                          <p className="text-[#111827]">
                            {order.customer?.phone ?? "—"}
                          </p>
                          <p>
                            {order.driver
                              ? `Rider: ${order.driver.phone}`
                              : "Rider: Unassigned"}
                          </p>
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-bold ${orderStatusPillClass(
                              order.status
                            )}`}
                          >
                            {order.status}
                          </span>
                          {order.handover_mode && (
                            <span className="mt-1 block text-[10px] font-bold text-[#686B78]">
                              {order.handover_mode}
                            </span>
                          )}
                          {order.status === "PAID_ESCROW" && (
                            <div
                              className="mt-1.5 flex flex-wrap gap-1"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                disabled={actingOrderId === order.id}
                                onClick={() =>
                                  void runMerchantOverride(order, "accept")
                                }
                                className="rounded-md bg-[#00A859] px-2 py-0.5 text-[10px] font-bold text-white hover:bg-[#008F4C] disabled:opacity-50"
                              >
                                {actingOrderId === order.id ? "..." : "Accept"}
                              </button>
                              <button
                                type="button"
                                disabled={actingOrderId === order.id}
                                onClick={() => {
                                  setRejectError(null);
                                  setRejectTarget(order);
                                }}
                                className="rounded-md border border-[#D32F2F]/35 bg-white px-2 py-0.5 text-[10px] font-bold text-[#D32F2F] hover:bg-[#D32F2F]/5 disabled:opacity-50"
                              >
                                Reject
                              </button>
                            </div>
                          )}
                          {READY_ELIGIBLE_STATUSES.has(order.status) && (
                            <div
                              className="mt-1.5 flex flex-wrap gap-1"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {order.merchant_ready_at ? (
                                <span className="inline-flex rounded-md border border-[#00A859]/25 bg-[#00A859]/10 px-2 py-0.5 text-[10px] font-bold text-[#008F4C]">
                                  Ready ✓
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={actingOrderId === order.id}
                                  onClick={() =>
                                    void runMerchantOverride(
                                      order,
                                      "mark_ready"
                                    )
                                  }
                                  className="rounded-md bg-[#111827] px-2 py-0.5 text-[10px] font-bold text-white hover:bg-[#1F2937] disabled:opacity-50"
                                >
                                  {actingOrderId === order.id
                                    ? "..."
                                    : "Mark Ready"}
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-[12px]">
                          {order.settlement_split ? (
                            (() => {
                              const copy = getSettlementStatusCopy({
                                order_status: order.status,
                                qr_scanned_at:
                                  order.settlement_split.qr_scanned_at,
                                settlement_mode:
                                  order.restaurant?.settlement_mode ??
                                  "ledger_manual",
                                has_payu_child_merchant_key:
                                  order.restaurant?.has_payu_child_merchant_key ??
                                  false,
                                payout_upi_id:
                                  order.restaurant?.payout_upi_id ?? null,
                                payout_bank_last4:
                                  order.restaurant?.payout_bank_last4 ?? null,
                                payout_ifsc:
                                  order.restaurant?.payout_ifsc ?? null,
                                payu_split_ref:
                                  order.settlement_split.payu_split_ref,
                                restaurant_status:
                                  order.settlement_split.restaurant_status,
                                settlement_utr:
                                  order.settlement_split.settlement_utr,
                                settled_at: order.settlement_split.settled_at,
                              });
                              return (
                                <span
                                  className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                    order.settlement_split.restaurant_status ===
                                    "SETTLED"
                                      ? "bg-[#1BA672]/10 text-[#1BA672]"
                                      : order.settlement_split
                                            .restaurant_status ===
                                          "REFUNDED_REVERSED"
                                        ? "bg-[#D32F2F]/10 text-[#D32F2F]"
                                        : order.settlement_split
                                              .restaurant_status ===
                                            "HELD_PENDING_PICKUP"
                                          ? "bg-[#F4F5F7] text-[#686B78]"
                                          : "bg-[#FEF3C7] text-[#92400E]"
                                  }`}
                                >
                                  {copy.badgeLabel}
                                </span>
                              );
                            })()
                          ) : order.payout ? (
                            <span
                              className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                order.payout.status === "SUCCESS" ||
                                order.payout.status === "MANUAL_PAID"
                                  ? "bg-[#1BA672]/10 text-[#1BA672]"
                                  : order.payout.status === "RETRY" ||
                                      order.payout.status === "FAILED"
                                    ? "bg-[#FF2E7E]/10 text-[#FF2E7E]"
                                    : "bg-[#F4F5F7] text-[#686B78]"
                              }`}
                            >
                              {order.payout.status}
                            </span>
                          ) : (
                            <span className="text-[#686B78]">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-extrabold text-[#111827] tabular-nums">
                          {formatINR(order.total_paise)}
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr className="bg-[#F4F5F7]/50">
                          <td colSpan={6} className="px-4 py-4">
                            <div className="grid grid-cols-1 gap-4 text-[12px] md:grid-cols-3">
                              <div className="space-y-1">
                                <p className="font-bold text-[#111827]">
                                  Payment Split
                                </p>
                                <p className="tabular-nums text-[#686B78]">
                                  Food:{" "}
                                  <strong className="text-[#111827]">
                                    {formatINR(order.food_subtotal_paise)}
                                  </strong>
                                </p>
                                <p className="tabular-nums text-[#686B78]">
                                  Delivery:{" "}
                                  <strong className="text-[#111827]">
                                    {formatINR(order.delivery_fee_paise)}
                                  </strong>
                                </p>
                                <p className="tabular-nums text-[#686B78]">
                                  Platform Fee:{" "}
                                  <strong className="text-[#00A859]">
                                    {formatINR(order.platform_fee_paise)}
                                  </strong>
                                </p>
                                <p className="tabular-nums text-[#686B78]">
                                  Wallet {formatINR(order.wallet_used_paise)} •
                                  UPI {formatINR(order.upi_paid_paise)}
                                </p>
                              </div>

                              <div className="space-y-1">
                                <p className="font-bold text-[#111827]">
                                  People &amp; Drop Address
                                </p>
                                <p className="text-[#686B78] tabular-nums">
                                  Customer:{" "}
                                  {order.customer?.full_name ?? "Customer"} (
                                  {order.customer?.phone ?? "—"})
                                </p>
                                <p className="text-[#686B78] tabular-nums">
                                  Driver:{" "}
                                  {order.driver
                                    ? `${
                                        order.driver.full_name ?? "Driver"
                                      } (${order.driver.phone})`
                                    : "Unassigned"}
                                </p>
                                {hasStructuredAddress(order) ? (
                                  <div className="mt-1 space-y-0.5 rounded-lg border border-[#EAECEF] bg-white p-2 text-[11px] text-[#111827]">
                                    <p className="font-bold">
                                      {[order.house_flat_no, order.building_street]
                                        .filter(Boolean)
                                        .join(", ")}
                                    </p>
                                    {order.landmark && (
                                      <p className="font-semibold text-[#008F4C]">
                                        Landmark: {order.landmark}
                                      </p>
                                    )}
                                    <p className="text-[#686B78]">
                                      {[
                                        order.area_locality,
                                        order.city,
                                        order.pincode,
                                      ]
                                        .filter(Boolean)
                                        .join(", ")}
                                    </p>
                                  </div>
                                ) : (
                                  <p className="text-[#686B78]">
                                    {order.delivery_address}
                                  </p>
                                )}
                                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                                  <span className="inline-flex rounded-full border border-[#EAECEF] bg-white px-2 py-0.5 text-[10px] font-bold text-[#111827]">
                                    {formatAccuracyBadge(
                                      order.delivery_accuracy_m,
                                      order.location_source
                                    )}
                                  </span>
                                  {typeof order.delivery_lat === "number" &&
                                    typeof order.delivery_lng === "number" &&
                                    !isNullIsland(
                                      order.delivery_lat,
                                      order.delivery_lng
                                    ) && (
                                      <a
                                        href={buildGoogleMapsTwoWheelerUrl(
                                          order.delivery_lat,
                                          order.delivery_lng
                                        )}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="inline-flex items-center gap-1 rounded-full border border-[#00A859]/30 bg-[#00A859]/10 px-2.5 py-0.5 text-[10px] font-bold text-[#008F4C] hover:bg-[#00A859]/15"
                                      >
                                        <Navigation className="size-3" />
                                        <span>Open in Google Maps</span>
                                      </a>
                                    )}
                                </div>
                              </div>

                              <div className="space-y-2">
                                <p className="font-bold text-[#111827]">
                                  Settlement &amp; Payouts
                                </p>
                                {order.settlement_split &&
                                  (() => {
                                    const copy = getSettlementStatusCopy({
                                      order_status: order.status,
                                      qr_scanned_at:
                                        order.settlement_split.qr_scanned_at,
                                      settlement_mode:
                                        order.restaurant?.settlement_mode ??
                                        "ledger_manual",
                                      has_payu_child_merchant_key:
                                        order.restaurant
                                          ?.has_payu_child_merchant_key ?? false,
                                      payout_upi_id:
                                        order.restaurant?.payout_upi_id ?? null,
                                      payout_bank_last4:
                                        order.restaurant?.payout_bank_last4 ??
                                        null,
                                      payout_ifsc:
                                        order.restaurant?.payout_ifsc ?? null,
                                      payu_split_ref:
                                        order.settlement_split.payu_split_ref,
                                      restaurant_status:
                                        order.settlement_split
                                          .restaurant_status,
                                      settlement_utr:
                                        order.settlement_split.settlement_utr,
                                      settled_at:
                                        order.settlement_split.settled_at,
                                    });
                                    return (
                                      <div className="rounded-lg border border-[#EAECEF] bg-white p-2 text-[11px]">
                                        <p className="font-bold text-[#111827]">
                                          {copy.badgeLabel}
                                        </p>
                                        <p className="text-[#686B78]">
                                          {copy.detail}
                                        </p>
                                        {copy.refLabel && (
                                          <p className="mt-0.5 font-mono text-[#111827]">
                                            {copy.refLabel}
                                          </p>
                                        )}
                                        {order.settlement_split.settled_at && (
                                          <p className="text-[#008F4C] tabular-nums">
                                            Settled:{" "}
                                            {new Date(
                                              order.settlement_split.settled_at
                                            ).toLocaleString()}
                                          </p>
                                        )}
                                      </div>
                                    );
                                  })()}
                                {(() => {
                                  const list =
                                    order.payout_transfers &&
                                    order.payout_transfers.length > 0
                                      ? order.payout_transfers
                                      : order.payout
                                        ? [order.payout]
                                        : [];
                                  if (list.length === 0) {
                                    return order.settlement_split ? null : (
                                      <p className="text-[#686B78]">
                                        No restaurant payout transfer yet.
                                      </p>
                                    );
                                  }
                                  return (
                                    <div className="space-y-2">
                                      {list.map((t) => (
                                        <div
                                          key={t.id}
                                          className="rounded-lg border border-[#EAECEF] bg-white p-2"
                                        >
                                          <p className="text-[#686B78]">
                                            Status:{" "}
                                            <strong className="text-[#111827]">
                                              {t.status}
                                            </strong>
                                          </p>
                                          <p className="tabular-nums text-[#686B78]">
                                            Amount:{" "}
                                            <strong className="text-[#111827]">
                                              {formatINR(t.amount_paise)}
                                            </strong>
                                          </p>
                                          <p className="font-mono text-[11px] text-[#686B78] tabular-nums">
                                            Ref: {t.pg_transfer_ref ?? "—"}
                                          </p>
                                          <p className="tabular-nums text-[#686B78]">
                                            Retries: {t.retry_count}
                                          </p>
                                        </div>
                                      ))}
                                    </div>
                                  );
                                })()}
                              </div>
                            </div>

                            {(order.pickup_bill_photo_url ||
                              order.handover_photo_url ||
                              order.dispute_open_bag_photo_url) && (
                              <div className="mt-4 grid grid-cols-1 gap-3 border-t border-[#EAECEF] pt-3 sm:grid-cols-3">
                                {[
                                  {
                                    label: "Photo 1: Pickup + Bill",
                                    url: order.pickup_bill_photo_url,
                                  },
                                  {
                                    label: "Photo 2: Handover",
                                    url: order.handover_photo_url,
                                  },
                                  {
                                    label: "Photo 3: Open-Bag Dispute",
                                    url: order.dispute_open_bag_photo_url,
                                  },
                                ].map((slot) => (
                                  <div key={slot.label} className="space-y-1">
                                    <p className="text-[11px] font-bold text-[#111827]">
                                      {slot.label}
                                    </p>
                                    {slot.url ? (
                                      <a
                                        href={slot.url}
                                        target="_blank"
                                        rel="noreferrer"
                                      >
                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                        <img
                                          src={slot.url}
                                          alt={slot.label}
                                          className="h-24 w-full rounded-lg border border-[#EAECEF] object-cover"
                                        />
                                      </a>
                                    ) : (
                                      <div className="flex h-24 items-center justify-center rounded-lg border border-dashed border-[#EAECEF] bg-white text-[10px] text-[#686B78]">
                                        None
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {hasMore && !loading && (
        <div className="flex justify-center">
          <button
            type="button"
            disabled={loadingMore}
            onClick={() => void loadOrders({ appendOffset: orders.length })}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[#EAECEF] bg-white px-5 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7] disabled:opacity-50"
          >
            {loadingMore && <Loader2 className="size-3.5 animate-spin" />}
            <span>{loadingMore ? "Loading..." : "Load More Orders"}</span>
          </button>
        </div>
      )}

      <ConfirmActionModal
        open={Boolean(rejectTarget)}
        title={`Reject Order ${rejectTarget?.order_code ?? ""}?`}
        description="This cancels the order on behalf of the restaurant and immediately refunds the customer's wallet under the standard Stage-1 refund flow."
        details={
          rejectTarget
            ? [
                {
                  label: "Restaurant",
                  value: rejectTarget.restaurant?.name ?? "Restaurant",
                },
                {
                  label: "Refund Amount",
                  value: formatINR(rejectTarget.total_paise),
                },
              ]
            : undefined
        }
        confirmLabel="Reject & Refund"
        tone="danger"
        reasonLabel="Reason (optional)"
        reasonPlaceholder="Out of stock / kitchen closed..."
        submitting={rejectSubmitting}
        error={rejectError}
        onCancel={() => {
          setRejectTarget(null);
          setRejectError(null);
        }}
        onConfirm={async (reason) => {
          if (!rejectTarget) return;
          await runMerchantOverride(rejectTarget, "reject", reason);
        }}
      />
    </div>
  );
}
