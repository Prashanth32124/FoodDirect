"use client";

import { useCallback, useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowLeft, Download, Loader2, Printer, ShieldCheck } from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";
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
    <div className="min-h-dvh bg-[#F4F5F7] py-6 print:bg-white print:py-0">
      {/* Screen-only toolbar */}
      <div className="mx-auto mb-5 flex max-w-md flex-wrap items-center justify-between gap-2 px-4 print:hidden">
        <Link
          href={`/admin/restaurants/${restaurantId}`}
          className="inline-flex items-center gap-1.5 text-sm font-bold text-[#111827] hover:text-[#00A859] hover:underline"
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
              className="gap-1.5 rounded-xl border-[#EAECEF] bg-white font-bold text-[#111827]"
            >
              <Download className="size-4" />
              <span>Download PNG</span>
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => window.print()}
              className="gap-1.5 rounded-xl bg-[#00A859] font-bold text-white hover:bg-[#008F4C]"
            >
              <Printer className="size-4" />
              <span>Print Standee</span>
            </Button>
          </div>
        )}
      </div>

      {loading ? (
        <div className="mx-auto flex max-w-md items-center justify-center gap-2 rounded-2xl border border-[#EAECEF] bg-white py-20 text-sm text-[#686B78]">
          <Loader2 className="size-4 animate-spin text-[#00A859]" />
          <span>Generating signed Counter QR...</span>
        </div>
      ) : error || !qr ? (
        <div className="mx-auto max-w-md rounded-2xl border border-[#D32F2F]/30 bg-white p-8 text-center text-sm text-[#D32F2F]">
          {error ?? "Counter QR unavailable."}
        </div>
      ) : (
        <article className="mx-auto w-full max-w-md overflow-hidden rounded-3xl border-2 border-[#111827] bg-white shadow-lg print:mx-auto print:max-w-[420px] print:shadow-none">
          {/* Charcoal Header */}
          <div className="bg-[#111827] px-6 py-6 text-center text-white">
            <div className="mb-2 flex items-center justify-center gap-2">
              <BrandLogo size={34} />
              <span className="text-xl font-extrabold tracking-tight">
                Food Direct
              </span>
            </div>
            <Badge className="bg-[#00A859] px-3 py-1 text-xs font-bold text-white hover:bg-[#00A859]">
              0% Commission &bull; Instant Counter Payout
            </Badge>
          </div>

          {/* Restaurant Identity */}
          <div className="px-6 pt-6 text-center">
            <p className="text-xs font-bold tracking-widest text-[#008F4C] uppercase">
              Authorized Counter QR Standee
            </p>
            <h1 className="mt-1.5 text-2xl font-extrabold leading-tight text-[#111827]">
              {qr.restaurant_name}
            </h1>
            <p className="mt-1 text-sm font-medium text-[#686B78]">
              {qr.area}, Vijayawada
            </p>
          </div>

          {/* QR Image */}
          <div className="flex justify-center px-6 py-6">
            <div className="rounded-2xl border-4 border-[#00A859] bg-white p-3">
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
          <div className="mx-6 mb-5 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] px-4 py-3.5 text-left">
            <div className="mb-2 flex items-center gap-1.5 text-xs font-bold text-[#111827] uppercase">
              <ShieldCheck className="size-4 text-[#00A859]" />
              <span>How Instant Settlement Works</span>
            </div>
            <ol className="space-y-1 text-xs leading-relaxed text-[#374151]">
              <li>1. Assigned Food Direct rider scans this QR at the counter.</li>
              <li>2. Server verifies HMAC signature &amp; 80m GPS proximity.</li>
              <li>3. Exact dine-in food subtotal settles instantly to your account.</li>
            </ol>
          </div>

          {/* Footer ID */}
          <div className="border-t border-[#EAECEF] bg-[#F4F5F7] px-6 py-3 text-center">
            <p className="font-mono text-[10px] text-[#686B78]">
              MID: {qr.restaurant_id}
            </p>
            <p className="mt-0.5 text-[10px] font-semibold text-[#111827]">
              Keep this standee at the billing counter &bull; Do not photocopy
            </p>
          </div>
        </article>
      )}
    </div>
  );
}
