"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  Clock,
  ExternalLink,
  FileText,
  Loader2,
  LogOut,
  RefreshCw,
  ShieldAlert,
  ShoppingBag,
  Trash2,
  Upload,
} from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";
import {
  extractPartnerFormDefaults,
  mergePartnerDocumentsForSubmit,
} from "@/lib/partner-helpers";
import {
  GRIEVANCE_OFFICER_EMAIL,
  isConfiguredEmail,
  PRIMARY_SUPPORT_PHONE,
  PRIMARY_SUPPORT_TEL,
} from "@/lib/support-constants";
import type { PartnerApprovalStatus, PartnerType } from "@/types/database";

interface SubmittedDoc {
  doc_type: string;
  storage_ref: string;
  file_name: string;
  content_type: string;
  uploaded_at: string;
  signed_url?: string | null;
}

interface PartnerApplication {
  id: string;
  partner_type: PartnerType;
  status: PartnerApprovalStatus;
  rejection_reason: string | null;
  submitted_at: string;
  reviewed_at: string | null;
  documents_json: SubmittedDoc[];
  metadata_json: Record<string, unknown>;
}

interface SelectedFileDoc {
  doc_type: string;
  label: string;
  file_name: string;
  content_type: string;
  data_url: string;
}

interface DocFieldSpec {
  key: string;
  label: string;
  required: boolean;
}

const DRIVER_DOC_FIELDS: readonly DocFieldSpec[] = [
  { key: "driving_license", label: "Driving License (Front/Back)", required: true },
  { key: "govt_id", label: "Government ID (Aadhaar / PAN)", required: true },
  { key: "vehicle_rc", label: "Vehicle Registration (RC)", required: false },
];

const MERCHANT_DOC_FIELDS: readonly DocFieldSpec[] = [
  { key: "fssai_license", label: "FSSAI License Certificate", required: true },
  { key: "pan_gst", label: "PAN Card or GST Certificate", required: true },
  { key: "bank_proof", label: "Store / Cancelled Cheque Proof", required: false },
];

const MAX_FILE_BYTES = 5 * 1024 * 1024;

