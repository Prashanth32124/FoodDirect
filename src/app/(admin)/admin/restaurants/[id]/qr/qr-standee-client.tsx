"use client";

import { useCallback, useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowLeft, Download, Loader2, Printer, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

interface QrResponse {
  restaurant_id: string;
  restaurant_name: string;
  area: string;
  qr_payload: string;
  qr_data_url: string;
}

export function QrStandeeClient({ restaurantId }: { restaurantId: string }) {
  const [qr, setQr] = useState<QrResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadQr = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/restaurants/${restaurantId}/qr`, {
        cache: "no-store",
      });
      const data = (await res.json()) as QrResponse & { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to load Counter QR.");
        return;
      }
      setQr(data);
    } catch {
      setError("Network error loading Counter QR.");
    } finally {
      setLoading(false);
    }
  }, [restaurantId]);

  useEffect(() => {
    void loadQr();
  }, [loadQr]);

  function handleDownloadPng() {
    if (!qr) return;
    const safeSlug = qr.restaurant_name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const anchor = document.createElement("a");
    anchor.href = qr.qr_data_url;
    anchor.download = `food-direct-qr-${safeSlug || qr.restaurant_id}.png`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }

  return (
    <div className="min-h-dvh bg-muted py-6 print:bg-white print:py-0">
      {/* Screen-only toolbar */}
      <div className="mx-auto mb-5 flex max-w-md flex-wrap items-center justify-between gap-2 px-4 print:hidden">
        <Link
          href={`/admin/restaurants/${restaurantId}`}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
        >
          <ArrowLeft className="size-4" />
          <span>Back to Restaurant</span>
        </Link>
        {qr && (
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleDownloadPng}
              className="gap-1.5"
            >
              <Download className="size-4" />
              <span>Download PNG</span>
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => window.print()}
              className="gap-1.5 bg-primary text-primary-foreground hover:bg-primary/90"
            >
              <Printer className="size-4" />
              <span>Print Standee</span>
            </Button>
          </div>
        )}
      </div>

      {loading ? (
        <div className="mx-auto flex max-w-md items-center justify-center gap-2 rounded-2xl border border-border bg-card py-20 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          <span>Generating signed Counter QR...</span>
        </div>
      ) : error || !qr ? (
        <div className="mx-auto max-w-md rounded-2xl border border-destructive/30 bg-card p-8 text-center text-sm text-destructive">
          {error ?? "Counter QR unavailable."}
        </div>
      ) : (
        <article className="mx-auto w-full max-w-md overflow-hidden rounded-3xl border-2 border-[#1B365D] bg-white shadow-lg print:mx-auto print:max-w-[420px] print:shadow-none">
          {/* Navy Header */}
          <div className="bg-[#1B365D] px-6 py-6 text-center text-white">
            <div className="mb-2 flex items-center justify-center gap-2">
              <span className="flex size-8 items-center justify-center rounded-lg bg-[#0D9488] text-xs font-extrabold text-white">
                FD
              </span>
              <span className="text-xl font-extrabold tracking-tight">
                Food Direct
              </span>
            </div>
            <Badge className="bg-[#0D9488] px-3 py-1 text-xs font-semibold text-white hover:bg-[#0D9488]">
              0% Commission &bull; Instant Counter Payout
            </Badge>
          </div>

          {/* Restaurant Identity */}
          <div className="px-6 pt-6 text-center">
            <p className="text-xs font-semibold tracking-widest text-[#0D9488] uppercase">
              Authorized Counter QR Standee
            </p>
            <h1 className="mt-1.5 text-2xl font-extrabold leading-tight text-[#1B365D]">
              {qr.restaurant_name}
            </h1>
            <p className="mt-1 text-sm font-medium text-slate-600">
              {qr.area}, Vijayawada
            </p>
          </div>

          {/* QR Image */}
          <div className="flex justify-center px-6 py-6">
            <div className="rounded-2xl border-4 border-[#0D9488] bg-white p-3">
              <Image
                src={qr.qr_data_url}
                alt={`Food Direct Counter QR for ${qr.restaurant_name}`}
                width={260}
                height={260}
                unoptimized
                className="block size-[260px]"
              />
            </div>
          </div>

          {/* Cashier / Driver Instructions */}
          <div className="mx-6 mb-5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3.5 text-left">
            <div className="mb-2 flex items-center gap-1.5 text-xs font-bold text-[#1B365D] uppercase">
              <ShieldCheck className="size-4 text-[#0D9488]" />
              <span>How Instant Settlement Works</span>
            </div>
            <ol className="space-y-1 text-xs leading-relaxed text-slate-700">
              <li>1. Assigned Food Direct rider scans this QR at the counter.</li>
              <li>2. Server verifies HMAC signature &amp; 80m GPS proximity.</li>
              <li>3. Exact dine-in food subtotal settles instantly to your account.</li>
            </ol>
          </div>

          {/* Footer ID */}
          <div className="border-t border-slate-200 bg-slate-100 px-6 py-3 text-center">
            <p className="font-mono text-[10px] text-slate-500">
              MID: {qr.restaurant_id}
            </p>
            <p className="mt-0.5 text-[10px] font-medium text-[#1B365D]">
              Keep this standee at the billing counter &bull; Do not photocopy
            </p>
          </div>
        </article>
      )}
    </div>
  );
}
