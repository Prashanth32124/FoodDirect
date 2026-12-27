"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Landmark,
  Phone,
  RefreshCw,
  ShieldAlert,
  Wallet,
  XCircle,
} from "lucide-react";
import { formatINR } from "@/lib/money";
import {
  ESCALATION_DESK_PHONE,
  ESCALATION_DESK_TEL,
} from "@/lib/support-constants";

interface PhotoMeta {
  lat?: number;
  lng?: number;
  captured_at?: string;
}

interface LinkedOrderEvidence {
  id: string;
  order_code: string;
  status: string;
  total_paise: number;
  handover_mode: string | null;
  pickup_bill_photo_url: string | null;
  pickup_photo_meta: PhotoMeta | null;
  handover_photo_url: string | null;
  handover_photo_meta: PhotoMeta | null;
  dispute_open_bag_photo_url: string | null;
  dispute_open_bag_photo_meta: PhotoMeta | null;
  otp_unlocked_at: string | null;
  otp_verified_at: string | null;
  driver_arrived_at: string | null;
}

interface AdminRefundTicket {
  id: string;
  order_id: string;
  issue_type: string;
  refund_amount_paise: number;
  destination: "WALLET" | "ORIGINAL_SOURCE";
  status: string;
  rrn_number: string | null;
  fault_party: string | null;
  claim_photo_url: string | null;
  claim_photo_meta: PhotoMeta | null;
  priority: number;
  notes: string | null;
  gateway_refund_id?: string | null;
  gateway_refund_meta?: {
    provider?: string;
    status?: string;
    failure_reason?: string;
  } | null;
  created_at: string;
  order: LinkedOrderEvidence | null;
  customer: { full_name: string | null; phone: string } | null;
  driver: { full_name: string | null; phone: string } | null;
}

interface AdminSupportTicket {
  id: string;
  order_id: string | null;
  category: string;
  priority: number;
  status: string;
  summary: string;
  created_at: string;
  order: LinkedOrderEvidence | null;
  reporter: { full_name: string | null; phone: string } | null;
  driver: { full_name: string | null; phone: string } | null;
}

interface OrderingHoursState {
  ordering_open: boolean;
  reason: string | null;
  support_open_time: string;
  support_close_time: string;
  last_checkout_time: string;
  checkout_cutoff_mins_before_close: number;
  ordering_paused_override: boolean;
  current_ist_time: string;
}

const FAULT_PARTIES = ["RESTAURANT", "RIDER", "PLATFORM", "CUSTOMER"] as const;

function EvidencePhotoSlot({
  label,
  url,
  meta,
}: {
  label: string;
  url: string | null | undefined;
  meta: PhotoMeta | null | undefined;
}) {
  return (
    <div className="space-y-1.5 rounded-xl border border-[#EAECEF] bg-white p-2.5">
      <p className="text-[11px] font-bold text-[#111827]">{label}</p>
      {url ? (
        <a href={url} target="_blank" rel="noreferrer" className="block">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={url}
            alt={label}
            className="h-36 w-full rounded-lg border border-[#EAECEF] object-cover"
          />
        </a>
      ) : (
        <div className="flex h-36 items-center justify-center rounded-lg border border-dashed border-[#EAECEF] bg-[#F4F5F7] text-[11px] font-medium text-[#686B78]">
          No photo uploaded
        </div>
      )}
      {meta && (
        <div className="space-y-0.5 text-[10px] text-[#686B78] tabular-nums">
          <p>
            GPS:{" "}
            {typeof meta.lat === "number" && typeof meta.lng === "number"
              ? `${meta.lat.toFixed(5)}, ${meta.lng.toFixed(5)}`
              : "—"}
          </p>
          <p>
            Time:{" "}
            {meta.captured_at
              ? new Date(meta.captured_at).toLocaleString()
              : "—"}
          </p>
        </div>
      )}
    </div>
  );
}

