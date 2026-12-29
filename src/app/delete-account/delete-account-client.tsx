"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { CheckCircle2, Loader2, LogIn, Trash2 } from "lucide-react";

interface MeSummary {
  user: {
    id: string;
    full_name: string | null;
    phone: string;
  };
}

interface DeletionResponse {
  deleted: boolean;
  deleted_data?: string[];
  retained_data?: string[];
  timeline?: string;
  error?: string;
}

export function DeleteAccountClient() {
  const [loading, setLoading] = useState(true);
  const [me, setMe] = useState<MeSummary | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<DeletionResponse | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/me", { cache: "no-store", credentials: "same-origin" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: MeSummary | null) => {
        if (active) setMe(data);
      })
      .catch(() => {
        if (active) setMe(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleDelete() {
    if (!confirmed || submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/me/delete-account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ confirm: true }),
      });
      const json = (await res.json().catch(() => ({}))) as DeletionResponse;
      if (!res.ok) {
        setError(
          json.error ??
            "Could not delete your account right now. Please try again or email support@fooddirect.in."
        );
        return;
      }
      setResult(json);
      setMe(null);
    } catch {
      setError("Network error while deleting your account. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-border bg-muted/40 p-4 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        <span>Checking your sign-in status...</span>
      </div>
    );
  }

  if (result?.deleted) {
    return (
      <div className="space-y-2 rounded-xl border border-[#00A859]/30 bg-[#00A859]/8 p-4 text-xs">
        <div className="flex items-center gap-2 text-sm font-bold text-[#008F4C]">
          <CheckCircle2 className="size-4 shrink-0" />
          <span>Your Food Direct account has been deleted</span>
        </div>
        {result.timeline && (
          <p className="text-foreground/90">{result.timeline}</p>
        )}
        <Link
          href="/"
          className="mt-2 inline-flex h-9 items-center rounded-lg bg-[#00A859] px-4 text-xs font-bold text-white hover:bg-[#008F4C]"
        >
          Return to Food Direct
        </Link>
      </div>
    );
  }

  if (!me) {
    return (
      <div className="space-y-3 rounded-xl border border-border bg-muted/40 p-4">
        <p className="text-xs font-medium text-foreground/90">
          Sign in to your Food Direct account to delete it immediately online,
          or email us below if you no longer have access to the app.
        </p>
        <Link
          href="/login?next=/delete-account"
          className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#00A859] px-4 text-xs font-bold text-white hover:bg-[#008F4C]"
        >
          <LogIn className="size-4" />
          <span>Sign In to Delete Account Online</span>
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4">
      <div className="space-y-0.5 text-xs">
        <p className="font-bold text-primary">
          Signed in as: {me.user.full_name || "Food Direct Account"}
        </p>
        <p className="text-muted-foreground tabular-nums">{me.user.phone}</p>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-white px-3 py-2 text-xs font-semibold text-destructive"
        >
          {error}
        </div>
      )}

      <label className="flex cursor-pointer items-start gap-2.5 text-xs font-medium text-foreground/90">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
          className="mt-0.5 size-4 accent-[#D32F2F]"
        />
        <span>
          I understand that deleting my Food Direct account is permanent and
          cannot be undone.
        </span>
      </label>

      <button
        type="button"
        disabled={!confirmed || submitting}
        onClick={() => void handleDelete()}
        className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#D32F2F] px-4 text-xs font-bold text-white transition-colors hover:bg-[#B71C1C] disabled:cursor-not-allowed disabled:opacity-50"
      >
        {submitting ? (
          <>
            <Loader2 className="size-4 animate-spin" />
            <span>Deleting Account...</span>
          </>
        ) : (
          <>
            <Trash2 className="size-4" />
            <span>Delete My Account Permanently</span>
          </>
        )}
      </button>
    </div>
  );
}
