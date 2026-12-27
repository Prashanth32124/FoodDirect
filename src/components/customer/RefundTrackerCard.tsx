"use client";

import { useState } from "react";
import { CheckCircle2, Clock, Landmark, Wallet } from "lucide-react";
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
  const completed = getCompletedCount(ticket.status);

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
              ? "In-App Wallet (credited within 5 mins)"
              : "Original Payment Source (2 hrs wallets • 5–7 business days UPI/cards)"}
          </p>
        </div>
        <span className="rounded-full bg-white px-2.5 py-1 text-[12px] font-extrabold text-[#008F4C] tabular-nums">
          {formatINR(ticket.refund_amount_paise)}
        </span>
      </div>

      {ticket.status === "REJECTED" ? (
        <p className="rounded-lg border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-3 py-2 font-semibold text-[#D32F2F]">
          This refund request was rejected. Contact support if you need a review.
        </p>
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

      {ticket.rrn_number ? (
        <p className="rounded-lg bg-white px-2.5 py-1.5 font-mono text-[11px] font-bold text-[#111827] tabular-nums">
          Bank Reference (RRN): {ticket.rrn_number}
        </p>
      ) : ticket.destination === "ORIGINAL_SOURCE" &&
        ticket.status === "APPROVED" ? (
        <p className="rounded-lg border border-[#F59E0B]/30 bg-[#FEF3C7]/60 px-2.5 py-1.5 text-[11px] font-semibold text-[#92400E]">
          Original source refund requested — awaiting bank RRN from finance
          desk
        </p>
      ) : null}

      {ticket.status === "APPROVED" && (
        <div className="space-y-2 border-t border-[#00A859]/20 pt-2.5">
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
              <span>Instant Wallet (5 mins • Recommended)</span>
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
        </div>
      )}

      {error && (
        <p className="text-[11px] font-semibold text-[#D32F2F]">{error}</p>
      )}
    </div>
  );
}
