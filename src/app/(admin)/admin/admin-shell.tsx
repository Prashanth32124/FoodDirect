"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ArrowUpRight,
  IndianRupee,
  Menu,
  ReceiptText,
  ShieldCheck,
  Store,
  X,
} from "lucide-react";
import { AdminSignOutButton } from "./sign-out-button";

const NAV_ITEMS = [
  { href: "/admin", label: "Restaurants", icon: Store, exact: true },
  {
    href: "/admin/orders",
    label: "Live Orders",
    icon: ReceiptText,
    exact: false,
  },
  {
    href: "/admin/finance",
    label: "Finance & Payouts",
    icon: IndianRupee,
    exact: false,
  },
];

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();

  return (
    <div className="flex h-full flex-col bg-white">
      <div className="flex h-16 items-center gap-2.5 border-b border-[#EAECEF] px-5">
        <span className="flex size-8 items-center justify-center rounded-lg bg-[#00A859] text-white">
          <ShieldCheck className="size-4" />
        </span>
        <div className="min-w-0">
          <p className="truncate text-[14px] font-extrabold tracking-tight text-[#111827]">
            Food Direct
          </p>
          <p className="text-[10px] font-bold tracking-wider text-[#686B78] uppercase">
            Ops Console
          </p>
        </div>
      </div>

      <nav className="flex-1 space-y-1 p-3" aria-label="Admin navigation">
        {NAV_ITEMS.map(({ href, label, icon: Icon, exact }) => {
          const active = exact
            ? pathname === href || pathname.startsWith("/admin/restaurants")
            : pathname.startsWith(href);

          return (
            <Link
              key={href}
              href={href}
              prefetch={false}
              onClick={onNavigate}
              className={`relative flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-[13px] transition-colors ${
                active
                  ? "bg-[#F4F5F7] font-bold text-[#111827]"
                  : "font-semibold text-[#686B78] hover:bg-[#F4F5F7]/70 hover:text-[#111827]"
              }`}
            >
              {active && (
                <span className="absolute bottom-1.5 left-0 top-1.5 w-[3px] rounded-r-full bg-[#00A859]" />
              )}
              <Icon
                className={`size-4 shrink-0 ${
                  active ? "text-[#00A859]" : "text-[#686B78]"
                }`}
              />
              <span>{label}</span>
            </Link>
          );
        })}
      </nav>

      <div className="space-y-2 border-t border-[#EAECEF] p-3">
        <Link
          href="/"
          onClick={onNavigate}
          className="flex items-center justify-between rounded-xl px-3 py-2 text-[12px] font-semibold text-[#686B78] hover:bg-[#F4F5F7] hover:text-[#111827]"
        >
          <span>Customer Storefront</span>
          <ArrowUpRight className="size-3.5" />
        </Link>
        <AdminSignOutButton />
      </div>
    </div>
  );
}

export function AdminShell({ children }: { children: React.ReactNode }) {
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <div className="min-h-dvh bg-white text-[#111827]">
      {/* Desktop Left Sidebar */}
      <aside className="hidden border-r border-[#EAECEF] bg-white lg:fixed lg:inset-y-0 lg:left-0 lg:flex lg:w-60 lg:flex-col">
        <SidebarContent />
      </aside>

      {/* Mobile Collapsible Top Header */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-[#EAECEF] bg-white px-4 lg:hidden">
        <div className="flex items-center gap-2">
          <span className="flex size-8 items-center justify-center rounded-lg bg-[#00A859] text-white">
            <ShieldCheck className="size-4" />
          </span>
          <span className="text-[14px] font-extrabold tracking-tight text-[#111827]">
            Food Direct Ops
          </span>
        </div>

        <button
          type="button"
          onClick={() => setMobileOpen(true)}
          aria-label="Open admin menu"
          className="flex size-9 items-center justify-center rounded-xl border border-[#EAECEF] bg-[#F4F5F7] text-[#111827]"
        >
          <Menu className="size-4" />
        </button>
      </header>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label="Close admin menu"
            onClick={() => setMobileOpen(false)}
            className="absolute inset-0 bg-black/40"
          />
          <div className="relative h-full w-64 border-r border-[#EAECEF] bg-white">
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              aria-label="Close drawer"
              className="absolute right-3 top-4 z-10 flex size-8 items-center justify-center rounded-lg text-[#686B78] hover:bg-[#F4F5F7]"
            >
              <X className="size-4" />
            </button>
            <SidebarContent onNavigate={() => setMobileOpen(false)} />
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="lg:pl-60">
        <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">{children}</main>
      </div>
    </div>
  );
}
