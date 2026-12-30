"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  Loader2,
  MapPin,
  Navigation,
  Search,
  X,
} from "lucide-react";
import { AddressPinMap } from "@/components/customer/AddressPinMap";
import {
  applyAddressSuggestionToDraft,
  getSuggestionChipKey,
  stripDistanceSuffix,
  type AddressSuggestionItem,
  type StructuredAddressDraft,
  type SuggestField,
} from "@/lib/address-form-helpers";
import { PILOT_CENTER_LAT, PILOT_CENTER_LNG } from "@/lib/browser-geo";
import {
  isNullIsland,
  PINCODE_REGEX,
  validateStructuredDeliveryAddress,
} from "@/lib/delivery-address";

export type { StructuredAddressDraft, AddressSuggestionItem, SuggestField };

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

interface DeliveryAddressFormProps {
  value: StructuredAddressDraft;
  onChange: (
    next: StructuredAddressDraft,
    meta?: { fromSuggestion?: boolean }
  ) => void;
  onUseGps: () => void;
  detectingGps: boolean;
  gpsError: string | null;
  onPinDragEnd: (lat: number, lng: number) => void;
  onVerificationChange?: (state: AddressVerificationState) => void;
  compactMap?: boolean;
  mode?: "browsing" | "checkout";
  showTopSearch?: boolean;
  autoFocusSearch?: boolean;
  onSuppressNextReverse?: () => void;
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
  mode = "checkout",
  showTopSearch = true,
  autoFocusSearch = false,
  onSuppressNextReverse,
}: DeliveryAddressFormProps) {
  const uid = useId();
  const topSearchId = `${uid}-top-search`;
  const houseId = `${uid}-house`;
  const pincodeId = `${uid}-pincode`;
  const streetId = `${uid}-street`;
  const landmarkId = `${uid}-landmark`;
  const areaId = `${uid}-area`;
  const cityId = `${uid}-city`;

  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [quickChips, setQuickChips] = useState<AddressSuggestionItem[]>([]);
  const [loadingChips, setLoadingChips] = useState(false);
  const [selectedChipKey, setSelectedChipKey] = useState<string | null>(null);

  const [topSearchQuery, setTopSearchQuery] = useState("");
  const [topSearchFocused, setTopSearchFocused] = useState(false);
  const [topSearchItems, setTopSearchItems] = useState<AddressSuggestionItem[]>([]);
  const [loadingTopSearch, setLoadingTopSearch] = useState(false);
  const topSearchInputRef = useRef<HTMLInputElement | null>(null);

  const [activeSuggestField, setActiveSuggestField] =
    useState<SuggestField | null>(null);
  const [dropdownItems, setDropdownItems] = useState<AddressSuggestionItem[]>([]);
  const [loadingDropdown, setLoadingDropdown] = useState(false);

  const lastChipCoordsRef = useRef<string>("");
  const suppressNextReverseRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);

  const hasValidPin =
    typeof value.lat === "number" &&
    typeof value.lng === "number" &&
    Number.isFinite(value.lat) &&
    Number.isFinite(value.lng) &&
    !isNullIsland(value.lat, value.lng);

  const searchBiasLat = hasValidPin && value.lat !== null ? value.lat : PILOT_CENTER_LAT;
  const searchBiasLng = hasValidPin && value.lng !== null ? value.lng : PILOT_CENTER_LNG;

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

  useEffect(() => {
    if (autoFocusSearch && showTopSearch) {
      const timer = window.setTimeout(() => {
        topSearchInputRef.current?.focus();
      }, 60);
      return () => window.clearTimeout(timer);
    }
  }, [autoFocusSearch, showTopSearch]);

  useEffect(() => {
    return () => {
      if (suppressTimerRef.current !== null) {
        window.clearTimeout(suppressTimerRef.current);
      }
    };
  }, []);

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

  // Debounced top-level place / area search (works even before GPS)
  useEffect(() => {
    if (!showTopSearch || !topSearchFocused) {
      return;
    }
    const query = topSearchQuery.trim();
    if (query.length < 3) {
      setTopSearchItems([]);
      setLoadingTopSearch(false);
      return;
    }

    let cancelled = false;
    setLoadingTopSearch(true);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const url =
            `/api/geocode/suggest?lat=${encodeURIComponent(String(searchBiasLat))}` +
            `&lng=${encodeURIComponent(String(searchBiasLng))}` +
            `&field=any` +
            `&q=${encodeURIComponent(query)}`;
          const res = await fetch(url);
          if (!res.ok || cancelled) {
            if (!cancelled) setTopSearchItems([]);
            return;
          }
          const json = (await res.json()) as {
            suggestions?: AddressSuggestionItem[];
          };
          if (!cancelled) {
            setTopSearchItems(Array.isArray(json.suggestions) ? json.suggestions : []);
          }
        } catch {
          if (!cancelled) setTopSearchItems([]);
        } finally {
          if (!cancelled) setLoadingTopSearch(false);
        }
      })();
    }, 400);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [showTopSearch, topSearchFocused, topSearchQuery, searchBiasLat, searchBiasLng]);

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

  const armReverseSuppression = () => {
    suppressNextReverseRef.current = true;
    onSuppressNextReverse?.();
    if (suppressTimerRef.current !== null) {
      window.clearTimeout(suppressTimerRef.current);
    }
    suppressTimerRef.current = window.setTimeout(() => {
      suppressNextReverseRef.current = false;
      suppressTimerRef.current = null;
    }, 650);
  };

  const applySuggestion = (
    item: AddressSuggestionItem,
    targetField: SuggestField | "chip" | "search"
  ) => {
    const { next, movedPin, chipKey } = applyAddressSuggestionToDraft(
      value,
      item,
      targetField
    );

    if (movedPin && next.lat !== null && next.lng !== null) {
      armReverseSuppression();
      // Keep current quick chips intact instead of triggering a reverse-geocode overwrite
      lastChipCoordsRef.current = `${next.lat.toFixed(4)},${next.lng.toFixed(4)}`;
    }

    if (targetField === "chip") {
      setSelectedChipKey(chipKey);
    } else if (targetField === "search") {
      setTopSearchQuery(stripDistanceSuffix(item.label));
      setTopSearchFocused(false);
      setTopSearchItems([]);
      setSelectedChipKey(chipKey);
    }

    onChange(next, { fromSuggestion: true });
    setActiveSuggestField(null);
    setDropdownItems([]);
  };

  const setField = (key: keyof StructuredAddressDraft, nextVal: string) => {
    setTouched((prev) => ({ ...prev, [key]: true }));
    if (key === "building_street" || key === "house_flat_no") {
      setSelectedChipKey(null);
    }
    onChange({
      ...value,
      [key]: nextVal,
    });
  };

  const basicTextMissing =
    mode === "checkout" &&
    (touched.house_flat_no || touched.building_street) &&
    !value.house_flat_no.trim() &&
    !value.building_street.trim();

  const pincodeTrimmed = value.pincode.trim();
  const pincodeInvalid =
    pincodeTrimmed.length > 0 && !PINCODE_REGEX.test(pincodeTrimmed);

  return (
    <div className="space-y-3">
      {showTopSearch && (
        <div className="relative space-y-1">
          <label
            htmlFor={topSearchId}
            className="block text-[11px] font-bold text-[#111827]"
          >
            Search Area, Street, or Landmark
          </label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[#686B78]" />
            <input
              ref={topSearchInputRef}
              id={topSearchId}
              type="text"
              value={topSearchQuery}
              onFocus={() => setTopSearchFocused(true)}
              onChange={(e) => {
                setTopSearchQuery(e.target.value);
                setTopSearchFocused(true);
              }}
              onBlur={() => {
                window.setTimeout(() => setTopSearchFocused(false), 180);
              }}
              placeholder="Search area, street, or landmark..."
              className="h-10 w-full rounded-xl border border-[#EAECEF] bg-[#F4F5F7]/70 pl-9 pr-9 text-[12px] font-medium text-[#111827] placeholder:text-[#686B78] focus:border-[#00A859] focus:bg-white focus:outline-none"
            />
            {topSearchQuery && (
              <button
                type="button"
                onClick={() => {
                  setTopSearchQuery("");
                  setTopSearchItems([]);
                }}
                aria-label="Clear place search"
                className="touch-manipulation absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-[#686B78] hover:bg-[#EAECEF]"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
          {topSearchFocused && (loadingTopSearch || topSearchItems.length > 0) && (
            <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-56 overflow-y-auto rounded-xl border border-[#EAECEF] bg-white p-1 shadow-[0_8px_24px_rgba(17,24,39,0.12)]">
              {loadingTopSearch && topSearchItems.length === 0 ? (
                <div className="flex items-center gap-2 px-3 py-2 text-[11px] text-[#686B78]">
                  <Loader2 className="size-3.5 animate-spin text-[#00A859]" />
                  <span>Searching nearby places...</span>
                </div>
              ) : (
                topSearchItems.map((item, idx) => {
                  const dist = formatDistanceBadge(item.distance_m);
                  return (
                    <button
                      key={`search-${item.label}-${idx}`}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => applySuggestion(item, "search")}
                      className="touch-manipulation flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[11px] hover:bg-[#F4F5F7]"
                    >
                      <span className="min-w-0">
                        <span className="block font-semibold text-[#111827]">
                          {stripDistanceSuffix(item.label)}
                        </span>
                        {(item.area_locality || item.city) && (
                          <span className="block truncate text-[10px] text-[#686B78]">
                            {[item.area_locality, item.city, item.pincode]
                              .filter(Boolean)
                              .join(", ")}
                          </span>
                        )}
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
      )}

      <button
        type="button"
        disabled={detectingGps}
        onClick={() => {
          setSelectedChipKey(null);
          onUseGps();
        }}
        className="touch-manipulation flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#00A859] px-4 text-[13px] font-bold text-white transition-colors hover:bg-[#008F4C] disabled:opacity-70"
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
          onPinChange={(lat, lng) => {
            if (suppressNextReverseRef.current) {
              suppressNextReverseRef.current = false;
              return;
            }
            setSelectedChipKey(null);
            onPinDragEnd(lat, lng);
          }}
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
                const chipKey = getSuggestionChipKey(chip);
                const isSelected = selectedChipKey === chipKey;
                const displayText = stripDistanceSuffix(
                  chip.building_street ||
                    chip.house_number ||
                    chip.landmark ||
                    chip.label
                );
                return (
                  <button
                    key={`${chipKey}-${idx}`}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => applySuggestion(chip, "chip")}
                    className={`touch-manipulation inline-flex max-w-full items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                      isSelected
                        ? "border-[#00A859] bg-[#00A859]/12 text-[#008F4C] ring-1 ring-[#00A859]/30"
                        : "border-[#EAECEF] bg-[#F4F5F7] text-[#111827] hover:border-[#00A859] hover:bg-[#00A859]/10 hover:text-[#008F4C]"
                    }`}
                  >
                    {isSelected && <Check className="size-3 shrink-0 text-[#00A859]" />}
                    <span className="truncate max-w-[200px]">{displayText}</span>
                    {dist && (
                      <span
                        className={`shrink-0 text-[10px] ${
                          isSelected ? "text-[#008F4C]/80" : "text-[#686B78]"
                        }`}
                      >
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

      <p className="text-[11px] font-medium text-[#686B78]">
        {mode === "browsing"
          ? "Doorstep details are optional now — you can add your flat or street at checkout."
          : "Enter either your flat/door number or building/street name so your rider can find you."}
      </p>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="space-y-1">
          <label
            htmlFor={houseId}
            className="block text-[11px] font-bold text-[#111827]"
          >
            House / Flat / Door No.
          </label>
          <input
            id={houseId}
            value={value.house_flat_no}
            onChange={(e) => setField("house_flat_no", e.target.value)}
            onBlur={() => setTouched((p) => ({ ...p, house_flat_no: true }))}
            placeholder="Flat 302 / H.No 12-4"
            aria-invalid={basicTextMissing}
            className="h-10 w-full rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-medium text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#00A859] focus:outline-none"
          />
        </div>

        <div className="space-y-1">
          <label
            htmlFor={pincodeId}
            className="block text-[11px] font-bold text-[#111827]"
          >
            PIN Code (Optional)
          </label>
          <input
            id={pincodeId}
            value={value.pincode}
            onChange={(e) =>
              setField("pincode", e.target.value.slice(0, 12))
            }
            onBlur={() => setTouched((p) => ({ ...p, pincode: true }))}
            inputMode="numeric"
            maxLength={12}
            placeholder="e.g. 520010"
            aria-invalid={pincodeInvalid}
            className={`h-10 w-full rounded-xl border bg-white px-3 text-[12px] font-medium text-[#111827] tabular-nums placeholder:text-[#9CA3AF] focus:outline-none ${
              pincodeInvalid
                ? "border-amber-400 focus:border-amber-500"
                : "border-[#EAECEF] focus:border-[#00A859]"
            }`}
          />
          {pincodeInvalid && (
            <p className="text-[10px] font-medium text-amber-800">
              Use a 6-digit Indian PIN code (e.g. 520010), or leave blank — non-6-digit text is kept in your address notes only.
            </p>
          )}
        </div>
      </div>

      {/* Building / Apartment / Street with Debounced Autocomplete */}
      <div className="relative space-y-1">
        <label
          htmlFor={streetId}
          className="block text-[11px] font-bold text-[#111827]"
        >
          Building / Apartment / Street
        </label>
        <input
          id={streetId}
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
          aria-invalid={basicTextMissing}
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
                      className="touch-manipulation flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[11px] hover:bg-[#F4F5F7]"
                    >
                      <span className="font-semibold text-[#111827]">
                        {stripDistanceSuffix(item.label)}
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
        <label
          htmlFor={landmarkId}
          className="block text-[11px] font-bold text-[#111827]"
        >
          Nearby Landmark (Optional)
        </label>
        <input
          id={landmarkId}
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
                      className="touch-manipulation flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[11px] hover:bg-[#F4F5F7]"
                    >
                      <span className="font-semibold text-[#111827]">
                        {stripDistanceSuffix(item.label)}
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
          <label
            htmlFor={areaId}
            className="block text-[11px] font-bold text-[#111827]"
          >
            Area / Locality (Optional)
          </label>
          <input
            id={areaId}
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
                {loadingDropdown && dropdownItems.length === 0 ? (
                  <div className="flex items-center gap-2 px-3 py-2 text-[11px] text-[#686B78]">
                    <Loader2 className="size-3.5 animate-spin text-[#00A859]" />
                    <span>Finding nearby areas...</span>
                  </div>
                ) : (
                  dropdownItems.map((item, idx) => (
                    <button
                      key={`${item.label}-${idx}`}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => applySuggestion(item, "area_locality")}
                      className="touch-manipulation flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[11px] hover:bg-[#F4F5F7]"
                    >
                      <span className="font-semibold text-[#111827]">
                        {stripDistanceSuffix(item.area_locality || item.label)}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
        </div>

        <div className="space-y-1">
          <label
            htmlFor={cityId}
            className="block text-[11px] font-bold text-[#111827]"
          >
            City (Optional)
          </label>
          <input
            id={cityId}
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
