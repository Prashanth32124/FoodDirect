"use client";

import { useState } from "react";
import { Check, CheckCircle2, Clock, Copy, Landmark, Wallet } from "lucide-react";
import { formatINR } from "@/lib/money";

export interface RefundTicketSummary {
  id: string;
  issue_type: string;
  refund_amount_paise: number;
  destination: "WALLET" | "ORIGINAL_SOURCE";
  status: "ISSUE_LOGGED" | "APPROVED" | "INITIATED" | "CREDITED" | "REJECTED";
  rrn_number: string | null;
  fault_party: string | null;
  notes: string | null;
  created_at: string;
  resolved_at: string | null;
}

const STEPS = [
  { key: "ISSUE_LOGGED", label: "Issue Logged" },
  { key: "APPROVED", label: "Approved" },
  { key: "INITIATED", label: "Initiated" },
  { key: "CREDITED", label: "Credited" },
] as const;

function getCompletedCount(status: RefundTicketSummary["status"]): number {
  switch (status) {
    case "ISSUE_LOGGED":
      return 1;
    case "APPROVED":
      return 2;
    case "INITIATED":
      return 3;
    case "CREDITED":
      return 4;
    case "REJECTED":
      return 0;
  }
}

export function RefundTrackerCard({
  ticket,
  onUpdated,
}: {
  ticket: RefundTicketSummary;
  onUpdated?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedRrn, setCopiedRrn] = useState(false);
  const [copyFallback, setCopyFallback] = useState(false);
  const completed = getCompletedCount(ticket.status);

  async function handleCopyRrn() {
    if (!ticket.rrn_number) return;
    setCopyFallback(false);
    try {
      await navigator.clipboard.writeText(ticket.rrn_number);
      setCopiedRrn(true);
      window.setTimeout(() => setCopiedRrn(false), 2000);
    } catch {
      setCopiedRrn(false);
      setCopyFallback(true);
    }
  }

  async function selectDestination(destination: "WALLET" | "ORIGINAL_SOURCE") {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/refunds/${encodeURIComponent(ticket.id)}/select-destination`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ destination }),
        }
      );
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error ?? "Failed to select refund destination.");
      }
      onUpdated?.();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not process refund destination."
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 rounded-2xl border border-[#00A859]/25 bg-[#00A859]/5 p-3.5 text-[12px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-extrabold text-[#111827]">
            Refund Tracker — {ticket.issue_type.replaceAll("_", " ")}
          </p>
          <p className="text-[11px] text-[#686B78]">
            {ticket.destination === "WALLET"
              ? "Food Direct Refund Credits (instant)"
              : "Original Payment Source (2 hrs wallets • 5–7 business days UPI/cards)"}
          </p>
        </div>
        <span className="rounded-full bg-white px-2.5 py-1 text-[12px] font-extrabold text-[#008F4C] tabular-nums">
          {formatINR(ticket.refund_amount_paise)}
        </span>
      </div>

      {ticket.status === "REJECTED" ? (
        <div className="space-y-1 rounded-lg border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-3 py-2 text-[#D32F2F]">
          <p className="font-semibold">
            This refund request was rejected. Contact support if you need a
            review.
          </p>
          {ticket.notes && (
            <p className="text-[11px] font-medium text-[#111827]">
              Reason: {ticket.notes}
            </p>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-4 gap-1.5">
          {STEPS.map((step, idx) => {
            const done = idx < completed;
            const current = idx === completed - 1;
            const label =
              step.key === "INITIATED" && ticket.rrn_number
                ? `Initiated\nRRN: ${ticket.rrn_number}`
                : step.label;
            return (
              <div key={step.key} className="space-y-1 text-center">
                <div
                  className={`mx-auto flex size-6 items-center justify-center rounded-full ${
                    done
                      ? "bg-[#00A859] text-white"
                      : "bg-[#EAECEF] text-[#686B78]"
                  }`}
                >
                  {done ? (
                    <CheckCircle2 className="size-3.5" />
                  ) : (
                    <Clock className="size-3" />
                  )}
                </div>
                <p
                  className={`whitespace-pre-line text-[10px] leading-tight ${
                    current
                      ? "font-extrabold text-[#111827]"
                      : done
                        ? "font-bold text-[#008F4C]"
                        : "text-[#686B78]"
                  }`}
                >
                  {label}
                </p>
              </div>
            );
          })}
        </div>
      )}

      {ticket.status !== "REJECTED" && ticket.notes && (
        <p className="rounded-lg bg-white/80 px-2.5 py-1.5 text-[11px] text-[#686B78]">
          Note: <span className="font-medium text-[#111827]">{ticket.notes}</span>
        </p>
      )}

      {ticket.rrn_number ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white px-2.5 py-1.5">
          <p className="select-all font-mono text-[11px] font-bold text-[#111827] tabular-nums">
            Bank Reference (RRN): {ticket.rrn_number}
          </p>
          <button
            type="button"
            onClick={() => void handleCopyRrn()}
            className="inline-flex items-center gap-1 rounded-md border border-[#EAECEF] bg-[#F4F5F7] px-2 py-0.5 text-[10px] font-bold text-[#111827] hover:bg-[#EAECEF]"
          >
            {copiedRrn ? (
              <>
                <Check className="size-3 text-[#00A859]" />
                <span className="text-[#008F4C]">Copied!</span>
              </>
            ) : (
              <>
                <Copy className="size-3" />
                <span>Copy RRN</span>
              </>
            )}
          </button>
          {copyFallback && (
            <span className="w-full text-[10px] font-medium text-amber-800">
              Select and copy the RRN manually.
            </span>
          )}
        </div>
      ) : ticket.destination === "ORIGINAL_SOURCE" &&
        ticket.status === "APPROVED" ? (
        <p className="rounded-lg border border-[#F59E0B]/30 bg-[#FEF3C7]/60 px-2.5 py-1.5 text-[11px] font-semibold text-[#92400E]">
          Original source refund requested — awaiting bank RRN from finance
          desk
        </p>
      ) : null}

      {ticket.status === "APPROVED" && (
        <div className="space-y-2 border-t border-[#00A859]/20 pt-2.5">
          {ticket.destination === "ORIGINAL_SOURCE" ? (
            <>
              <p className="text-[11px] font-bold text-[#111827]">
                Need it sooner?
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => void selectDestination("WALLET")}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#00A859] px-3 py-2 text-[11px] font-extrabold text-white hover:bg-[#008F4C] disabled:opacity-50"
              >
                <Wallet className="size-3.5" />
                <span>Switch to Instant Refund Credits instead</span>
              </button>
            </>
          ) : (
            <>
              <p className="text-[11px] font-bold text-[#111827]">
                Choose where to receive your refund:
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void selectDestination("WALLET")}
                  className="flex items-center justify-center gap-1.5 rounded-xl bg-[#00A859] px-3 py-2 text-[11px] font-extrabold text-white hover:bg-[#008F4C] disabled:opacity-50"
                >
                  <Wallet className="size-3.5" />
                  <span>Instant Refund Credits (Recommended)</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void selectDestination("ORIGINAL_SOURCE")}
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-[#111827]/20 bg-white px-3 py-2 text-[11px] font-bold text-[#111827] hover:bg-[#F4F5F7] disabled:opacity-50"
                >
                  <Landmark className="size-3.5" />
                  <span>Original Source (RRN • 2 hrs / 5–7d)</span>
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {error && (
        <p className="text-[11px] font-semibold text-[#D32F2F]">{error}</p>
      )}
    </div>
  );
}
