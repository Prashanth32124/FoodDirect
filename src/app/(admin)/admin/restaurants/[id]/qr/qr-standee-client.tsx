"use client";

import { useCallback, useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowLeft, Download, Loader2, Printer, RefreshCw, ShieldCheck } from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getPreScanSettlementCopy } from "@/lib/settlement-display";

interface QrResponse {
  restaurant_id: string;
  short_id?: string;
  restaurant_name: string;
  area: string;
  settlement_mode?: string | null;
  has_payu_child_merchant_key?: boolean | null;
  payout_upi_id?: string | null;
  payout_bank_last4?: string | null;
  payout_ifsc?: string | null;
  qr_payload: string;
  qr_data_url: string;
  pickup_qr_token?: string;
  pickup_qr_version?: number;
  pickup_qr_data_url?: string;
}

export function QrStandeeClient({ restaurantId }: { restaurantId: string }) {
  const [qr, setQr] = useState<QrResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [rotating, setRotating] = useState(false);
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
    anchor.href = qr.pickup_qr_data_url ?? qr.qr_data_url;
    anchor.download = `food-direct-pickup-qr-${safeSlug || qr.restaurant_id}-v${qr.pickup_qr_version ?? 1}.png`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }

  async function handleRotateQr() {
    if (!qr || rotating) return;
    setRotating(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/restaurants/${restaurantId}/qr`, {
        method: "POST",
      });
      const data = (await res.json()) as QrResponse & { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to rotate pickup QR.");
        return;
      }
      setQr(data);
    } catch {
      setError("Network error rotating pickup QR.");
    } finally {
      setRotating(false);
    }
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
              variant="outline"
              size="sm"
              disabled={rotating}
              onClick={() => void handleRotateQr()}
              className="gap-1.5 rounded-xl border-[#D32F2F]/30 bg-white font-bold text-[#D32F2F]"
            >
              <RefreshCw className={`size-4 ${rotating ? "animate-spin" : ""}`} />
              <span>Rotate QR</span>
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => window.print()}
              className="gap-1.5 rounded-xl bg-[#00A859] font-bold text-white hover:bg-[#008F4C]"
            >
              <Printer className="size-4" />
              <span>Print Sticker</span>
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
              {getPreScanSettlementCopy(qr).standeeBadge}
            </Badge>
          </div>

          {/* Restaurant Identity */}
          <div className="px-6 pt-6 text-center">
            <p className="text-xs font-bold tracking-widest text-[#008F4C] uppercase">
              Driver Pickup Verification QR &bull; v{qr.pickup_qr_version ?? 1}
            </p>
            <h1 className="mt-1.5 text-2xl font-extrabold leading-tight text-[#111827]">
              {qr.restaurant_name}
            </h1>
            <p className="mt-1 text-sm font-medium text-[#686B78]">
              {qr.area}, Vijayawada &bull; ID: {qr.short_id ?? qr.restaurant_id.slice(0, 8).toUpperCase()}
            </p>
          </div>

          {/* QR Image */}
          <div className="flex flex-col items-center px-6 py-6">
            <div className="rounded-2xl border-4 border-[#00A859] bg-white p-3">
              <Image
                src={qr.pickup_qr_data_url ?? qr.qr_data_url}
                alt={`Driver Pickup Verification QR — Unique to ${qr.restaurant_name}`}
                width={260}
                height={260}
                unoptimized
                className="block size-[260px]"
              />
            </div>
            <p className="mt-3 text-center text-xs font-extrabold text-[#008F4C]">
              Driver Pickup Verification QR — Unique to {qr.restaurant_name}
            </p>
          </div>

          {/* Cashier / Driver Instructions */}
          <div className="mx-6 mb-5 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] px-4 py-3.5 text-left">
            <div className="mb-2 flex items-center gap-1.5 text-xs font-bold text-[#111827] uppercase">
              <ShieldCheck className="size-4 text-[#00A859]" />
              <span>{getPreScanSettlementCopy(qr).standeeHeading}</span>
            </div>
            <ol className="space-y-1 text-xs leading-relaxed text-[#374151]">
              <li>1. Assigned Food Direct rider scans this QR at the counter.</li>
              <li>2. Server verifies HMAC signature &amp; 80m GPS proximity.</li>
              <li>3. {getPreScanSettlementCopy(qr).standeeStep3}</li>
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
