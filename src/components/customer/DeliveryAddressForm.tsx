"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Navigation,
  XCircle,
} from "lucide-react";
import { AddressPinMap } from "@/components/customer/AddressPinMap";
import {
  isNullIsland,
  validateStructuredDeliveryAddress,
  type LocationSource,
} from "@/lib/delivery-address";

export interface StructuredAddressDraft {
  house_flat_no: string;
  building_street: string;
  landmark: string;
  area_locality: string;
  city: string;
  pincode: string;
  lat: number | null;
  lng: number | null;
  accuracy_m: number | null;
  location_source: LocationSource;
  pin_mismatch_confirmed: boolean;
}

export interface AddressVerificationState {
  status:
    | "IDLE"
    | "CHECKING"
    | "VERIFIED"
    | "CONFIRM_REQUIRED"
    | "MISMATCH_BLOCKED"
    | "PARTIAL_VERIFIED"
    | "GEOCODER_UNAVAILABLE"
    | "INVALID_LOCAL";
  message: string | null;
  distanceMeters: number | null;
  fieldErrors: Record<string, string>;
}

interface DeliveryAddressFormProps {
  value: StructuredAddressDraft;
  onChange: (next: StructuredAddressDraft) => void;
  onUseGps: () => void;
  detectingGps: boolean;
  gpsError: string | null;
  onPinDragEnd: (lat: number, lng: number) => void;
  onVerificationChange?: (state: AddressVerificationState) => void;
  compactMap?: boolean;
}

