"use client";

import { ArrowRight, BellRing, Phone } from "lucide-react";
import { haversineDistanceMeters } from "@/lib/geo";
import { sanitizeTelHref } from "@/lib/orders/privacy";

export interface BannerOrderData {
  id: string;
  order_code: string;
  status: string;
  delivery_lat?: number | null;
  delivery_lng?: number | null;
  distance_meters?: number | null;
  delivery_otp?: string | null;
  driver_id?: string | null;
  driver_arrived_at?: string | null;
  driver_name?: string | null;
  driver_phone?: string | null;
  restaurant: {
    id: string;
    name: string;
    area: string;
    lat?: number;
    lng?: number;
  } | null;
}

export interface BannerDriverLocation {
  lat: number;
  lng: number;
  heading: number | null;
  updated_at: string | null;
  is_stale: boolean;
}

interface ActiveOrderStickyBannerProps {
  order: BannerOrderData;
  driverLocation: BannerDriverLocation | null;
  isArrivalHighlighted?: boolean;
  onTrack: () => void;
}

const CITY_SPEED_MPS = 22_000 / 3_600; // 22 km/h average city speed

function getStageMeta(status: string): { label: string; progressPct: number } {
  switch (status) {
    case "PAID_ESCROW":
      return { label: "Order paid — awaiting kitchen confirmation", progressPct: 18 };
    case "CONFIRMED":
      return { label: "Kitchen confirmed — preparing your food", progressPct: 36 };
    case "DRIVER_ASSIGNED":
      return { label: "Rider assigned — heading to restaurant", progressPct: 54 };
    case "DRIVER_AT_RESTAURANT":
      return { label: "Rider arrived at restaurant", progressPct: 68 };
    case "QR_SCANNED_PAID":
      return { label: "Bill settled at counter — picking up", progressPct: 78 };
    case "OUT_FOR_DELIVERY":
      return { label: "Out for delivery", progressPct: 88 };
    default:
      return { label: "Live order update", progressPct: 50 };
  }
}

function formatDistanceAndEta(
  order: BannerOrderData,
  driverLocation: BannerDriverLocation | null
): string | null {
  const isPostPickup =
    order.status === "QR_SCANNED_PAID" || order.status === "OUT_FOR_DELIVERY";

  let fromLat: number | null = null;
  let fromLng: number | null = null;
  let toLat: number | null = null;
  let toLng: number | null = null;

  if (driverLocation && order.driver_id) {
    fromLat = driverLocation.lat;
    fromLng = driverLocation.lng;
    if (
      isPostPickup &&
      typeof order.delivery_lat === "number" &&
      typeof order.delivery_lng === "number"
    ) {
      toLat = order.delivery_lat;
      toLng = order.delivery_lng;
    } else if (
      !isPostPickup &&
      typeof order.restaurant?.lat === "number" &&
      typeof order.restaurant?.lng === "number"
    ) {
      toLat = order.restaurant.lat;
      toLng = order.restaurant.lng;
    }
  } else if (
    typeof order.restaurant?.lat === "number" &&
    typeof order.restaurant?.lng === "number" &&
    typeof order.delivery_lat === "number" &&
    typeof order.delivery_lng === "number"
  ) {
    fromLat = order.restaurant.lat;
    fromLng = order.restaurant.lng;
    toLat = order.delivery_lat;
    toLng = order.delivery_lng;
  }

  let distanceMeters: number | null = null;
  if (
    fromLat !== null &&
    fromLng !== null &&
    toLat !== null &&
    toLng !== null
  ) {
    distanceMeters = Math.round(
      haversineDistanceMeters(fromLat, fromLng, toLat, toLng) * 1.25
    );
  } else if (typeof order.distance_meters === "number" && order.distance_meters > 0) {
    distanceMeters = Math.round(order.distance_meters);
  }

  if (distanceMeters === null) return null;

  const etaMins = Math.max(1, Math.ceil(distanceMeters / CITY_SPEED_MPS / 60));
  const distLabel =
    distanceMeters < 100
      ? "< 0.1 km"
      : `${(distanceMeters / 1000).toFixed(1)} km`;
  const etaLabel = etaMins === 1 ? "1 min" : `${etaMins} mins`;

  return `${etaLabel} • ${distLabel}`;
}

