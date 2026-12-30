"use client";

import Link from "next/link";
import { AlertTriangle, RotateCcw } from "lucide-react";

export default function RouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-[#F4F5F7] px-4 py-12 text-[#111827]">
      <div className="w-full max-w-md space-y-4 rounded-3xl border border-[#EAECEF] bg-white p-8 text-center shadow-sm">
        <div className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-[#D32F2F]/10 text-[#D32F2F]">
          <AlertTriangle className="size-6" />
        </div>
        <div className="space-y-1.5">
          <h2 className="text-xl font-extrabold tracking-tight text-[#111827]">
            Something went wrong
          </h2>
          <p className="text-[13px] leading-relaxed text-[#686B78]">
            We ran into an unexpected hiccup while loading this page. Please try
            again or return home.
          </p>
        </div>
        {error.digest && (
          <p className="inline-block rounded-full bg-[#F4F5F7] px-3 py-1 font-mono text-[11px] font-semibold text-[#686B78]">
            Reference: {error.digest}
          </p>
        )}
        <div className="flex flex-col justify-center gap-2.5 pt-2 sm:flex-row">
          <button
            type="button"
            onClick={reset}
            className="inline-flex h-11 items-center justify-center gap-1.5 rounded-xl bg-[#00A859] px-5 text-[13px] font-bold text-white transition-colors hover:bg-[#008F4C]"
          >
            <RotateCcw className="size-4" />
            <span>Try Again</span>
          </button>
          <Link
            href="/"
            className="inline-flex h-11 items-center justify-center rounded-xl border border-[#EAECEF] bg-white px-5 text-[13px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
          >
            Go Home
          </Link>
        </div>
      </div>
    </div>
  );
}
