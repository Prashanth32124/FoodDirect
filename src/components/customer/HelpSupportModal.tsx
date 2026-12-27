"use client";

import { useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock,
  CreditCard,
  Headphones,
  MessageCircle,
  PackageX,
  Phone,
  ShieldAlert,
  UtensilsCrossed,
  X,
  XCircle,
} from "lucide-react";
import { LiveCameraCapture } from "@/components/LiveCameraCapture";
import {
  RefundTrackerCard,
  type RefundTicketSummary,
} from "@/components/customer/RefundTrackerCard";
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
  | "CANCEL_ORDER";

export function HelpSupportModal({
  open,
  orderId,
  orderCode,
  driverPhone,
  refundTickets = [],
  onClose,
  onOrderRefresh,
  onOpenCancel,
}: {
  open: boolean;
  orderId?: string | null;
  orderCode?: string | null;
  driverPhone?: string | null;
  refundTickets?: RefundTicketSummary[];
  onClose: () => void;
  onOrderRefresh?: () => void;
  onOpenCancel?: () => void;
}) {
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

  if (!open) return null;

  const displayTickets =
    fetchedTickets.length > 0 ? fetchedTickets : refundTickets;

  async function submitTriage(
    category: TriageCategory,
    overridePhoto?: string | null
  ) {
    setBusy(true);
    setError(null);
    setResultMsg(null);
    try {
      const res = await fetch("/api/support/triage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(orderId ? { order_id: orderId } : {}),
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
            ? "Auto-reversal completed and credited to your Food Direct Wallet."
            : "Showing your live refund status below."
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
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4">
      <div className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl">
        <div className="flex items-center justify-between border-b border-[#EAECEF] px-5 py-4">
          <div className="flex items-center gap-2">
            <span className="flex size-8 items-center justify-center rounded-lg bg-[#00A859]/10 text-[#00A859]">
              <Headphones className="size-4" />
            </span>
            <div>
              <h2 className="text-[15px] font-extrabold text-[#111827]">
                Help &amp; Support {orderCode ? `• ${orderCode}` : ""}
              </h2>
              <p className="text-[11px] text-[#686B78]">
                24×7 policy-backed resolution &amp; instant refund tracking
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
              href={buildSupportWhatsAppUrl(orderCode ?? orderId ?? undefined)}
              target="_blank"
              rel="noreferrer"
              className="flex items-center justify-center gap-1.5 rounded-xl bg-[#00A859] px-3 py-2.5 text-[12px] font-extrabold text-white hover:bg-[#008F4C]"
            >
              <MessageCircle className="size-4" />
              <span>WhatsApp Care</span>
            </a>
            <a
              href={PRIMARY_SUPPORT_TEL}
              className="flex items-center justify-center gap-1.5 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] px-3 py-2.5 text-[12px] font-bold text-[#111827] hover:bg-[#EAECEF]"
            >
              <Phone className="size-3.5 text-[#00A859]" />
              <span>{PRIMARY_SUPPORT_PHONE}</span>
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
            <div className="space-y-2">
              {options.map(({ key, label, desc, icon: Icon }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setError(null);
                    setResultMsg(null);
                    if (key === "CANCEL_ORDER" && onOpenCancel) {
                      onClose();
                      onOpenCancel();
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
                  className="flex w-full items-start gap-3 rounded-2xl border border-[#EAECEF] bg-white p-3 text-left transition-colors hover:border-[#00A859]/40 hover:bg-[#F9FAFB]"
                >
                  <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-[#F4F5F7] text-[#111827]">
                    <Icon className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-extrabold text-[#111827]">
                      {label}
                    </span>
                    <span className="block text-[11px] text-[#686B78]">
                      {desc}
                    </span>
                  </span>
                </button>
              ))}
            </div>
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
                  {displayTickets.length === 0 ? (
                    <p className="text-[12px] text-[#686B78]">
                      No refund tickets found for this order yet.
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

          <div className="text-center">
            <Link
              href="/refund-policy"
              className="text-[11px] font-bold text-[#008F4C] underline"
            >
              Read full Refund &amp; Cancellation Policy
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
