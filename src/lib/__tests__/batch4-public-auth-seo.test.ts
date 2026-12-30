import { describe, expect, it } from "vitest";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import {
  resolveAuthenticatedRedirect,
  resolveSafeNextPath,
} from "@/lib/auth-redirect";
import {
  formatTime12Hour,
  GRIEVANCE_OFFICER_DESIGNATION,
  GRIEVANCE_OFFICER_NAME,
  GRIEVANCE_SLA_TEXT,
} from "@/lib/support-constants";

describe("Batch 4 public, auth, and SEO helpers", () => {
  it("resolveSafeNextPath allows relative paths and blocks open redirects and auth loops", () => {
    expect(resolveSafeNextPath("/app")).toBe("/app");
    expect(resolveSafeNextPath("/driver")).toBe("/driver");
    expect(resolveSafeNextPath("/merchant")).toBe("/merchant");
    expect(resolveSafeNextPath("/admin/approvals")).toBe("/admin/approvals");
    expect(resolveSafeNextPath("/delete-account")).toBe("/delete-account");
    expect(resolveSafeNextPath("/app?verify_phone=1")).toBe(
      "/app?verify_phone=1"
    );
    expect(resolveSafeNextPath("%2Fdriver")).toBe("/driver");

    expect(resolveSafeNextPath("//evil.com")).toBeNull();
    expect(resolveSafeNextPath("https://evil.com")).toBeNull();
    expect(resolveSafeNextPath("http://evil.com/app")).toBeNull();
    expect(resolveSafeNextPath("javascript:alert(1)")).toBeNull();
    expect(resolveSafeNextPath("/\\evil.com")).toBeNull();
    expect(resolveSafeNextPath("\\\\evil.com")).toBeNull();
    expect(resolveSafeNextPath("/login")).toBeNull();
    expect(resolveSafeNextPath("/login?next=/app")).toBeNull();
    expect(resolveSafeNextPath("/auth/callback?code=123")).toBeNull();
    expect(resolveSafeNextPath("   ")).toBeNull();
    expect(resolveSafeNextPath(null)).toBeNull();
  });

  it("resolveAuthenticatedRedirect routes by role when next is absent and protects /admin", () => {
    expect(
      resolveAuthenticatedRedirect({
        role: "customer",
        admin_role: null,
        driver_status: "NOT_APPLIED",
        merchant_status: "NOT_APPLIED",
      })
    ).toBe("/app");

    expect(
      resolveAuthenticatedRedirect({
        role: "driver",
        driver_status: "APPROVED",
      })
    ).toBe("/driver");

    expect(
      resolveAuthenticatedRedirect({
        role: "driver",
        driver_status: "PENDING",
      })
    ).toBe("/app");

    expect(
      resolveAuthenticatedRedirect({
        role: "merchant",
        merchant_status: "APPROVED",
      })
    ).toBe("/merchant");

    expect(
      resolveAuthenticatedRedirect({
        role: "merchant",
        merchant_status: "NOT_APPLIED",
      })
    ).toBe("/app");

    expect(
      resolveAuthenticatedRedirect({
        role: "customer",
        admin_role: "ADMIN",
      })
    ).toBe("/admin");

    expect(
      resolveAuthenticatedRedirect({
        role: "customer",
        admin_role: "SUPER_ADMIN",
      })
    ).toBe("/admin");

    expect(
      resolveAuthenticatedRedirect(
        { role: "customer", admin_role: null },
        "/admin/approvals"
      )
    ).toBe("/app");

    expect(
      resolveAuthenticatedRedirect(
        { role: "customer", admin_role: "ADMIN" },
        "/admin/approvals"
      )
    ).toBe("/admin/approvals");

    expect(
      resolveAuthenticatedRedirect(
        { role: "merchant", merchant_status: "APPROVED" },
        "//evil.com"
      )
    ).toBe("/merchant");

    expect(
      resolveAuthenticatedRedirect(
        { role: "customer" },
        "/delete-account"
      )
    ).toBe("/delete-account");
  });

  it("robots.ts disallows private, portal, and API paths and publishes sitemap", () => {
    const config = robots();
    expect(config.sitemap).toBe("https://food-direct-rosy.vercel.app/sitemap.xml");
    const rules = Array.isArray(config.rules) ? config.rules[0] : config.rules;
    const disallowed = Array.isArray(rules?.disallow)
      ? rules.disallow
      : [rules?.disallow];
    for (const path of ["/admin", "/api/", "/driver", "/merchant", "/auth/", "/pay/", "/login"]) {
      expect(disallowed).toContain(path);
    }
  });

  it("sitemap.ts includes only public pages and excludes private portals", () => {
    const entries = sitemap();
    const urls = entries.map((entry) => entry.url);
    expect(urls).toContain("https://food-direct-rosy.vercel.app/");
    expect(urls).toContain("https://food-direct-rosy.vercel.app/contact");
    expect(urls).toContain("https://food-direct-rosy.vercel.app/refund-policy");
    expect(urls).toContain("https://food-direct-rosy.vercel.app/privacy");
    expect(urls).toContain("https://food-direct-rosy.vercel.app/terms");
    expect(urls).toContain("https://food-direct-rosy.vercel.app/delete-account");

    for (const forbidden of ["/admin", "/driver", "/merchant", "/api", "/login", "/app", "/pay"]) {
      expect(urls.some((u) => u.includes(forbidden))).toBe(false);
    }
  });

  it("support-constants exposes Grievance Officer details and time formatting", () => {
    expect(GRIEVANCE_OFFICER_NAME).toBe("Mudunuri Prashanth");
    expect(GRIEVANCE_OFFICER_DESIGNATION).toBe("Proprietor & Grievance Officer");
    expect(GRIEVANCE_SLA_TEXT).toContain("48 hours");
    expect(GRIEVANCE_SLA_TEXT).toContain("1 month");

    expect(formatTime12Hour("07:00")).toBe("7 AM");
    expect(formatTime12Hour("22:30")).toBe("10:30 PM");
    expect(formatTime12Hour("23:00")).toBe("11 PM");
    expect(formatTime12Hour("invalid")).toBeNull();
  });
});
