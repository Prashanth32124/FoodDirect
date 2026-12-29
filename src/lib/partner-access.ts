import "server-only";

import type { AdminRole } from "@/types/database";

export const DEFAULT_INITIAL_SUPER_ADMIN_EMAIL = "2200032124cseh@gmail.com";

export function normalizeEmail(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") {
    return null;
  }
  const normalized = raw.trim().toLowerCase();
  if (!normalized || !normalized.includes("@")) {
    return null;
  }
  return normalized;
}

export function getInitialSuperAdminEmail(): string {
  return (
    normalizeEmail(process.env.INITIAL_SUPER_ADMIN_EMAIL) ??
    DEFAULT_INITIAL_SUPER_ADMIN_EMAIL
  );
}

export function isSupabaseEmailVerified(authUser: {
  email?: string | null;
  email_confirmed_at?: string | null;
  confirmed_at?: string | null;
}): boolean {
  if (!normalizeEmail(authUser.email)) {
    return false;
  }
  return Boolean(authUser.email_confirmed_at || authUser.confirmed_at);
}

export function isAdminRole(adminRole: AdminRole | null | undefined): boolean {
  return adminRole === "ADMIN" || adminRole === "SUPER_ADMIN";
}

export function isSuperAdminRole(
  adminRole: AdminRole | null | undefined
): boolean {
  return adminRole === "SUPER_ADMIN";
}