export function SupportClient() {
  const [refunds, setRefunds] = useState<AdminRefundTicket[]>([]);
  const [deadlocks, setDeadlocks] = useState<AdminSupportTicket[]>([]);
  const [supportTickets, setSupportTickets] = useState<AdminSupportTicket[]>([]);
  const [hours, setHours] = useState<OrderingHoursState | null>(null);

  const [openTime, setOpenTime] = useState("07:00");
  const [closeTime, setCloseTime] = useState("23:00");
  const [cutoffMins, setCutoffMins] = useState(30);
  const [pausedOverride, setPausedOverride] = useState(false);

  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rrnDrafts, setRrnDrafts] = useState<Record<string, string>>({});
  const [faultDrafts, setFaultDrafts] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/support", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to load support desk.");

      setRefunds((json.refund_tickets ?? []) as AdminRefundTicket[]);
      setDeadlocks((json.deadlock_alerts ?? []) as AdminSupportTicket[]);
      setSupportTickets((json.support_tickets ?? []) as AdminSupportTicket[]);
      const h = (json.ordering_hours ?? null) as OrderingHoursState | null;
      setHours(h);
      if (h) {
        setOpenTime(h.support_open_time);
        setCloseTime(h.support_close_time);
        setCutoffMins(h.checkout_cutoff_mins_before_close);
        setPausedOverride(h.ordering_paused_override);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load data.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function saveOrderingHours() {
    setBusyId("hours");
    setError(null);
    setMsg(null);
    try {
      const res = await fetch("/api/admin/settings/ordering-hours", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          support_open_time: openTime,
          support_close_time: closeTime,
          checkout_cutoff_mins_before_close: cutoffMins,
          ordering_paused_override: pausedOverride,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to save hours.");
      setHours(json.status as OrderingHoursState);
      setMsg("Support operating hours & 30-min checkout cutoff saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleForceClose(orderId: string) {
    setBusyId(`fc-${orderId}`);
    setError(null);
    setMsg(null);
    try {
      const res = await fetch(
        `/api/admin/orders/${encodeURIComponent(orderId)}/force-close`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            note: "Verified handover photo & force-closed by Admin Desk.",
          }),
        }
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Force-close failed.");
      setMsg(`Order ${json.order_code} force-closed (ADMIN_FORCE_CLOSED).`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Force-close failed.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleResolveRefund(
    ticket: AdminRefundTicket,
    action: "ASSIGN_FAULT_ONLY" | "REFUND_WALLET" | "REFUND_SOURCE" | "MARK_CREDITED" | "REJECT"
  ) {
    if (action === "REFUND_SOURCE") {
      const rrn = (rrnDrafts[ticket.id] ?? ticket.rrn_number ?? "").trim();
      if (!rrn) {
        setError(
          "Enter the real bank/gateway RRN before marking a source refund as INITIATED."
        );
        return;
      }
    }
    setBusyId(ticket.id);
    setError(null);
    setMsg(null);
    try {
      const res = await fetch(
        `/api/admin/refunds/${encodeURIComponent(ticket.id)}/resolve`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            fault_party: faultDrafts[ticket.id] ?? ticket.fault_party ?? undefined,
            rrn_number: rrnDrafts[ticket.id]?.trim() || ticket.rrn_number || undefined,
          }),
        }
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Refund action failed.");
      setMsg(`Updated ticket ${ticket.id.slice(0, 8)} (${json.refund_ticket.status}).`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Refund action failed.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[#111827]">
            Support, Disputes &amp; Evidence Desk
          </h1>
          <p className="mt-0.5 text-[13px] text-[#686B78]">
            Side-by-side 3-photo evidence viewer, 3-minute OTP deadlock alerts,
            fault attribution, and ordering-hours guardrail.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <a
            href={ESCALATION_DESK_TEL}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-bold text-[#111827]"
          >
            <Phone className="size-3.5 text-[#00A859]" />
            <span>{ESCALATION_DESK_PHONE}</span>
          </a>
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
          >
            <RefreshCw className="size-3.5" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-4 py-3 text-[13px] font-medium text-[#D32F2F]">
          {error}
        </div>
      )}
      {msg && (
        <div className="rounded-xl border border-[#00A859]/25 bg-[#00A859]/10 px-4 py-3 text-[13px] font-semibold text-[#0F8A65]">
          {msg}
        </div>
      )}

      {/* Global Ordering-Hours Guardrail */}
      <section className="rounded-2xl border border-[#EAECEF] bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-[15px] font-extrabold text-[#111827]">
              <Clock className="size-4 text-[#00A859]" />
              <span>Support Operating Hours &amp; Checkout Cutoff Guardrail</span>
            </h2>
            <p className="text-[12px] text-[#686B78]">
              New customer checkouts pause automatically{" "}
              {cutoffMins} mins before support closes so no live order runs
              unattended.
            </p>
          </div>
          {hours && (
            <span
              className={`rounded-full px-3 py-1 text-[11px] font-extrabold ${
                hours.ordering_open
                  ? "bg-[#1BA672]/10 text-[#1BA672]"
                  : "bg-[#D32F2F]/10 text-[#D32F2F]"
              }`}
            >
              {hours.ordering_open
                ? `OPEN • Cutoff ${hours.last_checkout_time} IST`
                : `PAUSED • ${hours.current_ist_time} IST`}
            </span>
          )}
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-4">
          <label className="space-y-1 text-[11px] font-bold text-[#686B78]">
            <span>Support Open (IST)</span>
            <input
              type="time"
              value={openTime}
              onChange={(e) => setOpenTime(e.target.value)}
              className="h-9 w-full rounded-lg border border-[#EAECEF] bg-[#F9FAFB] px-2.5 text-[13px] font-bold text-[#111827]"
            />
          </label>
          <label className="space-y-1 text-[11px] font-bold text-[#686B78]">
            <span>Support Close (IST)</span>
            <input
              type="time"
              value={closeTime}
              onChange={(e) => setCloseTime(e.target.value)}
              className="h-9 w-full rounded-lg border border-[#EAECEF] bg-[#F9FAFB] px-2.5 text-[13px] font-bold text-[#111827]"
            />
          </label>
          <label className="space-y-1 text-[11px] font-bold text-[#686B78]">
            <span>Cutoff Before Close (mins)</span>
            <input
              type="number"
              min={0}
              max={180}
              value={cutoffMins}
              onChange={(e) => setCutoffMins(Number(e.target.value) || 0)}
              className="h-9 w-full rounded-lg border border-[#EAECEF] bg-[#F9FAFB] px-2.5 text-[13px] font-bold text-[#111827]"
            />
          </label>
          <label className="flex items-center gap-2 self-end rounded-lg border border-[#EAECEF] bg-[#F9FAFB] px-3 py-2 text-[12px] font-bold text-[#111827]">
            <input
              type="checkbox"
              checked={pausedOverride}
              onChange={(e) => setPausedOverride(e.target.checked)}
              className="size-4 accent-[#D32F2F]"
            />
            <span>Emergency Pause</span>
          </label>
        </div>

        <button
          type="button"
          disabled={busyId === "hours"}
          onClick={() => void saveOrderingHours()}
          className="mt-4 h-9 rounded-xl bg-[#111827] px-4 text-[12px] font-bold text-white hover:bg-[#111827]/90 disabled:opacity-50"
        >
          {busyId === "hours" ? "Saving..." : "Save Operating Hours"}
        </button>
      </section>

      {/* Active 3-Minute OTP Deadlock Alerts */}
      <section className="space-y-3 rounded-2xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 p-5">
        <h2 className="flex items-center gap-2 text-[15px] font-extrabold text-[#D32F2F]">
          <ShieldAlert className="size-4" />
          <span>Active 3-Minute OTP Deadlock Alerts ({deadlocks.length})</span>
        </h2>

        {deadlocks.length === 0 ? (
          <p className="text-[12px] font-medium text-[#686B78]">
            No active OTP deadlock escalations right now.
          </p>
        ) : (
          <div className="space-y-3">
            {deadlocks.map((alert) => (
              <div
                key={alert.id}
                className="space-y-3 rounded-xl border border-[#D32F2F]/25 bg-white p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-[13px] font-extrabold text-[#111827]">
                      P1 • {alert.order?.order_code ?? alert.order_id}
                    </p>
                    <p className="text-[12px] text-[#686B78]">{alert.summary}</p>
                    <p className="text-[11px] text-[#686B78] tabular-nums">
                      Driver: {alert.driver?.phone ?? alert.reporter?.phone ?? "—"}
                    </p>
                  </div>
                  {alert.order_id && (
                    <button
                      type="button"
                      disabled={busyId === `fc-${alert.order_id}`}
                      onClick={() => void handleForceClose(alert.order_id!)}
                      className="h-9 rounded-xl bg-[#D32F2F] px-4 text-[12px] font-extrabold text-white hover:bg-[#B91C1C] disabled:opacity-50"
                    >
                      {busyId === `fc-${alert.order_id}`
                        ? "Closing..."
                        : "Verify & Force-Close"}
                    </button>
                  )}
                </div>

                {alert.order && (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                    <EvidencePhotoSlot
                      label="Photo 1: Pickup + Bill"
                      url={alert.order.pickup_bill_photo_url}
                      meta={alert.order.pickup_photo_meta}
                    />
                    <EvidencePhotoSlot
                      label="Photo 2: Doorstep Handover"
                      url={alert.order.handover_photo_url}
                      meta={alert.order.handover_photo_meta}
                    />
                    <EvidencePhotoSlot
                      label="Photo 3: Open-Bag Dispute"
                      url={alert.order.dispute_open_bag_photo_url}
                      meta={alert.order.dispute_open_bag_photo_meta}
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Refund & Dispute Tickets with Side-by-Side 3-Photo Evidence Viewer */}
      <section className="space-y-3">
        <h2 className="text-[16px] font-extrabold text-[#111827]">
          Dispute &amp; Refund Tickets ({refunds.length})
        </h2>

        {loading ? (
          <div className="h-24 animate-pulse rounded-2xl bg-[#F4F5F7]" />
        ) : refunds.length === 0 ? (
          <p className="rounded-2xl border border-[#EAECEF] bg-white p-8 text-center text-[13px] text-[#686B78]">
            No refund or dispute tickets yet.
          </p>
        ) : (
          refunds.map((ticket) => {
            const photo3Url =
              ticket.order?.dispute_open_bag_photo_url ?? ticket.claim_photo_url;
            const photo3Meta =
              ticket.order?.dispute_open_bag_photo_meta ?? ticket.claim_photo_meta;

            return (
              <div
                key={ticket.id}
                className="space-y-4 rounded-2xl border border-[#EAECEF] bg-white p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[13px] font-extrabold text-[#111827]">
                        {ticket.order?.order_code ?? ticket.order_id.slice(0, 8)}
                      </span>
                      <span className="rounded-full bg-[#F4F5F7] px-2.5 py-0.5 text-[10px] font-extrabold text-[#111827]">
                        P{ticket.priority} • {ticket.issue_type}
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ${
                          ticket.status === "CREDITED"
                            ? "bg-[#1BA672]/10 text-[#1BA672]"
                            : ticket.status === "REJECTED"
                              ? "bg-[#D32F2F]/10 text-[#D32F2F]"
                              : "bg-[#00A859]/10 text-[#008F4C]"
                        }`}
                      >
                        {ticket.status}
                      </span>
                      {ticket.order?.handover_mode && (
                        <span className="rounded-full bg-[#111827] px-2 py-0.5 text-[10px] font-bold text-white">
                          {ticket.order.handover_mode}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[12px] text-[#686B78]">
                      Customer: {ticket.customer?.phone ?? "—"} • Driver:{" "}
                      {ticket.driver?.phone ?? "—"} • Fault:{" "}
                      <strong className="text-[#111827]">
                        {ticket.fault_party ?? "Unassigned"}
                      </strong>
                    </p>
                    {ticket.notes && (
                      <p className="mt-1 text-[12px] text-[#111827]">
                        {ticket.notes}
                      </p>
                    )}
                  </div>

                  <div className="text-right">
                    <p className="text-[18px] font-extrabold text-[#008F4C] tabular-nums">
                      {formatINR(ticket.refund_amount_paise)}
                    </p>
                    <p className="text-[11px] text-[#686B78]">
                      {ticket.destination}
                      {ticket.rrn_number ? ` • RRN: ${ticket.rrn_number}` : ""}
                    </p>
                    {ticket.gateway_refund_id && (
                      <p className="font-mono text-[10px] text-[#686B78]">
                        GW Ref: {ticket.gateway_refund_id}
                      </p>
                    )}
                    {ticket.gateway_refund_meta?.status === "failed" && (
                      <p className="mt-1 inline-block rounded-full bg-[#D32F2F]/10 px-2 py-0.5 text-[10px] font-extrabold text-[#D32F2F]">
                        Refund Failed — Retry or Wallet Credit
                      </p>
                    )}
                  </div>
                </div>

                {/* Side-by-Side 3-Photo Evidence Viewer */}
                <div className="grid grid-cols-1 gap-3 rounded-xl bg-[#F4F5F7] p-3 md:grid-cols-3">
                  <EvidencePhotoSlot
                    label="Photo 1: Restaurant Pickup + Bill"
                    url={ticket.order?.pickup_bill_photo_url}
                    meta={ticket.order?.pickup_photo_meta}
                  />
                  <EvidencePhotoSlot
                    label="Photo 2: Doorstep Handover"
                    url={ticket.order?.handover_photo_url}
                    meta={ticket.order?.handover_photo_meta}
                  />
                  <EvidencePhotoSlot
                    label="Photo 3: Open-Bag Dispute / Quality Claim"
                    url={photo3Url}
                    meta={photo3Meta}
                  />
                </div>

                {/* 1-Click Fault & Refund Controls */}
                <div className="flex flex-wrap items-center gap-2 border-t border-[#EAECEF] pt-3">
                  <select
                    value={faultDrafts[ticket.id] ?? ticket.fault_party ?? ""}
                    onChange={(e) =>
                      setFaultDrafts((prev) => ({
                        ...prev,
                        [ticket.id]: e.target.value,
                      }))
                    }
                    className="h-9 rounded-lg border border-[#EAECEF] bg-[#F9FAFB] px-2.5 text-[12px] font-bold text-[#111827]"
                  >
                    <option value="">Assign Fault...</option>
                    {FAULT_PARTIES.map((fp) => (
                      <option key={fp} value={fp}>
                        {fp}
                      </option>
                    ))}
                  </select>

                  <input
                    value={rrnDrafts[ticket.id] ?? ticket.rrn_number ?? ""}
                    onChange={(e) =>
                      setRrnDrafts((prev) => ({
                        ...prev,
                        [ticket.id]: e.target.value,
                      }))
                    }
                    placeholder="Real Bank RRN # (required for Source)"
                    className="h-9 w-56 rounded-lg border border-[#EAECEF] bg-[#F9FAFB] px-2.5 font-mono text-[11px] font-bold text-[#111827]"
                  />

                  <button
                    type="button"
                    disabled={busyId === ticket.id}
                    onClick={() =>
                      void handleResolveRefund(ticket, "REFUND_WALLET")
                    }
                    className="inline-flex h-9 items-center gap-1 rounded-lg bg-[#00A859] px-3 text-[11px] font-extrabold text-white hover:bg-[#008F4C] disabled:opacity-50"
                  >
                    <Wallet className="size-3.5" />
                    <span>Instant Wallet Refund</span>
                  </button>

                  <button
                    type="button"
                    disabled={
                      busyId === ticket.id ||
                      !(rrnDrafts[ticket.id] ?? ticket.rrn_number ?? "").trim()
                    }
                    title={
                      !(rrnDrafts[ticket.id] ?? ticket.rrn_number ?? "").trim()
                        ? "Enter the real bank/gateway RRN first"
                        : "Mark original source refund as INITIATED with this RRN"
                    }
                    onClick={() =>
                      void handleResolveRefund(ticket, "REFUND_SOURCE")
                    }
                    className="inline-flex h-9 items-center gap-1 rounded-lg bg-[#111827] px-3 text-[11px] font-bold text-white hover:bg-[#111827]/90 disabled:opacity-50"
                  >
                    <Landmark className="size-3.5" />
                    <span>Source Refund + RRN</span>
                  </button>

                  {ticket.status === "INITIATED" && (
                    <button
                      type="button"
                      disabled={busyId === ticket.id}
                      onClick={() =>
                        void handleResolveRefund(ticket, "MARK_CREDITED")
                      }
                      className="inline-flex h-9 items-center gap-1 rounded-lg border border-[#00A859]/30 bg-[#00A859]/10 px-3 text-[11px] font-bold text-[#008F4C] disabled:opacity-50"
                    >
                      <CheckCircle2 className="size-3.5" />
                      <span>Mark Credited</span>
                    </button>
                  )}

                  {ticket.status !== "CREDITED" &&
                    ticket.status !== "REJECTED" && (
                      <button
                        type="button"
                        disabled={busyId === ticket.id}
                        onClick={() =>
                          void handleResolveRefund(ticket, "REJECT")
                        }
                        className="inline-flex h-9 items-center gap-1 rounded-lg border border-[#D32F2F]/30 bg-white px-3 text-[11px] font-bold text-[#D32F2F] hover:bg-[#D32F2F]/5 disabled:opacity-50"
                      >
                        <XCircle className="size-3.5" />
                        <span>Reject</span>
                      </button>
                    )}
                </div>
              </div>
            );
          })
        )}
      </section>

      {/* General Support Ticket Log */}
      {supportTickets.length > 0 && (
        <section className="space-y-2 rounded-2xl border border-[#EAECEF] bg-white p-4">
          <h2 className="flex items-center gap-2 text-[14px] font-extrabold text-[#111827]">
            <AlertTriangle className="size-4 text-[#00A859]" />
            <span>All Support Escalations ({supportTickets.length})</span>
          </h2>
          <div className="divide-y divide-[#EAECEF]">
            {supportTickets.slice(0, 20).map((s) => (
              <div
                key={s.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-[12px]"
              >
                <div>
                  <span className="font-bold text-[#111827]">
                    P{s.priority} • {s.category}
                  </span>{" "}
                  <span className="text-[#686B78]">— {s.summary}</span>
                </div>
                <span className="rounded-full bg-[#F4F5F7] px-2 py-0.5 text-[10px] font-bold text-[#111827]">
                  {s.status}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
