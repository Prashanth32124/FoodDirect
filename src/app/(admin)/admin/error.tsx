"use client";

import Link from "next/link";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AdminNav } from "./admin-nav";

export default function AdminError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="min-h-dvh bg-muted">
      <AdminNav />
      <main className="mx-auto flex max-w-lg items-center justify-center px-4 py-16">
        <div className="w-full rounded-xl border border-red-200 bg-white p-6 text-center shadow-sm">
          <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-full bg-red-50 text-red-600">
            <AlertTriangle className="size-6" />
          </div>
          <h2 className="text-lg font-bold text-primary">Admin Panel Error</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            {error.message || "Could not load this admin screen."}
          </p>
          <div className="mt-5 flex justify-center gap-2">
            <Button type="button" onClick={reset} className="gap-1.5">
              <RotateCcw className="size-4" />
              <span>Retry</span>
            </Button>
            <Link
              href="/admin"
              className="inline-flex h-9 items-center justify-center rounded-md border border-border bg-white px-4 text-sm font-medium text-primary hover:bg-muted"
            >
              Back to Admin
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
