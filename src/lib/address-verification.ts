import "server-only";

import {
  normalizeDbPincode,
  type ValidatedDeliveryAddress,
} from "@/lib/delivery-address";

export type PinMatchStatus = "VERIFIED" | "FREE_ENTRY";

export interface PinVerificationResult {
  ok: true;
  match_status: PinMatchStatus;
  requires_confirmation: false;
  distance_meters: number | null;
  reverse_city: string | null;
  reverse_pincode: string | null;
  reverse_area: string | null;
  message: string;
  field_errors: Record<string, string>;
}

/**
 * Location-biased suggestions + free manual entry policy:
 * Never blocks checkout or requires confirmation checkboxes based on
 * city, PIN code, or forward-geocoded distance mismatch against the map pin.
 * Drivers always receive the exact GPS/map pin + the customer's manual doorstep text.
 */
export async function verifyPinMatchesAddress(
  addr: ValidatedDeliveryAddress
): Promise<PinVerificationResult> {
  return {
    ok: true,
    match_status: "FREE_ENTRY",
    requires_confirmation: false,
    distance_meters: null,
    reverse_city: addr.city || null,
    reverse_pincode: normalizeDbPincode(addr.pincode),
    reverse_area: addr.area_locality || null,
    message: "Your rider will navigate to the exact map pin and follow your doorstep notes.",
    field_errors: {},
  };
}
