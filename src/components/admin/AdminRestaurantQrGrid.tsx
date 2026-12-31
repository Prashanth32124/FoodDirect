"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Download, Loader2, Printer, QrCode, RefreshCw } from "lucide-react";
import { ConfirmActionModal } from "@/components/admin/ConfirmActionModal";

interface RestaurantQrSummary {
  restaurant_id: string;
  short_id: string;
  restaurant_name: string;
  area: string;
  pickup_qr_token: string;
  pickup_qr_version: number;
  pickup_qr_data_url: string;
}

export function AdminRestaurantQrGrid({
  restaurants,
}: {
  restaurants: Array<{ id: string; name: string; area: string; qr_token_version?: number }>;
}) {
  const [cards, setCards] = useState<Record<string, RestaurantQrSummary>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rotateTarget, setRotateTarget] = useState<RestaurantQrSummary | null>(null);
  const [rotating, setRotating] = useState(false);

  const loadAll = useCallback(async () => {
    if (restaurants.length === 0) return;
    setLoading(true);
    setError(null);
    try {
      const results = await Promise.all(
        restaurants.map(async (r) => {
          const res = await fetch(`/api/admin/restaurants/${r.id}/qr`, {
            cache: "no-store",
          });
          if (!res.ok) return null;
          return (await res.json()) as RestaurantQrSummary;
        })
      );
      const next: Record<string, RestaurantQrSummary> = {};
      for (const item of results) {
        if (item) next[item.restaurant_id] = item;
      }
      setCards(next);
    } catch {
      setError("Could not load restaurant pickup QR cards.");
    } finally {
      setLoading(false);
    }
  }, [restaurants]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  function handleDownloadPng(card: RestaurantQrSummary) {
    const slug = card.restaurant_name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const a = document.createElement("a");
    a.href = card.pickup_qr_data_url;
    a.download = `food-direct-pickup-qr-${slug || card.short_id}-v${card.pickup_qr_version}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function confirmRotate() {
    if (!rotateTarget) return;
    setRotating(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/admin/restaurants/${rotateTarget.restaurant_id}/qr`,
        { method: "POST" }
      );
      const json = (await res.json()) as RestaurantQrSummary & { error?: string };
      if (!res.ok) {
        setError(json.error ?? "Failed to rotate QR.");
        return;
      }
      setCards((prev) => ({
        ...prev,
        [rotateTarget.restaurant_id]: json,
      }));
      setRotateTarget(null);
    } catch {
      setError("Network error while rotating QR.");
    } finally {
      setRotating(false);
    }
  }

  return (
    <section
      id="restaurant-qr-stickers"
      className="space-y-4 rounded-2xl border border-[#EAECEF] bg-white p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="flex size-8 items-center justify-center rounded-xl bg-[#00A859]/10 text-[#00A859]">
            <QrCode className="size-4" />
          </div>
          <div>
            <h2 className="text-base font-extrabold text-[#111827]">
              Unique Restaurant Pickup QR Stickers ({restaurants.length})
            </h2>
            <p className="text-xs text-[#686B78]">
              Rotating one restaurant&apos;s sticker only invalidates that kitchen&apos;s old QR.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          disabled={loading}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#EAECEF] bg-white px-3 text-xs font-bold text-[#111827] hover:bg-[#F4F5F7] disabled:opacity-60"
        >
          {loading ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <RefreshCw className="size-3.5" />
          )}
          Refresh QRs
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-3 py-2 text-xs font-semibold text-[#D32F2F]">
          {error}
        </div>
      )}

      {loading && Object.keys(cards).length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-10 text-xs text-[#686B78]">
          <Loader2 className="size-4 animate-spin text-[#00A859]" />
          Generating signed pickup QRs...
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {restaurants.map((rest) => {
            const card = cards[rest.id];
            return (
              <div
                key={rest.id}
                className="flex flex-col justify-between rounded-2xl border border-[#EAECEF] bg-[#F9FAFB] p-4"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-extrabold text-[#111827]">
                        {rest.name}
                      </p>
                      <p className="text-[11px] font-medium text-[#686B78]">
                        {rest.area} &bull; ID:{" "}
                        <span className="font-mono font-bold text-[#111827]">
                          {card?.short_id ?? rest.id.replace(/-/g, "").slice(0, 8).toUpperCase()}
                        </span>
                      </p>
                    </div>
                    <span className="shrink-0 rounded-full bg-[#00A859]/10 px-2 py-0.5 text-[11px] font-extrabold text-[#008F4C]">
                      v{card?.pickup_qr_version ?? rest.qr_token_version ?? 1}
                    </span>
                  </div>

                  {card?.pickup_qr_data_url ? (
                    <div className="flex flex-col items-center rounded-xl border-2 border-[#00A859] bg-white p-3">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={card.pickup_qr_data_url}
                        alt={`Driver Pickup Verification QR for ${rest.name}`}
                        className="size-36 object-contain"
                      />
                      <p className="mt-2 text-center text-[10px] font-bold text-[#008F4C]">
                        Driver Pickup Verification QR — Unique to {rest.name}
                      </p>
                    </div>
                  ) : (
                    <div className="flex h-40 items-center justify-center rounded-xl border border-dashed border-[#D1D5DB] bg-white text-xs text-[#686B78]">
                      QR unavailable
                    </div>
                  )}
                </div>

                <div className="mt-3 flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={!card}
                    onClick={() => card && handleDownloadPng(card)}
                    className="inline-flex h-8 flex-1 items-center justify-center gap-1 rounded-lg border border-[#EAECEF] bg-white px-2 text-[11px] font-bold text-[#111827] hover:bg-[#F4F5F7] disabled:opacity-50"
                  >
                    <Download className="size-3" />
                    Download PNG
                  </button>
                  <Link
                    href={`/admin/restaurants/${rest.id}/qr`}
                    className="inline-flex h-8 flex-1 items-center justify-center gap-1 rounded-lg bg-[#00A859] px-2 text-[11px] font-bold text-white hover:bg-[#008F4C]"
                  >
                    <Printer className="size-3" />
                    Print Sticker
                  </Link>
                  <button
                    type="button"
                    disabled={!card}
                    onClick={() => card && setRotateTarget(card)}
                    className="inline-flex h-8 w-full items-center justify-center gap-1 rounded-lg border border-[#D32F2F]/30 bg-white px-2 text-[11px] font-bold text-[#D32F2F] hover:bg-[#D32F2F]/5 disabled:opacity-50"
                  >
                    <RefreshCw className="size-3" />
                    Rotate QR (v{(card?.pickup_qr_version ?? 1) + 1})
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {rotateTarget && (
        <ConfirmActionModal
          open={Boolean(rotateTarget)}
          title={`Rotate QR for ${rotateTarget.restaurant_name}?`}
          description={`This immediately invalidates v${rotateTarget.pickup_qr_version} and issues v${rotateTarget.pickup_qr_version + 1} ONLY for ${rotateTarget.restaurant_name}. Other restaurants' printed stickers remain valid.`}
          confirmLabel={rotating ? "Rotating..." : "Rotate QR"}
          tone="danger"
          submitting={rotating}
          onConfirm={() => void confirmRotate()}
          onCancel={() => !rotating && setRotateTarget(null)}
        />
      )}
    </section>
  );
}
