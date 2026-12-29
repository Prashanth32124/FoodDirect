"use client";

import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Loader2,
  MapPin,
  Navigation,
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
    | "FREE_ENTRY"
    | "INVALID_LOCAL";
  message: string | null;
  distanceMeters: number | null;
  fieldErrors: Record<string, string>;
}

interface AddressSuggestionItem {
  label: string;
  building_street: string;
  landmark: string;
  area_locality: string;
  city: string;
  pincode: string;
  lat: number;
  lng: number;
  distance_m: number | null;
}

type SuggestField = "building_street" | "landmark" | "area_locality";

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

function formatDistanceBadge(distanceM: number | null): string | null {
  if (typeof distanceM !== "number" || !Number.isFinite(distanceM) || distanceM <= 0) {
    return null;
  }
  if (distanceM < 1000) return `${distanceM}m`;
  return `${(distanceM / 1000).toFixed(1)}km`;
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
  const [quickChips, setQuickChips] = useState<AddressSuggestionItem[]>([]);
  const [loadingChips, setLoadingChips] = useState(false);

  const [activeSuggestField, setActiveSuggestField] =
    useState<SuggestField | null>(null);
  const [dropdownItems, setDropdownItems] = useState<AddressSuggestionItem[]>([]);
  const [loadingDropdown, setLoadingDropdown] = useState(false);
  const lastChipCoordsRef = useRef<string>("");

  const hasValidPin =
    typeof value.lat === "number" &&
    typeof value.lng === "number" &&
    Number.isFinite(value.lat) &&
    Number.isFinite(value.lng) &&
    !isNullIsland(value.lat, value.lng);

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
    pin_mismatch_confirmed: false,
  });

  const validationErrorMsg = localValidation.valid ? "" : localValidation.message;

  // Notify parent of free-entry validation status (never blocks on mismatch)
  useEffect(() => {
    if (!onVerificationChange) return;
    if (!hasValidPin) {
      onVerificationChange({
        status: "IDLE",
        message: null,
        distanceMeters: null,
        fieldErrors: {},
      });
      return;
    }
    if (!localValidation.valid) {
      onVerificationChange({
        status: "INVALID_LOCAL",
        message: localValidation.message,
        distanceMeters: null,
        fieldErrors: localValidation.fieldErrors,
      });
      return;
    }
    onVerificationChange({
      status: "FREE_ENTRY",
      message:
        "Your rider will navigate to the exact map pin and follow your doorstep notes.",
      distanceMeters: null,
      fieldErrors: {},
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasValidPin, localValidation.valid, validationErrorMsg]);

  // Fetch nearby quick chips whenever pin coordinates change significantly (~11m)
  useEffect(() => {
    if (!hasValidPin || value.lat === null || value.lng === null) {
      setQuickChips([]);
      return;
    }
    const coordKey = `${value.lat.toFixed(4)},${value.lng.toFixed(4)}`;
    if (lastChipCoordsRef.current === coordKey) return;
    lastChipCoordsRef.current = coordKey;

    let cancelled = false;
    setLoadingChips(true);
    void (async () => {
      try {
        const res = await fetch(
          `/api/geocode/suggest?lat=${encodeURIComponent(String(value.lat))}&lng=${encodeURIComponent(String(value.lng))}`
        );
        if (!res.ok || cancelled) return;
        const json = (await res.json()) as {
          suggestions?: AddressSuggestionItem[];
        };
        if (!cancelled) {
          setQuickChips(Array.isArray(json.suggestions) ? json.suggestions : []);
        }
      } catch {
        if (!cancelled) setQuickChips([]);
      } finally {
        if (!cancelled) setLoadingChips(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [hasValidPin, value.lat, value.lng]);

  // Debounced autocomplete suggestions for active typed field (min 3 chars)
  useEffect(() => {
    if (!activeSuggestField || !hasValidPin || value.lat === null || value.lng === null) {
      setDropdownItems([]);
      return;
    }
    const query = value[activeSuggestField].trim();
    if (query.length < 3) {
      setDropdownItems([]);
      setLoadingDropdown(false);
      return;
    }

    let cancelled = false;
    setLoadingDropdown(true);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const url =
            `/api/geocode/suggest?lat=${encodeURIComponent(String(value.lat))}` +
            `&lng=${encodeURIComponent(String(value.lng))}` +
            `&field=${encodeURIComponent(activeSuggestField)}` +
            `&q=${encodeURIComponent(query)}`;
          const res = await fetch(url);
          if (!res.ok || cancelled) {
            if (!cancelled) setDropdownItems([]);
            return;
          }
          const json = (await res.json()) as {
            suggestions?: AddressSuggestionItem[];
          };
          if (!cancelled) {
            setDropdownItems(Array.isArray(json.suggestions) ? json.suggestions : []);
          }
        } catch {
          if (!cancelled) setDropdownItems([]);
        } finally {
          if (!cancelled) setLoadingDropdown(false);
        }
      })();
    }, 420);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeSuggestField,
    hasValidPin,
    value.lat,
    value.lng,
    value.building_street,
    value.landmark,
    value.area_locality,
  ]);

  const applySuggestion = (
    item: AddressSuggestionItem,
    targetField: SuggestField | "chip"
  ) => {
    const isBareCity = (v: string | undefined) => {
      const c = (v ?? "").trim().toLowerCase();
      return !c || c === "vijayawada" || c === (item.city ?? "").trim().toLowerCase();
    };
    const safeStreet = isBareCity(item.building_street) ? "" : item.building_street;
    const safeLandmark = isBareCity(item.landmark) ? "" : item.landmark;
    const next: StructuredAddressDraft = { ...value };

    if (targetField === "building_street") {
      if (safeStreet) next.building_street = safeStreet;
    } else if (targetField === "landmark") {
      next.landmark = safeLandmark || safeStreet || item.label;
    } else if (targetField === "area_locality") {
      next.area_locality = item.area_locality || item.label;
    } else {
      // Quick chip: fill building_street if empty and distinct from city, otherwise landmark
      if (!next.building_street.trim() && safeStreet) {
        next.building_street = safeStreet;
      } else if (!next.landmark.trim() && safeLandmark) {
        next.landmark = safeLandmark;
      }
    }

    // Only fill OTHER fields when currently empty — never overwrite user input
    if (!next.area_locality.trim() && item.area_locality) {
      next.area_locality = item.area_locality;
    }
    if (!next.city.trim() && item.city) {
      next.city = item.city;
    }
    if (!next.pincode.trim() && item.pincode) {
      next.pincode = item.pincode;
    }

    onChange(next);
    setActiveSuggestField(null);
    setDropdownItems([]);
  };

  const setField = (key: keyof StructuredAddressDraft, nextVal: string) => {
    setTouched((prev) => ({ ...prev, [key]: true }));
    onChange({
      ...value,
      [key]: nextVal,
    });
  };

  const basicTextMissing =
    (touched.house_flat_no || touched.building_street) &&
    !value.house_flat_no.trim() &&
    !value.building_street.trim();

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

      {/* Nearby Quick Chips after GPS / Pin Capture */}
      {hasValidPin && (loadingChips || quickChips.length > 0) && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#686B78]">
            <MapPin className="size-3.5 text-[#00A859]" />
            <span>Nearby suggestions (tap to fill)</span>
            {loadingChips && <Loader2 className="size-3 animate-spin text-[#00A859]" />}
          </div>
          {quickChips.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {quickChips.map((chip, idx) => {
                const dist = formatDistanceBadge(chip.distance_m);
                return (
                  <button
                    key={`${chip.label}-${idx}`}
                    type="button"
                    onClick={() => applySuggestion(chip, "chip")}
                    className="inline-flex max-w-full items-center gap-1 rounded-full border border-[#EAECEF] bg-[#F4F5F7] px-2.5 py-1 text-[11px] font-semibold text-[#111827] transition-colors hover:border-[#00A859] hover:bg-[#00A859]/10 hover:text-[#008F4C]"
                  >
                    <span className="truncate max-w-[200px]">
                      {chip.building_street || chip.landmark || chip.label}
                    </span>
                    {dist && (
                      <span className="shrink-0 text-[10px] text-[#686B78]">
                        {dist}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="space-y-1">
          <label className="block text-[11px] font-bold text-[#111827]">
            House / Flat / Door No.
          </label>
          <input
            value={value.house_flat_no}
            onChange={(e) => setField("house_flat_no", e.target.value)}
            onBlur={() => setTouched((p) => ({ ...p, house_flat_no: true }))}
            placeholder="Flat 302 / H.No 12-4"
            className="h-10 w-full rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-medium text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#00A859] focus:outline-none"
          />
        </div>

        <div className="space-y-1">
          <label className="block text-[11px] font-bold text-[#111827]">
            PIN Code (Optional)
          </label>
          <input
            value={value.pincode}
            onChange={(e) =>
              setField("pincode", e.target.value.slice(0, 12))
            }
            onBlur={() => setTouched((p) => ({ ...p, pincode: true }))}
            inputMode="numeric"
            maxLength={12}
            placeholder="e.g. 520010"
            className="h-10 w-full rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-medium text-[#111827] tabular-nums placeholder:text-[#9CA3AF] focus:border-[#00A859] focus:outline-none"
          />
        </div>
      </div>

      {/* Building / Apartment / Street with Debounced Autocomplete */}
      <div className="relative space-y-1">
        <label className="block text-[11px] font-bold text-[#111827]">
          Building / Apartment / Street *
        </label>
        <input
          value={value.building_street}
          onFocus={() => setActiveSuggestField("building_street")}
          onChange={(e) => {
            setField("building_street", e.target.value);
            setActiveSuggestField("building_street");
          }}
          onBlur={() => {
            setTouched((p) => ({ ...p, building_street: true }));
            window.setTimeout(() => {
              setActiveSuggestField((curr) =>
                curr === "building_street" ? null : curr
              );
            }, 180);
          }}
          placeholder="Apartment name, street or lane"
          className="h-10 w-full rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-medium text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#00A859] focus:outline-none"
        />
        {activeSuggestField === "building_street" &&
          (loadingDropdown || dropdownItems.length > 0) && (
            <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-52 overflow-y-auto rounded-xl border border-[#EAECEF] bg-white p-1 shadow-[0_8px_24px_rgba(17,24,39,0.12)]">
              {loadingDropdown && dropdownItems.length === 0 ? (
                <div className="flex items-center gap-2 px-3 py-2 text-[11px] text-[#686B78]">
                  <Loader2 className="size-3.5 animate-spin text-[#00A859]" />
                  <span>Finding nearby places...</span>
                </div>
              ) : (
                dropdownItems.map((item, idx) => {
                  const dist = formatDistanceBadge(item.distance_m);
                  return (
                    <button
                      key={`${item.label}-${idx}`}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => applySuggestion(item, "building_street")}
                      className="flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[11px] hover:bg-[#F4F5F7]"
                    >
                      <span className="font-semibold text-[#111827]">
                        {item.label}
                      </span>
                      {dist && (
                        <span className="shrink-0 text-[10px] font-bold text-[#00A859]">
                          {dist}
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          )}
      </div>

      {/* Nearby Landmark with Debounced Autocomplete */}
      <div className="relative space-y-1">
        <label className="block text-[11px] font-bold text-[#111827]">
          Nearby Landmark (Optional)
        </label>
        <input
          value={value.landmark}
          onFocus={() => setActiveSuggestField("landmark")}
          onChange={(e) => {
            setField("landmark", e.target.value);
            setActiveSuggestField("landmark");
          }}
          onBlur={() => {
            window.setTimeout(() => {
              setActiveSuggestField((curr) =>
                curr === "landmark" ? null : curr
              );
            }, 180);
          }}
          placeholder="Opposite / near shop, temple, or junction"
          className="h-10 w-full rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-medium text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#00A859] focus:outline-none"
        />
        {activeSuggestField === "landmark" &&
          (loadingDropdown || dropdownItems.length > 0) && (
            <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-52 overflow-y-auto rounded-xl border border-[#EAECEF] bg-white p-1 shadow-[0_8px_24px_rgba(17,24,39,0.12)]">
              {loadingDropdown && dropdownItems.length === 0 ? (
                <div className="flex items-center gap-2 px-3 py-2 text-[11px] text-[#686B78]">
                  <Loader2 className="size-3.5 animate-spin text-[#00A859]" />
                  <span>Finding nearby landmarks...</span>
                </div>
              ) : (
                dropdownItems.map((item, idx) => {
                  const dist = formatDistanceBadge(item.distance_m);
                  return (
                    <button
                      key={`${item.label}-${idx}`}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => applySuggestion(item, "landmark")}
                      className="flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[11px] hover:bg-[#F4F5F7]"
                    >
                      <span className="font-semibold text-[#111827]">
                        {item.label}
                      </span>
                      {dist && (
                        <span className="shrink-0 text-[10px] font-bold text-[#00A859]">
                          {dist}
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          )}
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="relative space-y-1">
          <label className="block text-[11px] font-bold text-[#111827]">
            Area / Locality (Optional)
          </label>
          <input
            value={value.area_locality}
            onFocus={() => setActiveSuggestField("area_locality")}
            onChange={(e) => {
              setField("area_locality", e.target.value);
              setActiveSuggestField("area_locality");
            }}
            onBlur={() => {
              window.setTimeout(() => {
                setActiveSuggestField((curr) =>
                  curr === "area_locality" ? null : curr
                );
              }, 180);
            }}
            placeholder="Colony or neighbourhood"
            className="h-10 w-full rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-medium text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#00A859] focus:outline-none"
          />
          {activeSuggestField === "area_locality" &&
            (loadingDropdown || dropdownItems.length > 0) && (
              <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-52 overflow-y-auto rounded-xl border border-[#EAECEF] bg-white p-1 shadow-[0_8px_24px_rgba(17,24,39,0.12)]">
                {dropdownItems.map((item, idx) => (
                  <button
                    key={`${item.label}-${idx}`}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => applySuggestion(item, "area_locality")}
                    className="flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[11px] hover:bg-[#F4F5F7]"
                  >
                    <span className="font-semibold text-[#111827]">
                      {item.area_locality || item.label}
                    </span>
                  </button>
                ))}
              </div>
            )}
        </div>

        <div className="space-y-1">
          <label className="block text-[11px] font-bold text-[#111827]">
            City (Optional)
          </label>
          <input
            value={value.city}
            onChange={(e) => setField("city", e.target.value)}
            placeholder="Vijayawada"
            className="h-10 w-full rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-medium text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#00A859] focus:outline-none"
          />
        </div>
      </div>

      {basicTextMissing && (
        <p className="text-[11px] font-medium text-[#D32F2F]">
          Enter your flat/house number or building/street name so your rider can find you.
        </p>
      )}

      <div className="flex items-start gap-2 rounded-xl border border-[#1BA672]/25 bg-[#1BA672]/8 px-3 py-2 text-[11px] font-medium text-[#0F8A65]">
        <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" />
        <span>
          Suggestions are optional — you can type your exact building/flat details manually.
        </span>
      </div>
    </div>
  );
}
