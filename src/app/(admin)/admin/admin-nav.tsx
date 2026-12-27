"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Headphones, IndianRupee, ReceiptText, ShieldCheck, Store } from "lucide-react";
import { AdminSignOutButton } from "./sign-out-button";

const NAV_ITEMS = [
  { href: "/admin", label: "Restaurants", icon: Store, exact: true },
  { href: "/admin/orders", label: "Live Orders", icon: ReceiptText, exact: false },
  { href: "/admin/support", label: "Support & Disputes", icon: Headphones, exact: false },
  { href: "/admin/finance", label: "Finance & Payouts", icon: IndianRupee, exact: false },
];

export function AdminNav() {
  const pathname = usePathname();

  return (
    <header className="sticky top-0 z-20 border-b border-[#EAECEF] bg-white">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-4">
        <div className="flex items-center gap-3 overflow-x-auto">
          <Link href="/" className="inline-flex shrink-0 items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-lg bg-[#00A859] text-white">
              <ShieldCheck className="size-4" />
            </span>
            <span className="text-[14px] font-extrabold text-[#111827]">
              Food Direct
            </span>
          </Link>
          <nav className="ml-2 flex items-center gap-1">
            {NAV_ITEMS.map(({ href, label, icon: Icon, exact }) => {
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
