"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  MessageCircle,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";

interface WhatsAppVerifyModalProps {
  open: boolean;
  onClose: () => void;
  onVerified: (phone: string) => void | Promise<void>;
  triggerReason?: "checkout" | "profile";
}

interface ChallengeState {
  code: string;
  status: "pending" | "verified" | "expired" | "conflict";
  error_message: string | null;
  expires_at: string;
  prefill_text: string;
  whatsapp_url: string;
  business_phone: string;
}

const POLL_INTERVAL_MS = 2500;

function formatRemaining(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function WhatsAppVerifyModal({
  open,
  onClose,
  onVerified,
  triggerReason = "checkout",
}: WhatsAppVerifyModalProps) {
  const [loading, setLoading] = useState(false);
  const [challenge, setChallenge] = useState<ChallengeState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verifiedPhone, setVerifiedPhone] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const completedRef = useRef(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onVerifiedRef = useRef(onVerified);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onVerifiedRef.current = onVerified;
    onCloseRef.current = onClose;
  }, [onVerified, onClose]);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const finishVerified = useCallback(
    (phone: string) => {
      if (completedRef.current) return;
      completedRef.current = true;
      setVerifiedPhone(phone);
      setError(null);
      void onVerifiedRef.current(phone);
      clearCloseTimer();
      closeTimerRef.current = setTimeout(() => {
        onCloseRef.current();
      }, 950);
    },
    [clearCloseTimer]
  );

  const startChallenge = useCallback(async () => {
    setLoading(true);
    setError(null);
    setCopied(false);

    try {
      const res = await fetch("/api/auth/phone-verify/start", {
        method: "POST",
        credentials: "same-origin",
      });
      const json = (await res.json().catch(() => ({}))) as {
        already_verified?: boolean;
        phone?: string;
        code?: string;
        expires_at?: string;
        prefill_text?: string;
        whatsapp_url?: string;
        business_phone?: string;
        error?: string;
      };

      if (!res.ok) {
        setError(json.error ?? "Could not start WhatsApp verification.");
        return;
      }

      if (json.already_verified && json.phone) {
        finishVerified(json.phone);
        return;
      }

      if (json.code && json.expires_at && json.whatsapp_url) {
        setChallenge({
          code: json.code,
          status: "pending",
          error_message: null,
          expires_at: json.expires_at,
          prefill_text:
            json.prefill_text ?? `Verify Food Direct: ${json.code}`,
          whatsapp_url: json.whatsapp_url,
          business_phone: json.business_phone ?? "",
        });
        setNowMs(Date.now());
      }
    } catch {
      setError("Network error while starting WhatsApp verification.");
    } finally {
      setLoading(false);
    }
  }, [finishVerified]);

  const pollStatus = useCallback(async () => {
    if (completedRef.current) return;
    try {
      const res = await fetch("/api/auth/phone-verify/status", {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (!res.ok) return;

      const json = (await res.json()) as {
        phone_verified?: boolean;
        phone?: string | null;
        pending_challenge?: {
          code: string;
          status: "pending" | "verified" | "expired" | "conflict";
          error_message: string | null;
          expires_at: string;
          prefill_text?: string;
          whatsapp_url?: string;
          business_phone?: string;
        } | null;
      };

      if (json.phone_verified && json.phone) {
        finishVerified(json.phone);
        return;
      }

      if (json.pending_challenge) {
        const pc = json.pending_challenge;
        setChallenge((prev) => ({
          code: pc.code,
          status: pc.status,
          error_message: pc.error_message,
          expires_at: pc.expires_at,
          prefill_text:
            pc.prefill_text ??
            prev?.prefill_text ??
            `Verify Food Direct: ${pc.code}`,
          whatsapp_url: pc.whatsapp_url ?? prev?.whatsapp_url ?? "",
          business_phone: pc.business_phone ?? prev?.business_phone ?? "",
        }));
      }
    } catch {
      // Transient polling errors are ignored silently
    }
  }, [finishVerified]);

  useEffect(() => {
    if (!open) {
      completedRef.current = false;
      setVerifiedPhone(null);
      setChallenge(null);
      setError(null);
      setCopied(false);
      clearCloseTimer();
      return;
    }

    completedRef.current = false;
    setVerifiedPhone(null);
    void startChallenge();

    return () => {
      clearCloseTimer();
    };
  }, [open, startChallenge, clearCloseTimer]);

  // Countdown tick
  useEffect(() => {
    if (!open || !challenge || challenge.status !== "pending" || verifiedPhone) {
      return;
    }
    const tick = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(tick);
  }, [open, challenge, verifiedPhone]);

  // Poll every 2.5s + immediately on window focus / visibilitychange
  useEffect(() => {
    if (!open || verifiedPhone) return;

    const interval = setInterval(() => {
      void pollStatus();
    }, POLL_INTERVAL_MS);

    const handleFocus = () => {
      void pollStatus();
    };
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        void pollStatus();
      }
    };

    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [open, verifiedPhone, pollStatus]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !loading) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, loading, onClose]);

  async function handleCopy() {
    if (!challenge) return;
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(challenge.prefill_text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
      setCopyFailed(true);
    }
  }

  if (!open) return null;

  const remainingMs = challenge
    ? Date.parse(challenge.expires_at) - nowMs
    : 0;
  const isExpired =
    challenge?.status === "expired" ||
    (challenge?.status === "pending" && remainingMs <= 0);
  const isConflict = challenge?.status === "conflict";
  const hasBusinessNumber = Boolean(challenge?.business_phone);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="whatsapp-verify-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !loading) onClose();
      }}
    >
      <div className="w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-[0_20px_50px_rgba(17,24,39,0.22)]">
        <div className="flex items-start justify-between border-b border-[#EAECEF] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex size-9 items-center justify-center rounded-xl bg-[#25D366]/15 text-[#128C7E]">
              <MessageCircle className="size-5" />
            </span>
            <div>
              <h2
                id="whatsapp-verify-title"
                className="text-[16px] font-extrabold text-[#111827]"
              >
                Verify Phone on WhatsApp (Free)
              </h2>
              <p className="text-[11px] font-semibold text-[#686B78]">
                {triggerReason === "checkout"
                  ? "Required once before placing your first order"
                  : "One-tap WhatsApp number verification"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close verification modal"
            className="rounded-full p-1.5 text-[#686B78] hover:bg-[#F4F5F7]"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          {verifiedPhone ? (
            <div className="flex flex-col items-center gap-2 py-6 text-center">
              <span className="flex size-12 items-center justify-center rounded-full bg-[#00A859]/15 text-[#00A859]">
                <CheckCircle2 className="size-7" />
              </span>
              <p className="text-[16px] font-extrabold text-[#111827]">
                Phone verified ({verifiedPhone})
              </p>
              <p className="text-[12px] font-medium text-[#686B78]">
                {triggerReason === "checkout"
                  ? "Checkout is now unlocked!"
                  : "Your Food Direct account is verified."}
              </p>
            </div>
          ) : loading && !challenge ? (
            <div className="flex flex-col items-center gap-2 py-8 text-center">
              <Loader2 className="size-6 animate-spin text-[#00A859]" />
              <p className="text-[13px] font-semibold text-[#686B78]">
                Generating your one-time WhatsApp code...
              </p>
            </div>
          ) : error && !challenge ? (
            <div className="space-y-3">
              <div className="rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 p-3.5 text-[13px] font-semibold text-[#D32F2F]">
                {error}
              </div>
              <button
                type="button"
                disabled={loading}
                onClick={() => void startChallenge()}
                className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#00A859] text-[13px] font-bold text-white hover:bg-[#008F4C] disabled:opacity-50"
              >
                <RefreshCw className="size-4" />
                <span>Try Again</span>
              </button>
            </div>
          ) : challenge ? (
            <>
              {isConflict && (
                <div className="flex items-start gap-2.5 rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 p-3 text-[12px] font-semibold text-[#D32F2F]">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                  <span>
                    {challenge.error_message ??
                      "This WhatsApp number is already linked to another Food Direct account."}
                  </span>
                </div>
              )}

              {isExpired && !isConflict && (
                <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3 text-[12px] font-semibold text-amber-900">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                  <span>
                    This verification code expired. Generate a new code to
                    verify your number.
                  </span>
                </div>
              )}

              {!isConflict && !isExpired && (
                <>
                  <p className="text-[13px] leading-relaxed text-[#686B78]">
                    Tap below to send the pre-filled code from your WhatsApp.
                    There is{" "}
                    <span className="font-bold text-[#111827]">
                      no OTP waiting
                    </span>{" "}
                    — we verify you the moment your message arrives.
                  </p>

                  {hasBusinessNumber ? (
                    <a
                      href={challenge.whatsapp_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#25D366] text-[14px] font-extrabold text-white shadow-[0_4px_12px_rgba(37,211,102,0.28)] transition-colors hover:bg-[#1EBE5D]"
                    >
                      <MessageCircle className="size-4" />
                      <span>Open WhatsApp to Verify</span>
                      <ExternalLink className="size-3.5 opacity-85" />
                    </a>
                  ) : (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] font-semibold text-amber-900">
                      WhatsApp Business number is not configured yet. Please
                      contact support or use mobile OTP sign-in.
                    </div>
                  )}

                  <div className="rounded-xl border border-[#EAECEF] bg-[#F4F5F7] p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
                        Or send this exact message
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopy()}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#EAECEF] bg-white px-2.5 py-1 text-[11px] font-bold text-[#111827] hover:bg-[#EAECEF]/50"
                      >
                        {copied ? (
                          <>
                            <Check className="size-3 text-[#00A859]" />
                            <span className="text-[#00A859]">Copied!</span>
                          </>
                        ) : (
                          <>
                            <Copy className="size-3" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    </div>
                    <p className="mt-2 select-all rounded-lg bg-white px-3 py-2 font-mono text-[13px] font-bold text-[#111827]">
                      {challenge.prefill_text}
                    </p>
                    {copyFailed && (
                      <p className="mt-1 text-[10px] font-semibold text-amber-800">
                        Clipboard blocked — select and copy the message manually.
                      </p>
                    )}
                    {challenge.business_phone && (
                      <p className="mt-1.5 text-[11px] font-semibold text-[#686B78]">
                        Send to:{" "}
                        <span className="font-bold text-[#111827] tabular-nums">
                          {challenge.business_phone}
                        </span>
                      </p>
                    )}
                  </div>

                  <div className="flex items-center justify-between rounded-xl bg-[#00A859]/8 px-3.5 py-2.5 text-[12px]">
                    <span className="flex items-center gap-2 font-semibold text-[#008F4C]">
                      <Loader2 className="size-3.5 animate-spin" />
                      Waiting for your WhatsApp message...
                    </span>
                    <span className="font-mono text-[12px] font-bold text-[#008F4C] tabular-nums">
                      {formatRemaining(remainingMs)}
                    </span>
                  </div>
                </>
              )}

              {(isConflict || isExpired) && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void startChallenge()}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#00A859] text-[13px] font-extrabold text-white hover:bg-[#008F4C] disabled:opacity-50"
                >
                  {loading ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <RefreshCw className="size-4" />
                  )}
                  <span>Generate New Code</span>
                </button>
              )}

              {error && (
                <p className="text-[12px] font-semibold text-[#D32F2F]">
                  {error}
                </p>
              )}

              <div className="flex items-center justify-center gap-1.5 pt-1 text-[11px] font-medium text-[#686B78]">
                <ShieldCheck className="size-3.5 text-[#00A859]" />
                <span>
                  Used strictly for order &amp; delivery updates. ₹0 SMS fee.
                </span>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
