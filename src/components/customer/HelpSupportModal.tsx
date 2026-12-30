"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock,
  CreditCard,
  Headphones,
  Loader2,
  MessageCircle,
  PackageX,
  Phone,
  ShieldAlert,
  Ticket,
  UtensilsCrossed,
  X,
  XCircle,
} from "lucide-react";
import { LiveCameraCapture } from "@/components/LiveCameraCapture";
import {
  RefundTrackerCard,
  type RefundTicketSummary,
} from "@/components/customer/RefundTrackerCard";
import { formatOrderStatusLabel } from "@/lib/order-display-helpers";
import {
  buildSupportWhatsAppUrl,
  ESCALATION_DESK_PHONE,
  ESCALATION_DESK_TEL,
  PRIMARY_SUPPORT_PHONE,
  PRIMARY_SUPPORT_TEL,
} from "@/lib/support-constants";

type TriageCategory =
  | "LIVE_DELAY"
  | "DELIVERED_NOT_RECEIVED"
  | "MISSING_WRONG_ITEM"
  | "FOOD_QUALITY"
  | "PAYMENT_REFUND"
  | "CANCEL_ORDER"
  | "GENERAL_QUERY";

export interface SupportOrderOption {
  id: string;
  order_code: string;
  status: string;
  restaurant_name?: string | null;
  created_at?: string;
}

interface SupportTicketSummary {
  id: string;
  order_id: string | null;
  category: string;
  priority: number;
  status: string;
  summary: string;
  created_at: string;
}

const ORDER_SPECIFIC_CATEGORIES = new Set<TriageCategory>([
  "LIVE_DELAY",
  "DELIVERED_NOT_RECEIVED",
  "MISSING_WRONG_ITEM",
  "FOOD_QUALITY",
  "CANCEL_ORDER",
]);

