"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Ban,
  CheckCircle2,
  ExternalLink,
  FileText,
  Loader2,
  RefreshCw,
  Search,
  XCircle,
} from "lucide-react";
import { ConfirmActionModal } from "@/components/admin/ConfirmActionModal";
import {
  filterPartnerApplications,
  paginateItems,
} from "@/lib/admin-helpers";
import type { PartnerApprovalStatus, PartnerType } from "@/types/database";

interface ApplicationDoc {
  doc_type: string;
  file_name: string;
  content_type: string;
  uploaded_at: string;
  signed_url: string | null;
}

interface AdminApplication {
  id: string;
  user_id: string;
  partner_type: PartnerType;
  status: PartnerApprovalStatus;
  rejection_reason: string | null;
  submitted_at: string;
  reviewed_at: string | null;
  documents_json: ApplicationDoc[];
  metadata_json: Record<string, unknown>;
  applicant: {
    id: string;
    full_name: string | null;
    phone: string;
    email: string | null;
  } | null;
  reviewer: {
    id: string;
    full_name: string | null;
    email: string | null;
  } | null;
}

interface ConfirmDecisionState {
  app: AdminApplication;
  decision: "REJECT" | "SUSPEND";
}

const PAGE_SIZE = 20;

const STATUS_BADGE: Record<PartnerApprovalStatus, string> = {
  NOT_APPLIED: "bg-[#F4F5F7] text-[#686B78]",
  PENDING: "bg-amber-100 text-amber-800",
  APPROVED: "bg-[#00A859]/15 text-[#008F4C]",
  REJECTED: "bg-red-100 text-[#D32F2F]",
  SUSPENDED: "bg-slate-200 text-slate-800",
};

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

