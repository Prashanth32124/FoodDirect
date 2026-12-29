"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Headphones,
  IndianRupee,
  ReceiptText,
  ShieldCheck,
  Store,
  UserCheck,
} from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";
import type { AdminRole } from "@/types/database";
import { AdminSignOutButton } from "./sign-out-button";

const BASE_NAV_ITEMS = [
  { href: "/admin", label: "Restaurants", icon: Store, exact: true },
  {
    href: "/admin/approvals",
    label: "Partner Approvals",
    icon: UserCheck,
    exact: false,
  },
  {
    href: "/admin/orders",
    label: "Live Orders",
    icon: ReceiptText,
    exact: false,
  },
  {
    href: "/admin/support",
    label: "Support & Disputes",
    icon: Headphones,
    exact: false,
  },
  {
    href: "/admin/finance",
    label: "Finance & Payouts",
    icon: IndianRupee,
    exact: false,
  },
];

export function AdminNav() {
  const pathname = usePathname();
  const [adminRole, setAdminRole] = useState<AdminRole | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/me", { cache: "no-store", credentials: "same-origin" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { admin_role?: AdminRole | null } | null) => {
        if (!cancelled && data) {
          setAdminRole(data.admin_role ?? null);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const navItems =
    adminRole === "SUPER_ADMIN"
      ? [
          ...BASE_NAV_ITEMS,
          {
            href: "/admin/admins",
            label: "Manage Admins",
            icon: ShieldCheck,
            exact: false,
          },
        ]
      : BASE_NAV_ITEMS;

  return (
    <header className="sticky top-0 z-20 border-b border-[#EAECEF] bg-white">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-4">
        <div className="flex items-center gap-3 overflow-x-auto">
          <Link href="/app" className="inline-flex shrink-0 items-center gap-2">
            <BrandLogo size={28} />
            <span className="text-[14px] font-extrabold text-[#111827]">
              Food Direct
            </span>
          </Link>
          <nav className="ml-2 flex items-center gap-1">
            {navItems.map(({ href, label, icon: Icon, exact }) => {
              const active = exact
                ? pathname === href || pathname.startsWith("/admin/restaurants")
                : pathname.startsWith(href);
              return (
                <Link
                  key={href}
                  href={href}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-bold transition-colors ${
                    active
                      ? "bg-[#F4F5F7] text-[#111827]"
                      : "text-[#686B78] hover:text-[#111827]"
                  }`}
                >
                  <Icon className="size-3.5" />
                  <span>{label}</span>
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="shrink-0">
          <AdminSignOutButton />
        </div>
      </div>
    </header>
  );
}