export function ActiveOrderStickyBanner({
  order,
  driverLocation,
  isArrivalHighlighted = false,
  onTrack,
}: ActiveOrderStickyBannerProps) {
  const hasArrived = Boolean(order.driver_arrived_at);
  const telHref = sanitizeTelHref(order.driver_phone);
  const stageMeta = getStageMeta(order.status);
  const etaText = formatDistanceAndEta(order, driverLocation);

  if (hasArrived) {
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={onTrack}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onTrack();
          }
        }}
        className={`relative cursor-pointer overflow-hidden border-t border-white/15 bg-[#00A859] text-white transition-all ${
          isArrivalHighlighted ? "ring-2 ring-inset ring-white/80" : ""
        }`}
      >
        <div className="mx-auto flex w-full max-w-md flex-wrap items-center justify-between gap-2 px-4 py-2.5 md:max-w-5xl">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-white/20">
              <BellRing className="size-4 animate-bounce text-white" />
            </span>
            <div className="min-w-0">
              <p className="truncate text-[13px] font-extrabold tracking-tight text-white">
                Rider has arrived!
                {order.delivery_otp ? (
                  <span className="ml-1.5 rounded bg-white/20 px-1.5 py-0.5 font-mono text-[12px] font-black tabular-nums">
                    • OTP: {order.delivery_otp}
                  </span>
                ) : null}
              </p>
              <p className="truncate text-[11px] font-semibold text-white/90">
                {order.driver_name ? `${order.driver_name} • ` : ""}
                {order.restaurant?.name ?? order.order_code}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {telHref && (
              <a
                href={telHref}
                onClick={(e) => e.stopPropagation()}
                className="inline-flex h-8 items-center gap-1 rounded-full bg-white px-3 text-[11px] font-extrabold text-[#008F4C] shadow-sm transition-transform hover:scale-[1.02]"
              >
                <Phone className="size-3.5" />
                <span>Call Rider</span>
              </a>
            )}
            <span className="inline-flex h-8 items-center gap-1 rounded-full border border-white/40 bg-white/15 px-3 text-[11px] font-extrabold text-white">
              <span>Track</span>
              <ArrowRight className="size-3" />
            </span>
          </div>
        </div>
        <div className="h-1 w-full bg-white/25">
          <div className="h-full w-full bg-white transition-all duration-500" />
        </div>
      </div>
    );
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onTrack}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onTrack();
        }
      }}
      className="relative cursor-pointer overflow-hidden border-t border-white/10 bg-[#111827] text-white transition-colors hover:bg-[#1F2937]"
    >
      <div className="mx-auto flex w-full max-w-md items-center justify-between gap-3 px-4 py-2 md:max-w-5xl">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="relative flex size-2.5 shrink-0">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-[#00A859] opacity-75" />
            <span className="relative inline-flex size-2.5 rounded-full bg-[#00A859]" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-[12px] font-extrabold tracking-tight text-white">
              {stageMeta.label}
              {etaText && (
                <span className="ml-1.5 font-semibold text-[#6EE7B7] tabular-nums">
                  • {etaText}
                </span>
              )}
            </p>
            <p className="truncate text-[11px] font-medium text-white/70">
              {order.restaurant?.name ?? "Food Direct"} •{" "}
              <span className="font-mono">{order.order_code}</span>
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {telHref && (
            <a
              href={telHref}
              onClick={(e) => e.stopPropagation()}
              aria-label="Call Rider"
              className="inline-flex h-7 items-center gap-1 rounded-full bg-white/15 px-2.5 text-[11px] font-bold text-white hover:bg-white/25"
            >
              <Phone className="size-3" />
              <span className="hidden sm:inline">Call</span>
            </a>
          )}
          <span className="inline-flex h-7 items-center gap-1 rounded-full bg-[#00A859] px-2.5 text-[11px] font-extrabold text-white">
            <span>Track</span>
            <ArrowRight className="size-3" />
          </span>
        </div>
      </div>

      {/* Forward-moving progress bar */}
      <div className="h-1 w-full bg-white/15">
        <div
          className="h-full bg-[#00A859] transition-all duration-700 ease-out"
          style={{ width: `${stageMeta.progressPct}%` }}
        />
      </div>
    </div>
  );
}