export function ApprovalsClient() {
  const [applications, setApplications] = useState<AdminApplication[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>("PENDING");
  const [typeFilter, setTypeFilter] = useState<string>("ALL");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [reasonsById, setReasonsById] = useState<Record<string, string>>({});
  const [confirmState, setConfirmState] = useState<ConfirmDecisionState | null>(
    null
  );
  const [confirmSubmitting, setConfirmSubmitting] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [debouncedSearch, statusFilter, typeFilter]);

  const loadApplications = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (statusFilter !== "ALL") qs.set("status", statusFilter);
      if (typeFilter !== "ALL") qs.set("type", typeFilter);
      const res = await fetch(`/api/admin/applications?${qs.toString()}`, {
        cache: "no-store",
        credentials: "same-origin",
      });
      const json = (await res.json()) as {
        applications?: AdminApplication[];
        error?: string;
      };
      if (!res.ok) {
        setError(json.error ?? "Failed to load partner applications.");
        return;
      }
      setApplications(json.applications ?? []);
    } catch {
      setError("Could not reach /api/admin/applications.");
    } finally {
      setLoading(false);
    }
  }, [statusFilter, typeFilter]);

  useEffect(() => {
    void loadApplications();
  }, [loadApplications]);

  async function submitDecision(
    appId: string,
    decision: "APPROVE" | "REJECT" | "SUSPEND",
    reasonInput?: string
  ): Promise<boolean> {
    const reason = (reasonInput ?? reasonsById[appId] ?? "").trim();
    if (decision === "REJECT" && reason.length < 3) {
      const msg = "Please enter a rejection reason (at least 3 characters).";
      if (confirmState) {
        setConfirmError(msg);
      } else {
        setError(msg);
      }
      return false;
    }

    setError(null);
    setConfirmError(null);
    if (confirmState) {
      setConfirmSubmitting(true);
    } else {
      setBusyId(appId);
    }

    try {
      const res = await fetch(`/api/admin/applications/${appId}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          decision,
          ...(reason ? { reason } : {}),
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        const msg = json.error ?? "Failed to save decision.";
        if (confirmState) {
          setConfirmError(msg);
        } else {
          setError(msg);
        }
        return false;
      }
      setReasonsById((prev) => {
        const next = { ...prev };
        delete next[appId];
        return next;
      });
      await loadApplications();
      return true;
    } catch {
      const msg = "Network error while updating application.";
      if (confirmState) {
        setConfirmError(msg);
      } else {
        setError(msg);
      }
      return false;
    } finally {
      setBusyId(null);
      setConfirmSubmitting(false);
    }
  }

  const searchableApplications = useMemo(
    () =>
      applications.map((app) => {
        const meta = app.metadata_json ?? {};
        return {
          ...app,
          full_name: app.applicant?.full_name ?? null,
          phone: app.applicant?.phone ?? null,
          email: app.applicant?.email ?? null,
          driver_vehicle_number: asText(meta.vehicle_number),
          driver_license_number: asText(meta.license_number),
          merchant_restaurant_name:
            asText(meta.restaurant_name) ?? asText(meta.business_name),
          merchant_area: asText(meta.area) ?? asText(meta.city),
        };
      }),
    [applications]
  );

  const filteredApplications = useMemo(
    () => filterPartnerApplications(searchableApplications, debouncedSearch),
    [searchableApplications, debouncedSearch]
  );

  const pagedApplications = useMemo(
    () => paginateItems(filteredApplications, visibleCount),
    [filteredApplications, visibleCount]
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[#111827]">
            Partner Approvals
          </h1>
          <p className="text-[13px] text-[#686B78]">
            Review Drivers and Restaurants. Verification documents load via
            short-lived private signed URLs (10-minute expiry).
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadApplications()}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
        >
          <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Filters & Search */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          {(["ALL", "DRIVER", "MERCHANT"] as const).map((type) => (
            <button
              key={type}
              type="button"
              onClick={() => setTypeFilter(type)}
              className={`h-8 rounded-full px-3 text-[12px] font-bold transition-colors ${
                typeFilter === type
                  ? "bg-[#111827] text-white"
                  : "border border-[#EAECEF] bg-white text-[#686B78] hover:text-[#111827]"
              }`}
            >
              {type === "ALL"
                ? "All Types"
                : type === "DRIVER"
                  ? "Drivers"
                  : "Restaurants"}
            </button>
          ))}

          <span className="mx-1 hidden h-4 w-px bg-[#EAECEF] sm:inline-block" />

          {(
            ["PENDING", "APPROVED", "REJECTED", "SUSPENDED", "ALL"] as const
          ).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`h-8 rounded-full px-3 text-[12px] font-bold transition-colors ${
                statusFilter === st
                  ? "bg-[#00A859] text-white"
                  : "border border-[#EAECEF] bg-white text-[#686B78] hover:text-[#111827]"
              }`}
            >
              {st}
            </button>
          ))}
        </div>

        <div className="relative w-full shrink-0 lg:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[#686B78]" />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            aria-label="Search partner applications"
            placeholder="Search name, phone, email, vehicle, or kitchen..."
            className="h-9 w-full rounded-xl bg-[#F4F5F7] pl-9 pr-3 text-[12px] font-medium text-[#111827] placeholder:text-[#686B78] focus:outline-none focus:ring-2 focus:ring-[#00A859]/30"
          />
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-[#D32F2F]/25 bg-red-50 px-4 py-3 text-[13px] font-semibold text-[#D32F2F]">
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-[#EAECEF] bg-white py-14 text-[13px] font-semibold text-[#686B78]">
          <Loader2 className="size-4 animate-spin text-[#00A859]" />
          <span>Loading partner applications...</span>
        </div>
      ) : filteredApplications.length === 0 ? (
        <div className="rounded-2xl border border-[#EAECEF] bg-white p-10 text-center">
          <p className="text-[15px] font-bold text-[#111827]">
            No applications match these filters.
          </p>
          <p className="mt-1 text-[13px] text-[#686B78]">
            New Driver and Restaurant document submissions will appear here for
            review.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {pagedApplications.items.map((app) => {
            const busy = busyId === app.id;
            const metaEntries = Object.entries(app.metadata_json ?? {});
            return (
              <div
                key={app.id}
                className="space-y-4 rounded-2xl border border-[#EAECEF] bg-white p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full bg-[#111827] px-2.5 py-0.5 text-[10px] font-extrabold text-white">
                        {app.partner_type}
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ${STATUS_BADGE[app.status]}`}
                      >
                        {app.status}
                      </span>
                    </div>
                    <h2 className="text-[16px] font-extrabold text-[#111827]">
                      {app.applicant?.full_name || "Unnamed Applicant"}
                    </h2>
                    <p className="text-[12px] text-[#686B78]">
                      {app.applicant?.phone}
                      {app.applicant?.email ? ` • ${app.applicant.email}` : ""}
                    </p>
                  </div>

                  <div className="text-right text-[11px] text-[#686B78]">
                    <p>
                      Submitted:{" "}
                      {new Date(app.submitted_at).toLocaleString("en-IN")}
                    </p>
                    {app.reviewed_at && (
                      <p>
                        Reviewed:{" "}
                        {new Date(app.reviewed_at).toLocaleString("en-IN")}
                        {app.reviewer?.email ? ` by ${app.reviewer.email}` : ""}
                      </p>
                    )}
                  </div>
                </div>

                {metaEntries.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {metaEntries.map(([key, value]) => (
                      <span
                        key={key}
                        className="rounded-lg bg-[#F4F5F7] px-2.5 py-1 text-[12px] font-semibold text-[#111827]"
                      >
                        <span className="text-[#686B78]">
                          {key.replace(/_/g, " ")}:
                        </span>{" "}
                        {String(value)}
                      </span>
                    ))}
                  </div>
                )}

                {app.rejection_reason && (
                  <div className="rounded-xl border border-[#D32F2F]/20 bg-red-50 px-3 py-2 text-[12px] text-[#D32F2F]">
                    <strong>Last reason:</strong> {app.rejection_reason}
                  </div>
                )}

                {/* Signed Document Previews */}
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {app.documents_json.map((doc) => {
                    const isImage = doc.content_type.startsWith("image/");
                    return (
                      <div
                        key={`${app.id}-${doc.doc_type}-${doc.uploaded_at}`}
                        className="flex flex-col gap-2 rounded-xl border border-[#EAECEF] bg-[#F8FAFC] p-3"
                      >
                        {isImage && doc.signed_url ? (
                          <img
                            src={doc.signed_url}
                            alt={doc.doc_type}
                            className="h-32 w-full rounded-lg border border-[#EAECEF] bg-white object-cover"
                          />
                        ) : (
                          <div className="flex h-32 items-center justify-center rounded-lg border border-[#EAECEF] bg-white text-[#686B78]">
                            <FileText className="size-8" />
                          </div>
                        )}
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <div className="min-w-0">
                            <p className="truncate font-bold text-[#111827]">
                              {doc.doc_type.replace(/_/g, " ").toUpperCase()}
                            </p>
                            <p className="truncate text-[#686B78]">
                              {doc.file_name}
                            </p>
                          </div>
                          {doc.signed_url && (
                            <a
                              href={doc.signed_url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex shrink-0 items-center gap-1 font-bold text-[#00A859] hover:underline"
                            >
                              <span>Open</span>
                              <ExternalLink className="size-3" />
                            </a>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Decision Controls */}
                <div className="flex flex-col gap-2 border-t border-[#EAECEF] pt-3 sm:flex-row sm:items-center">
                  <input
                    type="text"
                    aria-label={`Review note for ${
                      app.applicant?.full_name || app.applicant?.phone || app.id
                    }`}
                    value={reasonsById[app.id] ?? ""}
                    onChange={(e) =>
                      setReasonsById((prev) => ({
                        ...prev,
                        [app.id]: e.target.value,
                      }))
                    }
                    placeholder="Optional note (will pre-fill Reject / Suspend dialog)"
                    className="h-9 flex-1 rounded-lg border border-[#EAECEF] bg-[#F4F5F7] px-3 text-[12px] text-[#111827] focus:border-[#00A859] focus:bg-white focus:outline-none"
                  />
                  <div className="flex shrink-0 flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy || app.status === "APPROVED"}
                      onClick={() => void submitDecision(app.id, "APPROVE")}
                      className="inline-flex h-9 items-center gap-1 rounded-lg bg-[#00A859] px-3 text-[12px] font-bold text-white hover:bg-[#008F4C] disabled:opacity-45"
                    >
                      <CheckCircle2 className="size-3.5" />
                      <span>Approve</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setConfirmError(null);
                        setConfirmState({ app, decision: "REJECT" });
                      }}
                      className="inline-flex h-9 items-center gap-1 rounded-lg border border-[#D32F2F] bg-white px-3 text-[12px] font-bold text-[#D32F2F] hover:bg-red-50 disabled:opacity-45"
                    >
                      <XCircle className="size-3.5" />
                      <span>Reject</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy || app.status === "SUSPENDED"}
                      onClick={() => {
                        setConfirmError(null);
                        setConfirmState({ app, decision: "SUSPEND" });
                      }}
                      className="inline-flex h-9 items-center gap-1 rounded-lg border border-[#EAECEF] bg-[#F4F5F7] px-3 text-[12px] font-bold text-[#111827] hover:bg-[#EAECEF] disabled:opacity-45"
                    >
                      <Ban className="size-3.5" />
                      <span>Suspend</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}

          {pagedApplications.hasMore && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => setVisibleCount((prev) => prev + PAGE_SIZE)}
                className="h-9 rounded-xl border border-[#EAECEF] bg-white px-4 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
              >
                Show more ({pagedApplications.remaining} remaining)
              </button>
            </div>
          )}
        </div>
      )}

      {confirmState && (
        <ConfirmActionModal
          open
          title={
            confirmState.decision === "REJECT"
              ? "Reject Partner Application"
              : "Suspend Partner Account"
          }
          description={
            confirmState.decision === "REJECT"
              ? "The applicant will see this rejection reason and must re-submit updated documents before gaining partner access."
              : "Suspending immediately blocks this partner from accessing the Driver or Merchant console and takes drivers offline."
          }
          details={[
            {
              label: "Applicant",
              value:
                confirmState.app.applicant?.full_name ||
                confirmState.app.applicant?.phone ||
                "Partner",
            },
            { label: "Type", value: confirmState.app.partner_type },
            { label: "Current Status", value: confirmState.app.status },
          ]}
          confirmLabel={
            confirmState.decision === "REJECT"
              ? "Confirm Reject"
              : "Confirm Suspend"
          }
          tone="danger"
          reasonLabel={
            confirmState.decision === "REJECT"
              ? "Rejection Reason"
              : "Suspension Reason"
          }
          reasonPlaceholder={
            confirmState.decision === "REJECT"
              ? "Explain what document or detail is missing/invalid..."
              : "Explain why this partner is being suspended..."
          }
          reasonRequired
          initialReason={reasonsById[confirmState.app.id] ?? ""}
          submitting={confirmSubmitting}
          error={confirmError}
          onCancel={() => {
            if (!confirmSubmitting) {
              setConfirmState(null);
              setConfirmError(null);
            }
          }}
          onConfirm={async (reason) => {
            const ok = await submitDecision(
              confirmState.app.id,
              confirmState.decision,
              reason
            );
            if (ok) {
              setConfirmState(null);
            }
          }}
        />
      )}
    </div>
  );
}
