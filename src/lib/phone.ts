import type { UserRole } from "@/types/database";

/**
 * Returns deduplicated phone lookup candidates for matching real Supabase
 * Auth phones (which often drop the leading `+`, e.g. `919000000004`) against
 * canonical E.164 rows stored in `public.users` (e.g. `+919000000004`).
 */
export function buildPhoneLookupCandidates(rawPhone: string): string[] {
  const trimmed = rawPhone.trim();
  if (!trimmed) {
    return [];
  }

  const digits = trimmed.replace(/\D/g, "");
  const candidates = new Set<string>();
  candidates.add(trimmed);

  if (digits) {
    candidates.add(digits);
    candidates.add(`+${digits}`);

    if (digits.length === 10) {
      candidates.add(`+91${digits}`);
      candidates.add(`91${digits}`);
    } else if (digits.length === 12 && digits.startsWith("91")) {
      const last10 = digits.slice(2);
      candidates.add(`+91${last10}`);
      candidates.add(`91${last10}`);
      candidates.add(last10);
    }
  }

  return [...candidates];
}

/**
 * Normalizes a phone string to canonical E.164 format for Indian numbers
 * (`+91XXXXXXXXXX`), falling back to `+<digits>` or trimmed input.
 */
export function normalizeCanonicalPhone(rawPhone: string): string {
  const trimmed = rawPhone.trim();
  if (!trimmed) {
    return "";
  }

  const digits = trimmed.replace(/\D/g, "");
  if (digits.length === 10) {
    return `+91${digits}`;
  }
  if (digits.length === 12 && digits.startsWith("91")) {
    return `+91${digits.slice(2)}`;
  }
  if (digits) {
    return `+${digits}`;
  }
  return trimmed;
}

/**
 * Returns the home portal route for a given Food Direct role.
 */
export function getPortalPathForRole(role: string | UserRole | undefined | null): string {
  switch (role) {
    case "admin":
      return "/admin";
    case "merchant":
      return "/merchant";
    case "driver":
      return "/driver";
    default:
      return "/app";
  }
}

/**
 * Human-readable portal label for role-guard cards and redirects.
 */
export function getPortalLabelForRole(role: string | UserRole | undefined | null): string {
  switch (role) {
    case "admin":
      return "Admin Console";
    case "merchant":
      return "Food Direct Partner (Kitchen)";
    case "driver":
      return "Food Direct Rider";
    default:
      return "Food Direct Customer App";
  }
}
