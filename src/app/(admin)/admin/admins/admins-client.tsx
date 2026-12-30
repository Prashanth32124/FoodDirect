"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Loader2,
  Lock,
  MailPlus,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { ConfirmActionModal } from "@/components/admin/ConfirmActionModal";

interface AdminUserItem {
  id: string;
  phone: string;
  email: string | null;
  full_name: string | null;
  admin_role: "ADMIN" | "SUPER_ADMIN";
  created_at: string;
}

interface PendingInviteItem {
  id: string;
  email: string;
  admin_role: "ADMIN";
  status: string;
  created_at: string;
}

export function AdminsClient() {
  const [admins, setAdmins] = useState<AdminUserItem[]>([]);
  const [pendingInvites, setPendingInvites] = useState<PendingInviteItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [emailInput, setEmailInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<{
    idOrEmail: string;
    label: string;
    kind: "REVOKE_ADMIN" | "CANCEL_INVITE";
  } | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const loadAdmins = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/admins", {
        cache: "no-store",
        credentials: "same-origin",
      });
      const json = (await res.json()) as {
        admins?: AdminUserItem[];
        pending_invites?: PendingInviteItem[];
        error?: string;
      };
      if (!res.ok) {
        setError(json.error ?? "Failed to load admins.");
        return;
      }
      setAdmins(json.admins ?? []);
      setPendingInvites(json.pending_invites ?? []);
    } catch {
      setError("Could not reach /api/admin/admins.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAdmins();
  }, [loadAdmins]);

  async function handleAddAdmin(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    const email = emailInput.trim().toLowerCase();
    if (!email || !email.includes("@")) {
      setError("Please enter a valid email address.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/admin/admins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ email }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        mode?: string;
        error?: string;
      };
      if (!res.ok) {
        setError(json.error ?? "Could not add admin.");
        return;
      }
      setMessage(
        json.mode === "PROMOTED_EXISTING"
          ? `${email} has been promoted to ADMIN.`
          : `Invite saved for ${email}. They will automatically become ADMIN upon first verified login.`
      );
      setEmailInput("");
      await loadAdmins();
    } catch {
      setError("Network error while adding admin.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRevoke(idOrEmail: string, label: string) {
    setError(null);
    setConfirmError(null);
    setMessage(null);
    setBusyKey(idOrEmail);
    try {
      const res = await fetch(
        `/api/admin/admins/${encodeURIComponent(idOrEmail)}`,
        {
          method: "DELETE",
          credentials: "same-origin",
        }
      );
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setConfirmError(json.error ?? "Could not revoke admin access.");
        return;
      }
      setMessage(
        confirmTarget?.kind === "CANCEL_INVITE"
          ? `Cancelled pending admin invite for ${label}.`
          : `Revoked admin access for ${label}.`
      );
      setConfirmTarget(null);
      await loadAdmins();
    } catch {
      setConfirmError("Network error while revoking admin.");
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[#111827]">
            Manage Admins
          </h1>
          <p className="text-[13px] text-[#686B78]">
            Super Admin only. Add existing users or pre-invite verified emails
            to grant ADMIN access for partner approvals.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAdmins()}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
        >
          <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Add Admin Form */}
      <form
        onSubmit={(e) => void handleAddAdmin(e)}
        className="flex flex-col gap-3 rounded-2xl border border-[#EAECEF] bg-white p-5 sm:flex-row sm:items-end"
      >
        <div className="flex-1 space-y-1.5">
          <label
            htmlFor="admin-email"
            className="text-[12px] font-bold text-[#111827]"
          >
            Add or Pre-Invite Admin by Email
          </label>
          <input
            id="admin-email"
            type="email"
            value={emailInput}
            onChange={(e) => setEmailInput(e.target.value)}
            placeholder="teammate@example.com"
            className="h-11 w-full rounded-xl border border-[#EAECEF] bg-[#F4F5F7] px-3.5 text-[14px] font-semibold text-[#111827] focus:border-[#00A859] focus:bg-white focus:outline-none"
          />
        </div>
        <button
          type="submit"
          disabled={submitting || !emailInput.trim()}
          className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-[#00A859] px-5 text-sm font-bold text-white hover:bg-[#008F4C] disabled:opacity-55"
        >
          {submitting ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <MailPlus className="size-4" />
          )}
          <span>Grant Admin Access</span>
        </button>
      </form>

      {error && (
        <div className="rounded-xl border border-[#D32F2F]/25 bg-red-50 px-4 py-3 text-[13px] font-semibold text-[#D32F2F]">
          {error}
        </div>
      )}

      {message && (
        <div className="rounded-xl border border-[#00A859]/30 bg-[#00A859]/10 px-4 py-3 text-[13px] font-semibold text-[#008F4C]">
          {message}
        </div>
      )}

      {/* Active Admins */}
      <section className="space-y-3 rounded-2xl border border-[#EAECEF] bg-white p-5">
        <div className="flex items-center gap-2">
          <ShieldCheck className="size-4 text-[#00A859]" />
          <h2 className="text-[15px] font-extrabold text-[#111827]">
            Active Admins ({admins.length})
          </h2>
        </div>

        {loading ? (
          <p className="py-6 text-center text-[13px] text-[#686B78]">
            Loading active admins...
          </p>
        ) : (
          <div className="divide-y divide-[#EAECEF]">
            {admins.map((item) => {
              const isSuper = item.admin_role === "SUPER_ADMIN";
              const label = item.email ?? item.phone;
              return (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-[14px] font-bold text-[#111827]">
                        {item.full_name || label}
                      </p>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                          isSuper
                            ? "bg-[#111827] text-white"
                            : "bg-[#00A859]/15 text-[#008F4C]"
                        }`}
                      >
                        {item.admin_role}
                      </span>
                    </div>
                    <p className="truncate text-[12px] text-[#686B78]">
                      {item.email ?? item.phone}
                    </p>
                  </div>

                  {isSuper ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#F4F5F7] px-3 py-1 text-[11px] font-bold text-[#686B78]">
                      <Lock className="size-3" />
                      <span>Locked</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={busyKey === item.id}
                      onClick={() => {
                        setConfirmError(null);
                        setConfirmTarget({
                          idOrEmail: item.id,
                          label,
                          kind: "REVOKE_ADMIN",
                        });
                      }}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#D32F2F] bg-white px-3 text-[12px] font-bold text-[#D32F2F] hover:bg-red-50 disabled:opacity-50"
                    >
                      <Trash2 className="size-3.5" />
                      <span>Revoke</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Pending Invites */}
      <section className="space-y-3 rounded-2xl border border-[#EAECEF] bg-white p-5">
        <h2 className="text-[15px] font-extrabold text-[#111827]">
          Pending Invites ({pendingInvites.length})
        </h2>

        {pendingInvites.length === 0 ? (
          <p className="py-4 text-[13px] text-[#686B78]">
            No pending admin invites.
          </p>
        ) : (
          <div className="divide-y divide-[#EAECEF]">
            {pendingInvites.map((invite) => (
              <div
                key={invite.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="truncate text-[14px] font-bold text-[#111827]">
                      {invite.email}
                    </p>
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-extrabold text-amber-800">
                      PENDING
                    </span>
                  </div>
                  <p className="text-[11px] text-[#686B78]">
                    Invited {new Date(invite.created_at).toLocaleString("en-IN")}
                  </p>
                </div>

                <button
                  type="button"
                  disabled={busyKey === invite.email}
                  onClick={() => {
                    setConfirmError(null);
                    setConfirmTarget({
                      idOrEmail: invite.email,
                      label: invite.email,
                      kind: "CANCEL_INVITE",
                    });
                  }}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#EAECEF] bg-[#F4F5F7] px-3 text-[12px] font-bold text-[#111827] hover:bg-red-50 hover:text-[#D32F2F] disabled:opacity-50"
                >
                  <Trash2 className="size-3.5" />
                  <span>Cancel Invite</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {confirmTarget && (
        <ConfirmActionModal
          open
          title={
            confirmTarget.kind === "CANCEL_INVITE"
              ? "Cancel Pending Admin Invite"
              : "Revoke Admin Access"
          }
          description={
            confirmTarget.kind === "CANCEL_INVITE"
              ? "This removes the pending invite so this email will no longer receive ADMIN access upon sign-in."
              : "This immediately removes ADMIN permissions from this account. They will retain regular Customer access."
          }
          details={[{ label: "Target Account", value: confirmTarget.label }]}
          confirmLabel={
            confirmTarget.kind === "CANCEL_INVITE"
              ? "Cancel Invite"
              : "Revoke Access"
          }
          tone="danger"
          submitting={busyKey === confirmTarget.idOrEmail}
          error={confirmError}
          onCancel={() => {
            if (!busyKey) {
              setConfirmTarget(null);
              setConfirmError(null);
            }
          }}
          onConfirm={() =>
            handleRevoke(confirmTarget.idOrEmail, confirmTarget.label)
          }
        />
      )}
    </div>
  );
}