export function PartnerVerificationGate({
  partnerType,
  status,
  rejectionReason,
  userLabel,
  onRefresh,
  onSignOut,
}: {
  partnerType: PartnerType;
  status: PartnerApprovalStatus;
  rejectionReason?: string | null;
  userLabel: string;
  onRefresh: () => Promise<void> | void;
  onSignOut: () => Promise<void> | void;
}) {
  const isDriver = partnerType === "DRIVER";
  const docFields = isDriver ? DRIVER_DOC_FIELDS : MERCHANT_DOC_FIELDS;
  const partnerTitle = isDriver
    ? "Delivery Partner Verification"
    : "Restaurant Partner Verification";

  const [application, setApplication] = useState<PartnerApplication | null>(
    null
  );
  const [loadingApp, setLoadingApp] = useState(true);
  const [showForm, setShowForm] = useState(status === "NOT_APPLIED");
  const [refreshing, setRefreshing] = useState(false);

  const [vehicleNumber, setVehicleNumber] = useState("");
  const [businessName, setBusinessName] = useState("");
  const [fssaiNumber, setFssaiNumber] = useState("");
  const [filesByKey, setFilesByKey] = useState<Record<string, SelectedFileDoc>>(
    {}
  );
  const [removedExistingTypes, setRemovedExistingTypes] = useState<Set<string>>(
    () => new Set()
  );
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);

  const prefilledAppIdRef = useRef<string | null>(null);
  const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  useEffect(() => {
    if (status === "NOT_APPLIED") {
      setShowForm(true);
    } else if (status === "PENDING" || status === "SUSPENDED") {
      setShowForm(false);
    }
  }, [status]);

  const loadApplication = useCallback(async () => {
    setLoadingApp(true);
    try {
      const res = await fetch("/api/partner/applications", {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (!res.ok) return;
      const json = (await res.json()) as {
        applications?: PartnerApplication[];
      };
      const match = (json.applications ?? []).find(
        (a) => a.partner_type === partnerType
      );
      setApplication(match ?? null);
      if (match && prefilledAppIdRef.current !== match.id) {
        prefilledAppIdRef.current = match.id;
        const defaults = extractPartnerFormDefaults(
          partnerType,
          match.metadata_json
        );
        if (defaults.vehicleNumber) {
          setVehicleNumber((prev) => prev || defaults.vehicleNumber);
        }
        if (defaults.businessName) {
          setBusinessName((prev) => prev || defaults.businessName);
        }
        if (defaults.fssaiNumber) {
          setFssaiNumber((prev) => prev || defaults.fssaiNumber);
        }
      }
    } catch {
      // Quiet fallback
    } finally {
      setLoadingApp(false);
    }
  }, [partnerType]);

  useEffect(() => {
    void loadApplication();
  }, [loadApplication]);

  async function handleRefreshStatus() {
    setRefreshing(true);
    try {
      await Promise.all([onRefresh(), loadApplication()]);
    } finally {
      setRefreshing(false);
    }
  }

  function handleFileChange(
    docKey: string,
    label: string,
    file: File | undefined
  ) {
    setFormError(null);
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      setFormError(`${label} exceeds 5 MB. Please upload a smaller file.`);
      return;
    }
    const allowed = [
      "image/jpeg",
      "image/png",
      "image/webp",
      "application/pdf",
    ];
    if (!allowed.includes(file.type)) {
      setFormError(
        `${label} must be a JPG, PNG, WebP image or PDF document.`
      );
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        setFormError(
          `Could not read "${file.name}" for ${label}. Please try selecting the file again.`
        );
        return;
      }
      setFilesByKey((prev) => ({
        ...prev,
        [docKey]: {
          doc_type: docKey,
          label,
          file_name: file.name,
          content_type: file.type,
          data_url: reader.result as string,
        },
      }));
      setRemovedExistingTypes((prev) => {
        if (!prev.has(docKey)) return prev;
        const next = new Set(prev);
        next.delete(docKey);
        return next;
      });
    };
    reader.onerror = () => {
      setFormError(
        `Could not read "${file.name}" for ${label}. Please try selecting the file again.`
      );
    };
    reader.onabort = () => {
      setFormError(
        `Reading "${file.name}" for ${label} was cancelled. Please try again.`
      );
    };
    reader.readAsDataURL(file);
  }

  function handleRemoveFile(docKey: string) {
    setFilesByKey((prev) => {
      if (!(docKey in prev)) return prev;
      const next = { ...prev };
      delete next[docKey];
      return next;
    });
    const input = fileInputRefs.current[docKey];
    if (input) {
      input.value = "";
    }
  }

  function handleRemoveExisting(docKey: string) {
    setRemovedExistingTypes((prev) => {
      const next = new Set(prev);
      next.add(docKey);
      return next;
    });
    handleRemoveFile(docKey);
  }

  const existingByKey = new Map<string, SubmittedDoc>();
  for (const doc of application?.documents_json ?? []) {
    existingByKey.set(doc.doc_type.trim().toLowerCase(), doc);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setFormSuccess(null);

    if (isDriver && !vehicleNumber.trim()) {
      setFormError("Please enter your vehicle registration number.");
      return;
    }
    if (!isDriver && !businessName.trim()) {
      setFormError("Please enter your restaurant / kitchen name.");
      return;
    }

    const mergedDocs = mergePartnerDocumentsForSubmit({
      selectedFiles: filesByKey,
      existingDocs: application?.documents_json ?? [],
      removedDocTypes: removedExistingTypes,
    });

    const coveredDocTypes = new Set(
      mergedDocs.map((d) => d.doc_type.trim().toLowerCase())
    );
    const missingRequired = docFields
      .filter((f) => f.required && !coveredDocTypes.has(f.key))
      .map((f) => f.label);

    if (missingRequired.length > 0) {
      setFormError(
        `Please upload the required document${
          missingRequired.length > 1 ? "s" : ""
        }: ${missingRequired.join(", ")}.`
      );
      return;
    }

    if (mergedDocs.length === 0) {
      setFormError("Please upload at least one verification document.");
      return;
    }

    setSubmitting(true);
    try {
      const metadata = isDriver
        ? { vehicle_number: vehicleNumber.trim().toUpperCase() }
        : {
            restaurant_name: businessName.trim(),
            ...(fssaiNumber.trim() ? { fssai_number: fssaiNumber.trim() } : {}),
          };

      const res = await fetch("/api/partner/applications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          partner_type: partnerType,
          metadata,
          documents: mergedDocs,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setFormError(json.error ?? "Could not submit application.");
        return;
      }

      setFormSuccess(
        "Application submitted! Your documents are now under review."
      );
      setShowForm(false);
      setFilesByKey({});
      setRemovedExistingTypes(new Set());
      prefilledAppIdRef.current = null;
      await Promise.all([onRefresh(), loadApplication()]);
    } catch {
      setFormError("Network error while uploading documents.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-dvh bg-[#F4F5F7] text-[#111827]">
      <header className="sticky top-0 z-20 border-b border-[#EAECEF] bg-white">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between gap-3 px-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <BrandLogo size={30} priority />
            <div className="min-w-0">
              <p className="truncate text-[14px] font-extrabold text-[#111827]">
                Food Direct
              </p>
              <p className="truncate text-[11px] font-medium text-[#686B78]">
                {userLabel}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Link
              href="/app"
              className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[#00A859] px-3 text-[12px] font-bold text-white hover:bg-[#008F4C]"
            >
              <ShoppingBag className="size-3.5" />
              <span>Customer</span>
            </Link>
            <button
              type="button"
              onClick={() => void onSignOut()}
              className="inline-flex h-8 items-center gap-1 rounded-full border border-[#EAECEF] bg-white px-2.5 text-[12px] font-semibold text-[#111827] hover:bg-[#F4F5F7]"
            >
              <LogOut className="size-3.5" />
              <span className="hidden sm:inline">Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-4 py-8">
        <div className="space-y-5 rounded-2xl border border-[#EAECEF] bg-white p-6 shadow-sm">
          {/* Status Banner */}
          {status === "PENDING" && (
            <div className="space-y-3 text-center">
              <div className="mx-auto flex size-14 items-center justify-center rounded-full bg-amber-100 text-amber-700">
                <Clock className="size-7" />
              </div>
              <h1 className="text-xl font-extrabold text-[#111827]">
                {partnerTitle} — Under Review
              </h1>
              <p className="text-[14px] leading-relaxed text-[#686B78]">
                Your documents are under review. Please wait until a Food Direct
                admin approves your account.
              </p>
              {application && (
                <p className="text-[12px] font-semibold text-[#111827]">
                  Submitted on{" "}
                  {new Date(application.submitted_at).toLocaleString("en-IN")}
                </p>
              )}
            </div>
          )}

          {/* REJECTED Banner — stays visible even while re-uploading */}
          {status === "REJECTED" && (
            <div className="space-y-3 text-center">
              <div className="mx-auto flex size-14 items-center justify-center rounded-full bg-red-100 text-[#D32F2F]">
                <AlertTriangle className="size-7" />
              </div>
              <h1 className="text-xl font-extrabold text-[#111827]">
                Application Needs Updates
              </h1>
              <div className="rounded-xl border border-[#D32F2F]/25 bg-red-50 p-3.5 text-left text-[13px] text-[#111827]">
                <p className="font-bold text-[#D32F2F]">Rejection Reason:</p>
                <p className="mt-1">
                  {rejectionReason ||
                    application?.rejection_reason ||
                    "Please review and re-upload clear verification documents."}
                </p>
              </div>
              {!showForm && (
                <button
                  type="button"
                  onClick={() => setShowForm(true)}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#111827] px-4 text-sm font-bold text-white hover:bg-[#111827]/90"
                >
                  <Upload className="size-4" />
                  <span>Re-upload Documents</span>
                </button>
              )}
            </div>
          )}

          {status === "SUSPENDED" && (
            <div className="space-y-3 text-center">
              <div className="mx-auto flex size-14 items-center justify-center rounded-full bg-red-100 text-[#D32F2F]">
                <ShieldAlert className="size-7" />
              </div>
              <h1 className="text-xl font-extrabold text-[#111827]">
                {partnerTitle} — Suspended
              </h1>
              <p className="text-[14px] leading-relaxed text-[#686B78]">
                Your {isDriver ? "driver" : "restaurant partner"} workspace is
                currently suspended. You can still order food in Customer mode
                anytime.
              </p>
              {(rejectionReason || application?.rejection_reason) && (
                <div className="rounded-xl border border-[#D32F2F]/25 bg-red-50 p-3.5 text-left text-[13px]">
                  <p className="font-bold text-[#D32F2F]">Note:</p>
                  <p className="mt-1 text-[#111827]">
                    {rejectionReason || application?.rejection_reason}
                  </p>
                </div>
              )}
              <div className="rounded-xl border border-[#EAECEF] bg-[#F4F5F7] p-3.5 text-[13px]">
                <p className="font-bold text-[#111827]">
                  Need help or want to appeal?
                </p>
                {isConfiguredEmail(GRIEVANCE_OFFICER_EMAIL) ? (
                  <a
                    href={`mailto:${GRIEVANCE_OFFICER_EMAIL}`}
                    className="mt-1 inline-block font-bold text-[#00A859] underline"
                  >
                    {GRIEVANCE_OFFICER_EMAIL}
                  </a>
                ) : (
                  <a
                    href={PRIMARY_SUPPORT_TEL}
                    className="mt-1 inline-block font-bold text-[#00A859] underline"
                  >
                    {PRIMARY_SUPPORT_PHONE}
                  </a>
                )}
              </div>
            </div>
          )}

          {status === "NOT_APPLIED" && (
            <div className="space-y-1 text-center">
              <h1 className="text-xl font-extrabold text-[#111827]">
                Apply as a Food Direct {isDriver ? "Driver" : "Restaurant"}
              </h1>
              <p className="text-[13px] text-[#686B78]">
                Upload your verification documents below. Partner operational
                screens unlock only after an admin approves your account.
              </p>
            </div>
          )}

          {formSuccess && (
            <div className="rounded-xl border border-[#00A859]/30 bg-[#00A859]/10 px-3.5 py-2.5 text-[13px] font-semibold text-[#008F4C]">
              {formSuccess}
            </div>
          )}

          {/* Previously submitted documents — stays visible on re-upload */}
          {!loadingApp &&
            application &&
            application.documents_json.length > 0 && (
              <div className="space-y-2 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] p-4">
                <p className="text-[12px] font-extrabold tracking-wide text-[#686B78] uppercase">
                  {showForm
                    ? `Previously Uploaded Documents (${application.documents_json.length})`
                    : `Submitted Documents (${application.documents_json.length})`}
                </p>
                {showForm && (
                  <p className="text-[11px] text-[#686B78]">
                    Previously uploaded documents are kept automatically unless
                    you replace or remove them below.
                  </p>
                )}
                <div className="space-y-2">
                  {application.documents_json.map((doc) => {
                    const isImage = doc.content_type.startsWith("image/");
                    const removed =
                      removedExistingTypes.has(doc.doc_type) ||
                      removedExistingTypes.has(doc.doc_type.trim().toLowerCase());
                    return (
                      <div
                        key={`${doc.doc_type}-${doc.uploaded_at}`}
                        className={`flex items-center justify-between gap-2 rounded-lg bg-white px-3 py-2 text-[12px] ${
                          removed ? "opacity-55" : ""
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          {isImage && doc.signed_url ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={doc.signed_url}
                              alt={doc.doc_type}
                              className="size-10 shrink-0 rounded-md border border-[#EAECEF] object-cover"
                            />
                          ) : (
                            <div className="flex size-10 shrink-0 items-center justify-center rounded-md bg-[#F4F5F7] text-[#00A859]">
                              <FileText className="size-4" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="truncate font-bold text-[#111827]">
                              {doc.doc_type.replace(/_/g, " ").toUpperCase()}
                              {removed && (
                                <span className="ml-1.5 text-[10px] font-bold text-[#D32F2F]">
                                  (Removed)
                                </span>
                              )}
                            </p>
                            <p className="truncate text-[#686B78]">
                              {doc.file_name}
                            </p>
                          </div>
                        </div>
                        {doc.signed_url && (
                          <a
                            href={doc.signed_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex shrink-0 items-center gap-1 font-bold text-[#00A859] hover:underline"
                          >
                            <span>View</span>
                            <ExternalLink className="size-3" />
                          </a>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

          {/* Upload Form (NOT_APPLIED or REJECTED re-upload) */}
          {showForm && status !== "PENDING" && status !== "SUSPENDED" && (
            <form className="space-y-4" onSubmit={(e) => void handleSubmit(e)}>
              {formError && (
                <div
                  role="alert"
                  className="rounded-xl border border-[#D32F2F]/25 bg-red-50 px-3.5 py-2.5 text-[13px] font-semibold text-[#D32F2F]"
                >
                  {formError}
                </div>
              )}

              {isDriver ? (
                <div className="space-y-1.5">
                  <label
                    htmlFor="partner-vehicle-number"
                    className="text-[12px] font-bold text-[#111827]"
                  >
                    Vehicle Registration Number *
                  </label>
                  <input
                    id="partner-vehicle-number"
                    type="text"
                    value={vehicleNumber}
                    onChange={(e) => setVehicleNumber(e.target.value)}
                    placeholder="e.g. AP16AB1234"
                    className="h-11 w-full rounded-xl border border-[#EAECEF] bg-[#F4F5F7] px-3.5 text-[14px] font-semibold text-[#111827] uppercase focus:border-[#00A859] focus:bg-white focus:outline-none"
                  />
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="partner-business-name"
                      className="text-[12px] font-bold text-[#111827]"
                    >
                      Restaurant / Kitchen Name *
                    </label>
                    <input
                      id="partner-business-name"
                      type="text"
                      value={businessName}
                      onChange={(e) => setBusinessName(e.target.value)}
                      placeholder="e.g. Sri Lakshmi Tiffin Center"
                      className="h-11 w-full rounded-xl border border-[#EAECEF] bg-[#F4F5F7] px-3.5 text-[14px] font-semibold text-[#111827] focus:border-[#00A859] focus:bg-white focus:outline-none"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="partner-fssai-number"
                      className="text-[12px] font-bold text-[#111827]"
                    >
                      FSSAI License Number (Optional)
                    </label>
                    <input
                      id="partner-fssai-number"
                      type="text"
                      value={fssaiNumber}
                      onChange={(e) => setFssaiNumber(e.target.value)}
                      placeholder="14-digit FSSAI number"
                      className="h-11 w-full rounded-xl border border-[#EAECEF] bg-[#F4F5F7] px-3.5 text-[14px] font-semibold text-[#111827] focus:border-[#00A859] focus:bg-white focus:outline-none"
                    />
                  </div>
                </div>
              )}

              <div className="space-y-2.5">
                {docFields.map((field) => {
                  const chosen = filesByKey[field.key];
                  const existing = existingByKey.get(field.key);
                  const existingRetained =
                    !chosen &&
                    existing &&
                    !removedExistingTypes.has(existing.doc_type) &&
                    !removedExistingTypes.has(field.key);

                  const isNewImage = chosen?.content_type.startsWith("image/");
                  const isExistingImage =
                    existingRetained &&
                    existing.content_type.startsWith("image/") &&
                    Boolean(existing.signed_url);

                  return (
                    <div
                      key={field.key}
                      className="rounded-xl border border-dashed border-[#CBD5E1] bg-[#F8FAFC] p-3.5 transition-colors hover:border-[#00A859]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex min-w-0 flex-1 items-center gap-3">
                          {isNewImage && chosen ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={chosen.data_url}
                              alt={`Preview of ${field.label}`}
                              className="size-12 shrink-0 rounded-lg border border-[#EAECEF] bg-white object-cover"
                            />
                          ) : isExistingImage && existing?.signed_url ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={existing.signed_url}
                              alt={`Previous ${field.label}`}
                              className="size-12 shrink-0 rounded-lg border border-[#EAECEF] bg-white object-cover"
                            />
                          ) : (chosen || existingRetained) ? (
                            <div className="flex size-12 shrink-0 items-center justify-center rounded-lg border border-[#EAECEF] bg-white text-[#00A859]">
                              <FileText className="size-5" />
                            </div>
                          ) : null}

                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <p className="text-[13px] font-bold text-[#111827]">
                                {field.label}
                              </p>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                                  field.required
                                    ? "bg-amber-100 text-amber-800"
                                    : "bg-[#EAECEF] text-[#686B78]"
                                }`}
                              >
                                {field.required ? "Required" : "Optional"}
                              </span>
                            </div>
                            <p className="truncate text-[11px] text-[#686B78]">
                              {chosen
                                ? `Selected: ${chosen.file_name}`
                                : existingRetained && existing
                                  ? `Keeping previous: ${existing.file_name}`
                                  : "JPG, PNG, WebP, or PDF (max 5 MB)"}
                            </p>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {(chosen || existingRetained) && (
                            <button
                              type="button"
                              aria-label={`Remove ${field.label}`}
                              onClick={() =>
                                chosen
                                  ? handleRemoveFile(field.key)
                                  : handleRemoveExisting(field.key)
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-[#D32F2F]/30 bg-white px-2.5 py-1.5 text-[11px] font-bold text-[#D32F2F] hover:bg-red-50"
                            >
                              <Trash2 className="size-3.5" />
                              <span>Remove</span>
                            </button>
                          )}
                          <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-[11px] font-bold text-[#111827] shadow-sm ring-1 ring-[#EAECEF] hover:bg-[#F4F5F7]">
                            <Upload className="size-3.5 text-[#00A859]" />
                            <span>
                              {chosen || existingRetained ? "Replace" : "Choose"}
                            </span>
                            <input
                              ref={(el) => {
                                fileInputRefs.current[field.key] = el;
                              }}
                              type="file"
                              accept="image/jpeg,image/png,image/webp,application/pdf"
                              className="sr-only"
                              onChange={(e) =>
                                handleFileChange(
                                  field.key,
                                  field.label,
                                  e.target.files?.[0]
                                )
                              }
                            />
                          </label>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#00A859] px-4 text-sm font-extrabold text-white hover:bg-[#008F4C] disabled:opacity-60"
              >
                {submitting ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    <span>Submitting Documents...</span>
                  </>
                ) : (
                  <>
                    <Upload className="size-4" />
                    <span>Submit for Admin Approval</span>
                  </>
                )}
              </button>
            </form>
          )}

          {/* Primary Actions always visible */}
          <div className="flex flex-col gap-2 border-t border-[#EAECEF] pt-4 sm:flex-row">
            <Link
              href="/app"
              className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-[#00A859] px-4 text-sm font-bold text-white hover:bg-[#008F4C]"
            >
              <ShoppingBag className="size-4" />
              <span>Continue as Customer</span>
              <ArrowRight className="size-4" />
            </Link>
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void handleRefreshStatus()}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-[#EAECEF] bg-white px-4 text-sm font-semibold text-[#111827] hover:bg-[#F4F5F7] disabled:opacity-60"
            >
              <RefreshCw
                className={`size-4 ${refreshing ? "animate-spin" : ""}`}
              />
              <span>Refresh Status</span>
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