export function DeliveryAddressForm({
  value,
  onChange,
  onUseGps,
  detectingGps,
  gpsError,
  onPinDragEnd,
  onVerificationChange,
  compactMap = false,
}: DeliveryAddressFormProps) {
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [verification, setVerification] = useState<AddressVerificationState>({
    status: "IDLE",
    message: null,
    distanceMeters: null,
    fieldErrors: {},
  });

  const localValidation = validateStructuredDeliveryAddress({
    house_flat_no: value.house_flat_no,
    building_street: value.building_street,
    landmark: value.landmark,
    area_locality: value.area_locality,
    city: value.city,
    pincode: value.pincode,
    delivery_lat: value.lat ?? 0,
    delivery_lng: value.lng ?? 0,
    delivery_accuracy_m: value.accuracy_m,
    location_source: value.location_source,
    pin_mismatch_confirmed: value.pin_mismatch_confirmed,
  });

  const hasValidPin =
    typeof value.lat === "number" &&
    typeof value.lng === "number" &&
    Number.isFinite(value.lat) &&
    Number.isFinite(value.lng) &&
    !isNullIsland(value.lat, value.lng);

  // Debounced server-side pin-to-address verification
  useEffect(() => {
    if (!hasValidPin || !localValidation.valid) {
      const nextState: AddressVerificationState = {
        status: !hasValidPin ? "IDLE" : "INVALID_LOCAL",
        message: null,
        distanceMeters: null,
        fieldErrors: !localValidation.valid ? localValidation.fieldErrors : {},
      };
      setVerification(nextState);
      onVerificationChange?.(nextState);
      return;
    }

    let cancelled = false;
    const checking: AddressVerificationState = {
      status: "CHECKING",
      message: "Checking that your map pin matches this address...",
      distanceMeters: null,
      fieldErrors: {},
    };
    setVerification(checking);
    onVerificationChange?.(checking);

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const res = await fetch("/api/addresses/validate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              house_flat_no: value.house_flat_no,
              building_street: value.building_street,
              landmark: value.landmark,
              area_locality: value.area_locality,
              city: value.city,
              pincode: value.pincode,
              delivery_lat: value.lat,
              delivery_lng: value.lng,
              delivery_accuracy_m: value.accuracy_m,
              location_source: value.location_source,
              pin_mismatch_confirmed: value.pin_mismatch_confirmed,
            }),
          });
          if (cancelled) return;
          const json = (await res.json()) as {
            error?: string;
            field_errors?: Record<string, string>;
            verification?: {
              match_status: AddressVerificationState["status"];
              message: string;
              distance_meters: number | null;
              field_errors?: Record<string, string>;
            };
          };

          if (!res.ok) {
            const nextState: AddressVerificationState = {
              status: json.verification?.match_status ?? "MISMATCH_BLOCKED",
              message:
                json.verification?.message ??
                json.error ??
                "Selected pin does not match the typed address.",
              distanceMeters: json.verification?.distance_meters ?? null,
              fieldErrors:
                json.verification?.field_errors ?? json.field_errors ?? {},
            };
            setVerification(nextState);
            onVerificationChange?.(nextState);
            return;
          }

          if (json.verification) {
            const nextState: AddressVerificationState = {
              status: json.verification.match_status,
              message: json.verification.message,
              distanceMeters: json.verification.distance_meters,
              fieldErrors: json.verification.field_errors ?? {},
            };
            setVerification(nextState);
            onVerificationChange?.(nextState);
          }
        } catch {
          if (cancelled) return;
          const fallback: AddressVerificationState = {
            status: "GEOCODER_UNAVAILABLE",
            message:
              "Map address cross-check is temporarily unavailable. Double-check your pin placement.",
            distanceMeters: null,
            fieldErrors: {},
          };
          setVerification(fallback);
          onVerificationChange?.(fallback);
        }
      })();
    }, 550);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    hasValidPin,
    localValidation.valid,
    value.house_flat_no,
    value.building_street,
    value.landmark,
    value.area_locality,
    value.city,
    value.pincode,
    value.lat,
    value.lng,
    value.pin_mismatch_confirmed,
  ]);

  const fieldError = (key: keyof StructuredAddressDraft): string | null => {
    const serverErr = verification.fieldErrors[key];
    if (serverErr) return serverErr;
    if (!touched[key] && !value[key]) return null;
    if (!localValidation.valid) {
      return localValidation.fieldErrors[key] ?? null;
    }
    return null;
  };

  const setField = (key: keyof StructuredAddressDraft, nextVal: string) => {
    setTouched((prev) => ({ ...prev, [key]: true }));
    onChange({
      ...value,
      [key]: nextVal,
      pin_mismatch_confirmed:
        key === "building_street" || key === "area_locality" || key === "pincode"
          ? false
          : value.pin_mismatch_confirmed,
    });
  };

  return (
    <div className="space-y-3">
      <button
        type="button"
        disabled={detectingGps}
        onClick={onUseGps}
        className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#00A859] px-4 text-[13px] font-bold text-white transition-colors hover:bg-[#008F4C] disabled:opacity-70"
      >
        {detectingGps ? (
          <>
            <Loader2 className="size-4 animate-spin" />
            <span>Acquiring exact GPS location...</span>
          </>
        ) : (
          <>
            <Navigation className="size-4" />
            <span>Use Current Location (High-Accuracy GPS)</span>
          </>
        )}
      </button>

      {gpsError && (
        <div className="rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-3 py-2 text-[12px] font-medium text-[#D32F2F]">
          {gpsError}
        </div>
      )}

      {hasValidPin && (
        <AddressPinMap
          lat={value.lat!}
          lng={value.lng!}
          accuracyM={value.accuracy_m}
          locationSource={value.location_source}
          onPinChange={onPinDragEnd}
          heightClassName={compactMap ? "h-[170px]" : "h-[210px]"}
        />
      )}

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="space-y-1">
          <label className="block text-[11px] font-bold text-[#111827]">
            House / Flat / Door No. *
          </label>
          <input
            value={value.house_flat_no}
            onChange={(e) => setField("house_flat_no", e.target.value)}
            onBlur={() => setTouched((p) => ({ ...p, house_flat_no: true }))}
            placeholder="Flat 302 / H.No 12-4"
            className="h-10 w-full rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-medium text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#00A859] focus:outline-none"
          />
          {fieldError("house_flat_no") && (
            <p className="text-[11px] font-medium text-[#D32F2F]">
              {fieldError("house_flat_no")}
            </p>
          )}
        </div>

        <div className="space-y-1">
          <label className="block text-[11px] font-bold text-[#111827]">
            PIN Code *
          </label>
          <input
            value={value.pincode}
            onChange={(e) =>
              setField("pincode", e.target.value.replace(/\D/g, "").slice(0, 6))
            }
            onBlur={() => setTouched((p) => ({ ...p, pincode: true }))}
            inputMode="numeric"
            maxLength={6}
            placeholder="6-digit PIN code"
            className="h-10 w-full rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-medium text-[#111827] tabular-nums placeholder:text-[#9CA3AF] focus:border-[#00A859] focus:outline-none"
          />
          {fieldError("pincode") && (
            <p className="text-[11px] font-medium text-[#D32F2F]">
              {fieldError("pincode")}
            </p>
          )}
        </div>
      </div>

      <div className="space-y-1">
        <label className="block text-[11px] font-bold text-[#111827]">
          Building / Apartment / Street *
        </label>
        <input
          value={value.building_street}
          onChange={(e) => setField("building_street", e.target.value)}
          onBlur={() => setTouched((p) => ({ ...p, building_street: true }))}
          placeholder="Apartment name, street or lane"
          className="h-10 w-full rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-medium text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#00A859] focus:outline-none"
        />
        {fieldError("building_street") && (
          <p className="text-[11px] font-medium text-[#D32F2F]">
            {fieldError("building_street")}
          </p>
        )}
      </div>

      <div className="space-y-1">
        <label className="block text-[11px] font-bold text-[#111827]">
          Nearby Landmark *
        </label>
        <input
          value={value.landmark}
          onChange={(e) => setField("landmark", e.target.value)}
          onBlur={() => setTouched((p) => ({ ...p, landmark: true }))}
          placeholder="Opposite / near shop, temple, or junction"
          className="h-10 w-full rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-medium text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#00A859] focus:outline-none"
        />
        {fieldError("landmark") && (
          <p className="text-[11px] font-medium text-[#D32F2F]">
            {fieldError("landmark")}
          </p>
        )}
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="space-y-1">
          <label className="block text-[11px] font-bold text-[#111827]">
            Area / Locality *
          </label>
          <input
            value={value.area_locality}
            onChange={(e) => setField("area_locality", e.target.value)}
            onBlur={() => setTouched((p) => ({ ...p, area_locality: true }))}
            placeholder="Colony or neighbourhood"
            className="h-10 w-full rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-medium text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#00A859] focus:outline-none"
          />
          {fieldError("area_locality") && (
            <p className="text-[11px] font-medium text-[#D32F2F]">
              {fieldError("area_locality")}
            </p>
          )}
        </div>

        <div className="space-y-1">
          <label className="block text-[11px] font-bold text-[#111827]">
            City *
          </label>
          <input
            value={value.city}
            onChange={(e) => setField("city", e.target.value)}
            onBlur={() => setTouched((p) => ({ ...p, city: true }))}
            placeholder="Vijayawada"
            className="h-10 w-full rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-medium text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#00A859] focus:outline-none"
          />
          {fieldError("city") && (
            <p className="text-[11px] font-medium text-[#D32F2F]">
              {fieldError("city")}
            </p>
          )}
        </div>
      </div>

      {/* Pin-to-address verification badge */}
      {verification.status === "CHECKING" && (
        <div className="flex items-center gap-2 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] px-3 py-2 text-[11px] font-medium text-[#686B78]">
          <Loader2 className="size-3.5 animate-spin text-[#00A859]" />
          <span>{verification.message}</span>
        </div>
      )}

      {verification.status === "VERIFIED" && (
        <div className="flex items-center gap-2 rounded-xl border border-[#1BA672]/30 bg-[#1BA672]/10 px-3 py-2 text-[11px] font-bold text-[#0F8A65]">
          <CheckCircle2 className="size-3.5 shrink-0" />
          <span>{verification.message}</span>
        </div>
      )}

      {(verification.status === "PARTIAL_VERIFIED" ||
        verification.status === "GEOCODER_UNAVAILABLE") &&
        verification.message && (
          <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-medium text-amber-900">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-700" />
            <span>{verification.message}</span>
          </div>
        )}

      {verification.status === "CONFIRM_REQUIRED" && (
        <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-[11px] text-amber-950">
          <div className="flex items-start gap-2 font-semibold">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-700" />
            <span>{verification.message}</span>
          </div>
          <label className="flex cursor-pointer items-start gap-2 font-bold">
            <input
              type="checkbox"
              checked={value.pin_mismatch_confirmed}
              onChange={(e) =>
                onChange({
                  ...value,
                  pin_mismatch_confirmed: e.target.checked,
                })
              }
              className="mt-0.5 accent-[#00A859]"
            />
            <span>
              I confirm the map pin is placed at my exact building gate.
            </span>
          </label>
        </div>
      )}

      {verification.status === "MISMATCH_BLOCKED" && (
        <div className="flex items-start gap-2 rounded-xl border border-[#D32F2F]/30 bg-[#D32F2F]/8 px-3 py-2.5 text-[11px] font-semibold text-[#D32F2F]">
          <XCircle className="mt-0.5 size-3.5 shrink-0" />
          <span>{verification.message}</span>
        </div>
      )}
    </div>
  );
}
