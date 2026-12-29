import "server-only";

import {
  LAUNCH_CITY,
  PIN_MATCH_CONFIRM_MAX_METERS,
  PIN_MATCH_VERIFIED_MAX_METERS,
  PINCODE_REGEX,
  type ValidatedDeliveryAddress,
} from "@/lib/delivery-address";
import { haversineDistanceMeters } from "@/lib/geo";
import {
  forwardGeocodeAddress,
  reverseGeocodeCoords,
  stripZoneLabels,
} from "@/lib/geocoding";

export type PinMatchStatus =
  | "VERIFIED"
  | "CONFIRM_REQUIRED"
  | "MISMATCH_BLOCKED"
  | "PARTIAL_VERIFIED"
  | "GEOCODER_UNAVAILABLE";

export interface PinVerificationResult {
  ok: boolean;
  match_status: PinMatchStatus;
  code?:
    | "PIN_CITY_MISMATCH"
    | "PIN_PINCODE_MISMATCH"
    | "PIN_ADDRESS_MISMATCH"
    | "PIN_CONFIRMATION_REQUIRED";
  requires_confirmation: boolean;
  distance_meters: number | null;
  reverse_city: string | null;
  reverse_pincode: string | null;
  reverse_area: string | null;
  message: string;
  field_errors: Record<string, string>;
}

function cityMatchesLaunchCity(value: string | null | undefined): boolean {
  if (!value) return false;
  return stripZoneLabels(value).toLowerCase().includes(LAUNCH_CITY.toLowerCase());
}

/**
 * Verifies that the selected map pin `(delivery_lat, delivery_lng)` matches
 * the submitted structured address. Intentionally validates strictly against
 * the selected pin so users can deliberately pin another location (e.g.,
 * ordering for family or adjusting indoor GPS drift).
 */
export async function verifyPinMatchesAddress(
  addr: ValidatedDeliveryAddress
): Promise<PinVerificationResult> {
  const rev = await reverseGeocodeCoords(addr.delivery_lat, addr.delivery_lng);

  // 1. Check submitted city and reverse-geocoded city & PIN code
  if (rev) {
    const reverseCity = rev.city || null;
    const reversePincode = rev.pincode || null;
    const reverseArea = rev.area || null;

    if (
      reverseCity &&
      !cityMatchesLaunchCity(reverseCity) &&
      !cityMatchesLaunchCity(rev.formattedAddress)
    ) {
      return {
        ok: false,
        match_status: "MISMATCH_BLOCKED",
        code: "PIN_CITY_MISMATCH",
        requires_confirmation: false,
        distance_meters: null,
        reverse_city: reverseCity,
        reverse_pincode: reversePincode,
        reverse_area: reverseArea,
        message: `The map pin is in ${reverseCity}, not ${LAUNCH_CITY}. Move the pin inside ${LAUNCH_CITY} to continue.`,
        field_errors: {
          city: `Map pin falls in ${reverseCity}. Delivery is only available in ${LAUNCH_CITY}.`,
          delivery_lat: `Move the map pin inside ${LAUNCH_CITY}.`,
        },
      };
    }

    if (
      reversePincode &&
      PINCODE_REGEX.test(reversePincode) &&
      reversePincode !== addr.pincode
    ) {
      return {
        ok: false,
        match_status: "MISMATCH_BLOCKED",
        code: "PIN_PINCODE_MISMATCH",
        requires_confirmation: false,
        distance_meters: null,
        reverse_city: reverseCity,
        reverse_pincode: reversePincode,
        reverse_area: reverseArea,
        message: `PIN code ${addr.pincode} does not match the map pin (${reversePincode}). Move the pin to your exact building or update the PIN code.`,
        field_errors: {
          pincode: `PIN code ${addr.pincode} does not match the map pin (${reversePincode}). Move the pin or fix the PIN code.`,
        },
      };
    }
  }

  // 2. Forward-geocode typed address & compare Haversine distance against pin
  const primaryQuery = `${addr.building_street}, ${addr.area_locality}, ${addr.city}, ${addr.pincode}, India`;
  const fallbackQuery = `${addr.area_locality}, ${addr.city}, ${addr.pincode}, India`;

  let fwd = await forwardGeocodeAddress(primaryQuery);
  if (!fwd) {
    fwd = await forwardGeocodeAddress(fallbackQuery);
  }

  if (fwd) {
    const distanceMeters = Math.round(
      haversineDistanceMeters(
        addr.delivery_lat,
        addr.delivery_lng,
        fwd.lat,
        fwd.lng
      )
    );

    if (distanceMeters <= PIN_MATCH_VERIFIED_MAX_METERS) {
      return {
        ok: true,
        match_status: "VERIFIED",
        requires_confirmation: false,
        distance_meters: distanceMeters,
        reverse_city: rev?.city || null,
        reverse_pincode: rev?.pincode || null,
        reverse_area: rev?.area || null,
        message: `Address verified against map pin (${distanceMeters}m match).`,
        field_errors: {},
      };
    }

    if (distanceMeters <= PIN_MATCH_CONFIRM_MAX_METERS) {
      const kmLabel = `${(distanceMeters / 1000).toFixed(2)} km`;
      const confirmed = Boolean(addr.pin_mismatch_confirmed);
      return {
        ok: confirmed,
        match_status: "CONFIRM_REQUIRED",
        code: confirmed ? undefined : "PIN_CONFIRMATION_REQUIRED",
        requires_confirmation: true,
        distance_meters: distanceMeters,
        reverse_city: rev?.city || null,
        reverse_pincode: rev?.pincode || null,
        reverse_area: rev?.area || null,
        message: `Your map pin is ${kmLabel} away from the typed street address. Confirm that the pin is placed at your exact building gate to continue.`,
        field_errors: confirmed
          ? {}
          : {
              pin_mismatch_confirmed:
                "Please confirm your map pin is placed at your exact building gate.",
            },
      };
    }

    const kmLabel = `${(distanceMeters / 1000).toFixed(2)} km`;
    return {
      ok: false,
      match_status: "MISMATCH_BLOCKED",
      code: "PIN_ADDRESS_MISMATCH",
      requires_confirmation: false,
      distance_meters: distanceMeters,
      reverse_city: rev?.city || null,
      reverse_pincode: rev?.pincode || null,
      reverse_area: rev?.area || null,
      message: `Your typed address is ${kmLabel} away from the selected map pin. Please move the pin to match your doorstep address before continuing.`,
      field_errors: {
        delivery_lat: `Map pin is ${kmLabel} away from your typed address. Drag the pin to your exact building.`,
        building_street:
          "Typed street/building does not match the pinned location (> 1.5 km away).",
      },
    };
  }

  // 3. Graceful fallback when forward geocoder (or both geocoders) time out / rate-limit
  if (rev) {
    return {
      ok: true,
      match_status: "PARTIAL_VERIFIED",
      requires_confirmation: false,
      distance_meters: null,
      reverse_city: rev.city || null,
      reverse_pincode: rev.pincode || null,
      reverse_area: rev.area || null,
      message:
        "City and PIN code match the map pin. Please double-check the pin sits on your building gate.",
      field_errors: {},
    };
  }

  return {
    ok: true,
    match_status: "GEOCODER_UNAVAILABLE",
    requires_confirmation: false,
    distance_meters: null,
    reverse_city: null,
    reverse_pincode: null,
    reverse_area: null,
    message:
      "Map address cross-check is temporarily unavailable. Double-check your pin placement and typed doorstep details.",
    field_errors: {},
  };
}
