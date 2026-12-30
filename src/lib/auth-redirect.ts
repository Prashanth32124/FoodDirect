export interface RedirectUserContext {
  role?: string | null;
  admin_role?: string | null;
  driver_status?: string | null;
  merchant_status?: string | null;
}

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

/**
 * Validates a post-login `?next=` path as a safe same-origin relative path.
 * Blocks open redirects (`//evil.com`, `https://...`, backslashes, control chars)
 * and redirect loops (`/login`, `/auth/callback`).
 */
export function resolveSafeNextPath(
  raw: string | null | undefined
): string | null {
  if (!raw) return null;
  let candidate = raw;
  try {
    candidate = decodeURIComponent(raw);
  } catch {
    candidate = raw;
  }

  const trimmed = candidate.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    trimmed.includes("\\") ||
    CONTROL_CHAR_RE.test(trimmed) ||
    trimmed === "/login" ||
    trimmed.startsWith("/login?") ||
    trimmed.startsWith("/login/") ||
    trimmed === "/auth/callback" ||
    trimmed.startsWith("/auth/callback?") ||
    trimmed.startsWith("/auth/callback/")
  ) {
    return null;
  }

  return trimmed;
}

export function resolveAuthenticatedRedirect(
  user: RedirectUserContext,
  rawNext?: string | null
): string {
  const explicitNext = resolveSafeNextPath(rawNext);
  const isAdmin =
    user.admin_role === "ADMIN" ||
    user.admin_role === "SUPER_ADMIN" ||
    user.role === "admin";

  const roleHome = isAdmin
    ? "/admin"
    : user.role === "merchant" && user.merchant_status === "APPROVED"
      ? "/merchant"
      : user.role === "driver" && user.driver_status === "APPROVED"
        ? "/driver"
        : "/app";

  if (explicitNext) {
    if (explicitNext === "/admin" || explicitNext.startsWith("/admin/")) {
      return isAdmin ? explicitNext : "/app";
    }
    return explicitNext;
  }

  return roleHome;
}
