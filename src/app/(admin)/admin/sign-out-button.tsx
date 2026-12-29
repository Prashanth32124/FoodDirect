"use client";

import { useState } from "react";
import { LogOut } from "lucide-react";
import { createClient } from "@/lib/supabase/client";

export function AdminSignOutButton() {
  const [signingOut, setSigningOut] = useState(false);

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
      });
      try {
        await createClient().auth.signOut();
      } catch {
        // Ignore if public Supabase env unavailable
      }
    } finally {
      window.location.replace("/login");
    }
  }

  return (
    <button
      type="button"
      disabled={signingOut}
      onClick={() => void handleSignOut()}
      className="flex h-9 w-full items-center justify-center gap-2 rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-semibold text-[#111827] transition-colors hover:bg-[#F4F5F7] disabled:opacity-50"
    >
      <LogOut className="size-3.5 text-[#686B78]" />
      <span>{signingOut ? "Signing out..." : "Sign Out"}</span>
    </button>
  );
}
