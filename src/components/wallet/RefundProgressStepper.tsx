"use client";

import { AlertCircle, CheckCircle2, Clock, XCircle } from "lucide-react";
import {
  resolveRefundStepperState,
  type WithdrawalStatus,
} from "@/lib/withdrawals";

function formatIst(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return null;
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone: "Asia/Kolkata",
  });
}

export function RefundProgressStepper({
  status,
  creditIssuedAt,
  requestedAt,
  processedAt,
  payuRequestId,
  utrOrRef,
  adminNote,
  hasPayuPaymentId = true,
}: {
  status: WithdrawalStatus;
  creditIssuedAt?: string | null;
  requestedAt?: string | null;
  processedAt?: string | null;
  payuRequestId?: string | null;
  utrOrRef?: string | null;
  adminNote?: string | null;
  hasPayuPaymentId?: boolean;
}) {
  const { steps } = resolveRefundStepperState({
    status,
    creditIssuedAt,
    requestedAt,
    processedAt,
    payuRequestId,
    utrOrRef,
    adminNote,
    hasPayuPaymentId,
  });

  return (
    <div className="rounded-xl border border-[#EAECEF] bg-[#F9FAFB] p-3">
      <ol className="space-y-3">
        {steps.map((step, idx) => {
          const isLast = idx === steps.length - 1;
          const ts = formatIst(step.timestamp);
          return (
            <li key={step.step} className="relative flex gap-2.5">
              {!isLast && (
                <span
                  aria-hidden="true"
                  className={`absolute top-5 left-[9px] h-[calc(100%-6px)] w-0.5 ${
                    step.state === "done" ? "bg-[#00A859]/45" : "bg-[#E5E7EB]"
                  }`}
                />
              )}
              <span className="relative z-10 mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-white">
                {step.state === "done" ? (
                  <CheckCircle2 className="size-4 text-[#00A859]" />
                ) : step.state === "active" ? (
                  <span className="relative flex size-3.5 items-center justify-center">
                    <span className="absolute inline-flex size-full animate-ping rounded-full bg-amber-400 opacity-75" />
                    <span className="relative inline-flex size-2.5 rounded-full bg-amber-500" />
                  </span>
                ) : step.state === "failed" ? (
                  <AlertCircle className="size-4 text-[#D32F2F]" />
                ) : step.state === "cancelled" ? (
                  <XCircle className="size-4 text-[#686B78]" />
                ) : (
                  <Clock className="size-3.5 text-[#9CA3AF]" />
                )}
              </span>

              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <p
                    className={`text-[12px] font-bold ${
                      step.state === "failed"
                        ? "text-[#D32F2F]"
                        : step.state === "active"
                          ? "text-amber-900"
                          : step.state === "done"
                            ? "text-[#111827]"
                            : "text-[#686B78]"
                    }`}
                  >
                    {step.step}. {step.title}
                  </p>
                  {ts && (
                    <span className="text-[10px] font-medium text-[#686B78] tabular-nums">
                      {ts} IST
                    </span>
                  )}
                </div>

                {step.subtitle && (
                  <p
                    className={`text-[11px] leading-snug ${
                      step.state === "failed"
                        ? "font-semibold text-[#D32F2F]"
                        : "text-[#686B78]"
                    }`}
                  >
                    {step.subtitle}
                  </p>
                )}

                {step.badgeRefValue && (
                  <p className="inline-flex flex-wrap items-center gap-1 rounded-md border border-[#EAECEF] bg-white px-2 py-0.5 font-mono text-[10px] font-bold text-[#111827]">
                    <span className="font-sans font-semibold text-[#686B78]">
                      {step.badgeRefLabel}:
                    </span>
                    <span>{step.badgeRefValue}</span>
                  </p>
                )}

                {step.payuNote && (
                  <p className="text-[10px] text-[#686B78]">
                    PayU status: <span className="font-semibold text-[#111827]">{step.payuNote}</span>
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
