"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  Loader2,
  Lock,
  Mail,
  MessageCircle,
  Trash2,
  UserRound,
  X,
} from "lucide-react";

interface EditProfileUser {
  full_name: string | null;
  phone: string;
  email?: string | null;
  phone_verified?: boolean;
  role?: string;
}

interface EditProfileModalProps {
  open: boolean;
  user: EditProfileUser | null;
  onClose: () => void;
  onSaved: (updated: {
    full_name: string;
    phone: string;
    phone_verified?: boolean;
  }) => void | Promise<void>;
  onVerifyPhone?: () => void;
}

export function EditProfileModal({
  open,
  user,
  onClose,
  onSaved,
  onVerifyPhone,
}: EditProfileModalProps) {
  const [nameInput, setNameInput] = useState(user?.full_name ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setNameInput(user?.full_name ?? "");
      setError(null);
      setSuccess(null);
      setSaving(false);
    }
  }, [open, user?.full_name]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, saving, onClose]);

  if (!open || !user) return null;

  const isPhoneUnverified = user.phone_verified === false;
  const isNameUnchanged = nameInput.trim() === (user.full_name ?? "").trim();

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setSuccess(null);

    const trimmed = nameInput.trim();
    if (trimmed.length < 2) {
      setError("Please enter at least 2 characters for your name.");
      return;
    }
    if (trimmed.length > 80) {
      setError("Name must be 80 characters or fewer.");
      return;
    }

    setSaving(true);
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ full_name: trimmed }),
      });

      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        user?: {
          full_name?: string | null;
          phone?: string;
          phone_verified?: boolean;
        };
      };

      if (!res.ok) {
        setError(json.error ?? "Could not update your name. Please try again.");
        return;
      }

      const nextName =
        typeof json.user?.full_name === "string"
          ? json.user.full_name
          : trimmed;

      setNameInput(nextName);
      setSuccess("Name updated successfully.");
      await onSaved({
        full_name: nextName,
        phone: json.user?.phone ?? user?.phone ?? "",
        phone_verified: json.user?.phone_verified ?? user?.phone_verified,
      });
    } catch {
      setError("Network error while saving your profile. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-profile-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div className="w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-[0_20px_50px_rgba(17,24,39,0.22)]">
        <div className="flex items-start justify-between border-b border-[#EAECEF] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex size-9 items-center justify-center rounded-xl bg-[#00A859]/12 text-[#00A859]">
              <UserRound className="size-5" />
            </span>
            <div>
              <h2
                id="edit-profile-title"
                className="text-[16px] font-extrabold text-[#111827]"
              >
                Edit Profile
              </h2>
              <p className="text-[11px] font-semibold text-[#686B78]">
                Update your display name for orders and receipts
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close edit profile modal"
            className="rounded-full p-1.5 text-[#686B78] hover:bg-[#F4F5F7]"
          >
            <X className="size-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 p-5">
          {error && (
            <div
              role="alert"
              className="rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/6 px-3.5 py-2.5 text-[12px] font-semibold text-[#D32F2F]"
            >
              {error}
            </div>
          )}

          {success && (
            <div
              role="status"
              className="flex items-center gap-2 rounded-xl border border-[#00A859]/25 bg-[#00A859]/10 px-3.5 py-2.5 text-[12px] font-semibold text-[#008F4C]"
            >
              <CheckCircle2 className="size-4 shrink-0" />
              <span>{success}</span>
            </div>
          )}

          <div className="space-y-1.5">
            <label
              htmlFor="edit-profile-full-name"
              className="block text-[11px] font-bold tracking-wide text-[#686B78] uppercase"
            >
              Full Name
            </label>
            <input
              id="edit-profile-full-name"
              name="full_name"
              type="text"
              value={nameInput}
              onChange={(e) => {
                setNameInput(e.target.value);
                if (error) setError(null);
                if (success) setSuccess(null);
              }}
              placeholder="Enter your full name"
              maxLength={80}
              autoComplete="name"
              className="h-11 w-full rounded-xl border border-[#EAECEF] bg-white px-3.5 text-[14px] font-semibold text-[#111827] placeholder:font-normal placeholder:text-[#686B78]/70 focus:border-[#00A859] focus:outline-none focus:ring-2 focus:ring-[#00A859]/20"
            />
            <p className="text-right text-[10px] font-medium text-[#686B78] tabular-nums">
              {nameInput.trim().length}/80
            </p>
          </div>

          {user.email && (
            <div className="space-y-1.5">
              <span className="block text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
                Signed-in Email
              </span>
              <div className="flex h-11 w-full items-center gap-2 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] px-3.5 text-[13px] font-semibold text-[#686B78]">
                <Mail className="size-4 shrink-0 text-[#686B78]" />
                <span className="truncate">{user.email}</span>
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
                Phone Number
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-[#F4F5F7] px-2 py-0.5 text-[10px] font-bold text-[#686B78]">
                <Lock className="size-3" />
                <span>Locked</span>
              </span>
            </div>

            {isPhoneUnverified ? (
              <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-amber-900">
                  <Lock className="size-4 shrink-0 text-amber-700" />
                  <span>Not verified yet</span>
                </div>
                <p className="text-[11px] font-medium text-amber-800">
                  Phone number cannot be edited here. Verify via WhatsApp.
                </p>
                {onVerifyPhone && (
                  <button
                    type="button"
                    onClick={onVerifyPhone}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#25D366] px-3 py-1.5 text-[11px] font-bold text-white hover:bg-[#1EBE5D]"
                  >
                    <MessageCircle className="size-3.5" />
                    <span>Verify on WhatsApp (Free)</span>
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="flex h-11 w-full cursor-not-allowed items-center justify-between rounded-xl border border-[#EAECEF] bg-[#F4F5F7] px-3.5 text-[14px] font-semibold text-[#686B78] select-none">
                  <span className="flex items-center gap-2 truncate tabular-nums">
                    <CheckCircle2 className="size-4 shrink-0 text-[#00A859]" />
                    <span className="truncate">{user.phone}</span>
                  </span>
                  <Lock className="size-4 shrink-0 text-[#686B78]" />
                </div>
                <p className="text-[11px] font-medium text-[#686B78]">
                  Verified phone number cannot be changed.
                </p>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#EAECEF] pt-3">
            <Link
              href="/delete-account"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#D32F2F] hover:underline"
            >
              <Trash2 className="size-3.5" />
              <span>Delete Account</span>
            </Link>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="inline-flex h-10 items-center justify-center rounded-xl border border-[#EAECEF] bg-white px-4 text-[13px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
              >
                Close
              </button>
              <button
                type="submit"
                disabled={saving || isNameUnchanged}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-[#00A859] px-5 text-[13px] font-extrabold text-white transition-colors hover:bg-[#008F4C] disabled:opacity-50"
              >
                {saving ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    <span>Saving...</span>
                  </>
                ) : (
                  <span>Save Name</span>
                )}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
