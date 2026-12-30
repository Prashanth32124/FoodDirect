"use client";

import { useEffect, useId, useState } from "react";
import { Loader2, X } from "lucide-react";

export interface ConfirmActionDetail {
  label: string;
  value: string;
}

export interface ConfirmActionModalProps {
  open: boolean;
  title: string;
  description: string;
  details?: ConfirmActionDetail[];
  confirmLabel: string;
  cancelLabel?: string;
  tone?: "danger" | "emerald";
  reasonLabel?: string;
  reasonPlaceholder?: string;
  reasonRequired?: boolean;
  initialReason?: string;
  submitting?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: (reason: string) => void | Promise<void>;
}

export function ConfirmActionModal({
  open,
  title,
  description,
  details,
  confirmLabel,
  cancelLabel = "Cancel",
  tone = "danger",
  reasonLabel,
  reasonPlaceholder,
  reasonRequired = false,
  initialReason = "",
  submitting = false,
  error = null,
  onCancel,
  onConfirm,
}: ConfirmActionModalProps) {
  const titleId = useId();
  const reasonId = useId();
  const [reason, setReason] = useState(initialReason);

  useEffect(() => {
    if (open) {
      setReason(initialReason);
    }
  }, [open, initialReason]);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !submitting) {
        onCancel();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, submitting, onCancel]);

  if (!open) return null;

  const trimmedReason = reason.trim();
  const confirmDisabled =
    submitting || Boolean(reasonLabel && reasonRequired && !trimmedReason);

  const confirmClass =
    tone === "emerald"
      ? "bg-[#00A859] hover:bg-[#008F4C] text-white"
      : "bg-[#D32F2F] hover:bg-[#B71C1C] text-white";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      onClick={() => {
        if (!submitting) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-[#EAECEF] bg-white p-5 shadow-xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#EAECEF] pb-3">
          <h3
            id={titleId}
            className="text-[16px] font-extrabold text-[#111827]"
          >
            {title}
          </h3>
          <button
            type="button"
            disabled={submitting}
            onClick={onCancel}
            aria-label="Close confirmation dialog"
            className="rounded-full p-1 text-[#686B78] hover:bg-[#F4F5F7] disabled:opacity-50"
          >
            <X className="size-4" />
          </button>
        </div>

        <p className="mt-3 text-[13px] leading-relaxed text-[#686B78]">
          {description}
        </p>

        {details && details.length > 0 && (
          <dl className="mt-3 space-y-1.5 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] p-3 text-[12px]">
            {details.map((item) => (
              <div
                key={item.label}
                className="flex items-start justify-between gap-3"
              >
                <dt className="shrink-0 font-semibold text-[#686B78]">
                  {item.label}
                </dt>
                <dd className="text-right font-bold text-[#111827] break-words">
                  {item.value}
                </dd>
              </div>
            ))}
          </dl>
        )}

        {reasonLabel && (
          <div className="mt-4">
            <label
              htmlFor={reasonId}
              className="mb-1.5 block text-[12px] font-bold text-[#111827]"
            >
              {reasonLabel}
              {reasonRequired && (
                <span className="ml-1 text-[#D32F2F]">*</span>
              )}
            </label>
            <textarea
              id={reasonId}
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={reasonPlaceholder}
              disabled={submitting}
              className="w-full rounded-xl border border-[#EAECEF] bg-[#F4F5F7] px-3 py-2 text-[13px] text-[#111827] placeholder:text-[#686B78] focus:border-[#00A859] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#00A859]/20 disabled:opacity-60"
            />
          </div>
        )}

        {error && (
          <div className="mt-3 rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-3 py-2 text-[12px] font-semibold text-[#D32F2F]">
            {error}
          </div>
        )}

        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            disabled={submitting}
            onClick={onCancel}
            className="h-10 rounded-xl border border-[#EAECEF] bg-white px-4 text-[13px] font-semibold text-[#111827] hover:bg-[#F4F5F7] disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={confirmDisabled}
            onClick={() => void onConfirm(trimmedReason)}
            className={`inline-flex h-10 items-center gap-1.5 rounded-xl px-4 text-[13px] font-bold transition-colors disabled:opacity-50 ${confirmClass}`}
          >
            {submitting && <Loader2 className="size-3.5 animate-spin" />}
            <span>{submitting ? "Working..." : confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