export function HelpSupportModal({
  open,
  orderId,
  orderCode,
  driverPhone,
  refundTickets = [],
  recentOrders = [],
  isSignedIn = true,
  onClose,
  onOrderRefresh,
  onOpenCancel,
}: {
  open: boolean;
  orderId?: string | null;
  orderCode?: string | null;
  driverPhone?: string | null;
  refundTickets?: RefundTicketSummary[];
  recentOrders?: SupportOrderOption[];
  isSignedIn?: boolean;
  onClose: () => void;
  onOrderRefresh?: () => void;
  onOpenCancel?: (orderId: string) => void;
}) {
  const [activeOrderId, setActiveOrderId] = useState<string | null>(
    orderId ?? null
  );
  const [activeOrderCode, setActiveOrderCode] = useState<string | null>(
    orderCode ?? null
  );

  const [selected, setSelected] = useState<TriageCategory | null>(null);
  const [issueSubtype, setIssueSubtype] = useState<
    "MISSING_ITEM" | "WRONG_ITEM" | "SPILLAGE" | "FOOD_QUALITY"
  >("FOOD_QUALITY");
  const [notes, setNotes] = useState("");
  const [claimPhoto, setClaimPhoto] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resultMsg, setResultMsg] = useState<string | null>(null);
  const [fetchedTickets, setFetchedTickets] = useState<RefundTicketSummary[]>(
    []
  );

  const [mySupportTickets, setMySupportTickets] = useState<
    SupportTicketSummary[]
  >([]);
  const [myRefundTickets, setMyRefundTickets] = useState<RefundTicketSummary[]>(
    []
  );
  const [ticketsLoading, setTicketsLoading] = useState(false);
  const [ticketsUnauthorized, setTicketsUnauthorized] = useState(false);
  const [showAllRefundTickets, setShowAllRefundTickets] = useState(false);
  const [showAllSupportTickets, setShowAllSupportTickets] = useState(false);

  const effectiveOrderId = orderId ?? activeOrderId;
  const effectiveOrderCode = orderId ? orderCode ?? null : activeOrderCode;

  const loadMyTickets = useCallback(
    async (filterOrderId?: string | null) => {
      if (!isSignedIn) {
        setMySupportTickets([]);
        setMyRefundTickets([]);
        setTicketsUnauthorized(true);
        return;
      }
      setTicketsLoading(true);
      setTicketsUnauthorized(false);
      try {
        const qs = filterOrderId
          ? `?order_id=${encodeURIComponent(filterOrderId)}`
          : "";
        const res = await fetch(`/api/support/tickets${qs}`, {
          cache: "no-store",
        });
        if (res.status === 401 || res.status === 403) {
          setTicketsUnauthorized(true);
          setMySupportTickets([]);
          setMyRefundTickets([]);
          return;
        }
        if (!res.ok) return;
        const json = (await res.json()) as {
          support_tickets?: SupportTicketSummary[];
          refund_tickets?: RefundTicketSummary[];
        };
        setMySupportTickets(json.support_tickets ?? []);
        setMyRefundTickets(json.refund_tickets ?? []);
      } catch {
        // Non-blocking; direct call/WhatsApp still work
      } finally {
        setTicketsLoading(false);
      }
    },
    [isSignedIn]
  );

  useEffect(() => {
    setActiveOrderId(orderId ?? null);
    setActiveOrderCode(orderCode ?? null);
    setSelected(null);
    setError(null);
    setResultMsg(null);
    setNotes("");
    setClaimPhoto(null);
    setFetchedTickets([]);
    setShowAllRefundTickets(false);
    setShowAllSupportTickets(false);
    if (open) {
      void loadMyTickets(orderId ?? null);
    }
  }, [open, orderId, orderCode, loadMyTickets]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !cameraOpen && !busy) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, cameraOpen, busy, onClose]);

  if (!open) return null;

  const displayTickets =
    fetchedTickets.length > 0
      ? fetchedTickets
      : refundTickets.length > 0
        ? refundTickets
        : myRefundTickets;

  async function submitTriage(
    category: TriageCategory,
    overridePhoto?: string | null
  ) {
    if (ORDER_SPECIFIC_CATEGORIES.has(category) && !effectiveOrderId) {
      setError(
        "Please select a recent order above for order-specific help, or tap WhatsApp / Call Customer Care."
      );
      return;
    }

    if (
      (category === "MISSING_WRONG_ITEM" || category === "FOOD_QUALITY") &&
      !(overridePhoto ?? claimPhoto)
    ) {
      setError(
        "Please capture a mandatory live photo before submitting this claim."
      );
      return;
    }

    if (category === "GENERAL_QUERY" && notes.trim().length < 5) {
      setError("Please describe your question (at least 5 characters).");
      return;
    }

    setBusy(true);
    setError(null);
    setResultMsg(null);
    try {
      const res = await fetch("/api/support/triage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(effectiveOrderId ? { order_id: effectiveOrderId } : {}),
          category,
          ...(category === "MISSING_WRONG_ITEM" || category === "FOOD_QUALITY"
            ? { issue_subtype: issueSubtype }
            : {}),
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          ...(overridePhoto ?? claimPhoto
            ? { claim_photo_data_url: overridePhoto ?? claimPhoto }
            : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error ?? "Support request failed.");
      }

      if (category === "PAYMENT_REFUND") {
        setFetchedTickets((json.refund_tickets ?? []) as RefundTicketSummary[]);
        setResultMsg(
          json.auto_reversal_triggered
            ? "Auto-reversal completed and credited to your Food Direct Refund Credits."
            : "Showing your live refund status below."
        );
      } else if (category === "GENERAL_QUERY") {
        setNotes("");
        setResultMsg(
          "Your inquiry has been logged. Our support team will follow up shortly."
        );
      } else if (category === "LIVE_DELAY") {
        setResultMsg(
          json.auto_reassigned
            ? "No movement detected for 15+ mins — we automatically unassigned the previous rider so another partner can pick up your order."
            : json.cancel_policy?.delay_90m_unlocked
              ? "Your order has passed 90 minutes. 100% penalty-free cancellation is now unlocked!"
              : `Delay logged (${json.elapsed_mins ?? 0} mins elapsed). You can call your rider or contact support below.`
        );
      } else if (category === "DELIVERED_NOT_RECEIVED") {
        setResultMsg(
          json.eligibility?.auto_approve_full_refund
            ? "No OTP verification or gate-drop waiver found! Priority 1 alert logged & 100% refund auto-approved."
            : "Priority 1 callback alert created with OTP verification log. Our escalation desk will call you shortly."
        );
      } else {
        setResultMsg(
          "Your claim has been logged and linked to your order's verification photos."
        );
      }

      void loadMyTickets(effectiveOrderId);
      onOrderRefresh?.();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not submit help request."
      );
    } finally {
      setBusy(false);
    }
  }

  const options: Array<{
    key: TriageCategory;
    label: string;
    desc: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    {
      key: "LIVE_DELAY",
      label: "Live Order Delay / Rider Not Moving",
      desc: "Check GPS, call rider, or auto-reassign if >15 mins delayed",
      icon: Clock,
    },
    {
      key: "DELIVERED_NOT_RECEIVED",
      label: "Order Marked Delivered, Not Received",
      desc: "Checks OTP log & raises Priority 1 callback alert",
      icon: ShieldAlert,
    },
    {
      key: "MISSING_WRONG_ITEM",
      label: "Missing / Wrong Item",
      desc: "Subject to Doorstep Verification & Single-Tick confirmation",
      icon: PackageX,
    },
    {
      key: "FOOD_QUALITY",
      label: "Food Quality / Spillage",
      desc: "2-hour quality claim window with mandatory photo",
      icon: UtensilsCrossed,
    },
    {
      key: "PAYMENT_REFUND",
      label: "Payment Deducted / Refund Status",
      desc: "Auto-reconciles payment & shows live 4-step RRN tracker",
      icon: CreditCard,
    },
    {
      key: "CANCEL_ORDER",
      label: "Cancel Order",
      desc: "Preview exact cancellation fee & refund before confirming",
      icon: XCircle,
    },
    {
      key: "GENERAL_QUERY",
      label: "General Query / Other Help",
      desc: "Ask about accounts, ordering, delivery zones, or feedback",
      icon: Headphones,
    },
  ];

  const visibleRefundTickets = showAllRefundTickets
    ? myRefundTickets
    : myRefundTickets.slice(0, 5);
  const visibleSupportTickets = showAllSupportTickets
    ? mySupportTickets
    : mySupportTickets.slice(0, 5);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="help-support-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !cameraOpen && !busy) onClose();
      }}
    >
      <div className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl">
        <div className="flex items-center justify-between border-b border-[#EAECEF] px-5 py-4">
          <div className="flex items-center gap-2">
            <span className="flex size-8 items-center justify-center rounded-lg bg-[#00A859]/10 text-[#00A859]">
              <Headphones className="size-4" />
            </span>
            <div>
              <h2
                id="help-support-title"
                className="text-[15px] font-extrabold text-[#111827]"
              >
                Help &amp; Support{" "}
                {effectiveOrderCode ? `• ${effectiveOrderCode}` : ""}
              </h2>
              <p className="text-[11px] text-[#686B78]">
                Live support (7 AM – 11 PM IST) • Policy-backed refund tracking
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close help modal"
            className="flex size-8 items-center justify-center rounded-full bg-[#F4F5F7] text-[#111827]"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto px-5 py-4 text-[13px]">
          {/* Dual-Line Support Display */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <a
              href={buildSupportWhatsAppUrl(
                effectiveOrderCode ?? effectiveOrderId ?? undefined
              )}
              target="_blank"
              rel="noreferrer"
              className="flex items-center justify-center gap-1.5 rounded-xl bg-[#00A859] px-3 py-2.5 text-[12px] font-extrabold text-white hover:bg-[#008F4C]"
            >
              <MessageCircle className="size-4" />
              <span>WhatsApp Support</span>
            </a>
            <a
              href={PRIMARY_SUPPORT_TEL}
              className="flex items-center justify-center gap-1.5 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] px-3 py-2.5 text-[12px] font-bold text-[#111827] hover:bg-[#EAECEF]"
            >
              <Phone className="size-3.5 text-[#00A859]" />
              <span>Call {PRIMARY_SUPPORT_PHONE}</span>
            </a>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#EAECEF] bg-[#F9FAFB] px-3 py-2 text-[11px]">
            <span className="font-semibold text-[#686B78]">
              Priority Escalation &amp; Partner Desk:
            </span>
            <a
              href={ESCALATION_DESK_TEL}
              className="font-extrabold text-[#111827] underline"
            >
              {ESCALATION_DESK_PHONE}
            </a>
          </div>

          {/* General Support Mode: Recent Order Picker */}
          {!orderId && (
            <div className="space-y-1.5 rounded-2xl border border-[#EAECEF] bg-[#F9FAFB] p-3">
              {recentOrders.length > 0 ? (
                <>
                  <label
                    htmlFor="help-order-select"
                    className="block text-[11px] font-bold text-[#111827]"
                  >
                    Select a recent order for order-specific issues (optional)
                  </label>
                  <select
                    id="help-order-select"
                    value={activeOrderId ?? ""}
                    onChange={(e) => {
                      const nextId = e.target.value || null;
                      const match = recentOrders.find((o) => o.id === nextId);
                      setActiveOrderId(nextId);
                      setActiveOrderCode(match?.order_code ?? null);
                      setError(null);
                      setResultMsg(null);
                      setFetchedTickets([]);
                      void loadMyTickets(nextId);
                    }}
                    className="h-9 w-full rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-semibold text-[#111827] focus:border-[#00A859] focus:outline-none"
                  >
                    <option value="">General Query (No specific order)</option>
                    {recentOrders.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.order_code}
                        {o.restaurant_name ? ` — ${o.restaurant_name}` : ""} (
                        {formatOrderStatusLabel(o.status)})
                      </option>
                    ))}
                  </select>
                </>
              ) : (
                <p className="text-[11px] leading-relaxed text-[#686B78]">
                  General Support Mode: Reach us anytime via Call, WhatsApp, or
                  Priority Escalation above — even before placing your first
                  order.
                </p>
              )}
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 p-3 text-[12px] font-medium text-[#D32F2F]">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {resultMsg && (
            <div className="flex items-start gap-2 rounded-xl border border-[#00A859]/25 bg-[#00A859]/10 p-3 text-[12px] font-semibold text-[#0F8A65]">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0" />
              <span>{resultMsg}</span>
            </div>
          )}

          {/* 6 Structured Triage Options */}
          {!selected ? (
            <>
              <div className="space-y-2">
                {options.map(({ key, label, desc, icon: Icon }) => {
                  const needsOrder =
                    ORDER_SPECIFIC_CATEGORIES.has(key) && !effectiveOrderId;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        setError(null);
                        setResultMsg(null);
                        if (needsOrder) {
                          setError(
                            recentOrders.length > 0
                              ? "Select a recent order above for this issue, or contact us directly via WhatsApp / Call."
                              : `This option applies to a specific order. For general queries, tap General Query below or call ${PRIMARY_SUPPORT_PHONE}.`
                          );
                          return;
                        }
                        if (
                          key === "CANCEL_ORDER" &&
                          onOpenCancel &&
                          effectiveOrderId
                        ) {
                          onClose();
                          onOpenCancel(effectiveOrderId);
                          return;
                        }
                        setSelected(key);
                        if (key === "MISSING_WRONG_ITEM") {
                          setIssueSubtype("MISSING_ITEM");
                        } else if (key === "FOOD_QUALITY") {
                          setIssueSubtype("FOOD_QUALITY");
                        }
                        if (key === "PAYMENT_REFUND") {
                          void submitTriage("PAYMENT_REFUND");
                        }
                      }}
                      className={`flex w-full items-start gap-3 rounded-2xl border bg-white p-3 text-left transition-colors ${
                        needsOrder
                          ? "border-[#EAECEF] opacity-75 hover:border-[#EAECEF]"
                          : "border-[#EAECEF] hover:border-[#00A859]/40 hover:bg-[#F9FAFB]"
                      }`}
                    >
                      <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-[#F4F5F7] text-[#111827]">
                        <Icon className="size-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13px] font-extrabold text-[#111827]">
                          {label}
                        </span>
                        <span className="block text-[11px] text-[#686B78]">
                          {needsOrder
                            ? "Select an order above or call/WhatsApp support"
                            : desc}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* My Support & Refund Tickets */}
              <div className="space-y-2.5 border-t border-[#EAECEF] pt-3">
                <div className="flex items-center justify-between">
                  <h3 className="flex items-center gap-1.5 text-[12px] font-extrabold text-[#111827]">
                    <Ticket className="size-3.5 text-[#00A859]" />
                    <span>My Support &amp; Refund Tickets</span>
                  </h3>
                  {ticketsLoading && (
                    <Loader2 className="size-3.5 animate-spin text-[#00A859]" />
                  )}
                </div>

                {ticketsUnauthorized ? (
                  <p className="rounded-xl border border-[#EAECEF] bg-[#F9FAFB] px-3 py-2.5 text-[12px] text-[#686B78]">
                    <Link
                      href="/login?next=/app"
                      onClick={onClose}
                      className="font-bold text-[#008F4C] underline"
                    >
                      Sign in
                    </Link>{" "}
                    to view your support &amp; refund ticket history.
                  </p>
                ) : ticketsLoading &&
                  myRefundTickets.length === 0 &&
                  mySupportTickets.length === 0 ? (
                  <p className="text-[11px] text-[#686B78]">
                    Loading your tickets...
                  </p>
                ) : myRefundTickets.length === 0 &&
                  mySupportTickets.length === 0 ? (
                  <p className="rounded-xl border border-[#EAECEF] bg-[#F9FAFB] px-3 py-2.5 text-[12px] text-[#686B78]">
                    No support or refund tickets raised yet.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {visibleRefundTickets.map((t) => (
                      <RefundTrackerCard
                        key={t.id}
                        ticket={t}
                        onUpdated={() => {
                          void loadMyTickets(effectiveOrderId);
                          onOrderRefresh?.();
                        }}
                      />
                    ))}
                    {myRefundTickets.length > 5 && (
                      <button
                        type="button"
                        onClick={() => setShowAllRefundTickets((v) => !v)}
                        className="w-full rounded-lg border border-[#EAECEF] bg-white py-1.5 text-[11px] font-bold text-[#008F4C] hover:bg-[#F4F5F7]"
                      >
                        {showAllRefundTickets
                          ? "Show fewer refund tickets"
                          : `Show all (${myRefundTickets.length}) refund tickets`}
                      </button>
                    )}
                    {visibleSupportTickets.map((t) => (
                      <div
                        key={t.id}
                        className="space-y-1 rounded-xl border border-[#EAECEF] bg-[#F9FAFB] p-3 text-[12px]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-[#111827]">
                            P{t.priority} • {t.category.replaceAll("_", " ")}
                          </span>
                          <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-extrabold text-[#111827]">
                            {t.status}
                          </span>
                        </div>
                        <p className="text-[11px] text-[#686B78]">{t.summary}</p>
                        <p className="text-[10px] text-[#686B78] tabular-nums">
                          {new Date(t.created_at).toLocaleString()}
                        </p>
                      </div>
                    ))}
                    {mySupportTickets.length > 5 && (
                      <button
                        type="button"
                        onClick={() => setShowAllSupportTickets((v) => !v)}
                        className="w-full rounded-lg border border-[#EAECEF] bg-white py-1.5 text-[11px] font-bold text-[#008F4C] hover:bg-[#F4F5F7]"
                      >
                        {showAllSupportTickets
                          ? "Show fewer support tickets"
                          : `Show all (${mySupportTickets.length}) support tickets`}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="space-y-3 rounded-2xl border border-[#EAECEF] bg-[#F9FAFB] p-4">
              <div className="flex items-center justify-between">
                <p className="text-[13px] font-extrabold text-[#111827]">
                  {options.find((o) => o.key === selected)?.label}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSelected(null);
                    setError(null);
                    setResultMsg(null);
                  }}
                  className="text-[11px] font-bold text-[#008F4C]"
                >
                  All Options
                </button>
              </div>

              {selected === "LIVE_DELAY" && driverPhone && (
                <a
                  href={`tel:${driverPhone.replace(/[^\d+]/g, "")}`}
                  className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-[#111827] text-[12px] font-bold text-white"
                >
                  <Phone className="size-3.5" />
                  <span>Call Rider Now</span>
                </a>
              )}

              {(selected === "MISSING_WRONG_ITEM" ||
                selected === "FOOD_QUALITY") && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap gap-1.5">
                    {(selected === "MISSING_WRONG_ITEM"
                      ? (["MISSING_ITEM", "WRONG_ITEM"] as const)
                      : (["FOOD_QUALITY", "SPILLAGE"] as const)
                    ).map((sub) => (
                      <button
                        key={sub}
                        type="button"
                        onClick={() => setIssueSubtype(sub)}
                        className={`rounded-full border px-3 py-1 text-[11px] font-bold ${
                          issueSubtype === sub
                            ? "border-[#111827] bg-[#111827] text-white"
                            : "border-[#EAECEF] bg-white text-[#111827]"
                        }`}
                      >
                        {sub.replaceAll("_", " ")}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => setCameraOpen(true)}
                    className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-[#00A859] bg-[#00A859]/5 text-[12px] font-bold text-[#008F4C]"
                  >
                    <Camera className="size-4" />
                    <span>
                      {claimPhoto
                        ? "Photo Attached — Retake Live Photo"
                        : "Capture Mandatory Live Photo"}
                    </span>
                  </button>
                  {claimPhoto && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={claimPhoto}
                      alt="Claim evidence"
                      className="h-28 w-full rounded-xl border border-[#EAECEF] object-cover"
                    />
                  )}
                </div>
              )}

              {selected !== "PAYMENT_REFUND" && (
                <>
                  <textarea
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    rows={2}
                    placeholder="Briefly describe what happened..."
                    className="w-full rounded-xl border border-[#EAECEF] bg-white p-2.5 text-[12px] text-[#111827] focus:border-[#00A859] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void submitTriage(selected)}
                    className="h-10 w-full rounded-xl bg-[#00A859] text-[13px] font-extrabold text-white hover:bg-[#008F4C] disabled:opacity-50"
                  >
                    {busy ? "Submitting..." : "Submit Support Request"}
                  </button>
                </>
              )}

              {selected === "PAYMENT_REFUND" && (
                <div className="space-y-2.5">
                  {busy ? (
                    <div className="flex items-center justify-center gap-2 py-4 text-[12px] text-[#686B78]">
                      <Loader2 className="size-4 animate-spin text-[#00A859]" />
                      <span>Checking payment &amp; refund status...</span>
                    </div>
                  ) : displayTickets.length === 0 ? (
                    <p className="text-[12px] text-[#686B78]">
                      No refund tickets found yet.
                    </p>
                  ) : (
                    displayTickets.map((t) => (
                      <RefundTrackerCard
                        key={t.id}
                        ticket={t}
                        onUpdated={() => {
                          void submitTriage("PAYMENT_REFUND");
                          onOrderRefresh?.();
                        }}
                      />
                    ))
                  )}
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 border-t border-[#EAECEF] pt-3 text-center">
            <Link
              href="/refund-policy"
              onClick={onClose}
              className="text-[11px] font-bold text-[#008F4C] underline"
            >
              Refund &amp; Cancellation Policy
            </Link>
            <span className="text-[#EAECEF]">•</span>
            <Link
              href="/contact"
              onClick={onClose}
              className="text-[11px] font-bold text-[#111827] underline"
            >
              Contact Us
            </Link>
          </div>
        </div>
      </div>

      <LiveCameraCapture
        open={cameraOpen}
        title="Capture Claim Evidence"
        overlayPrompt="Take a clear photo of the food item / spillage"
        subPrompt="Live camera only • Compressed for fast upload"
        onClose={() => setCameraOpen(false)}
        onConfirm={(payload) => {
          setClaimPhoto(payload.photo_data_url);
          setCameraOpen(false);
        }}
      />
    </div>
  );
}
