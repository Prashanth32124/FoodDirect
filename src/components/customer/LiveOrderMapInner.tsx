"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Crosshair } from "lucide-react";
import { haversineDistanceMeters } from "@/lib/geo";

export interface LiveOrderMapProps {
  orderStatus: string;
  driverAssigned: boolean;
  driverArrivedAt?: string | null;
  restaurant: { name: string; lat: number; lng: number };
  customer: { address: string; lat: number; lng: number };
  driverLocation: {
    lat: number;
    lng: number;
    heading: number | null;
    updated_at: string | null;
    is_stale: boolean;
  } | null;
}

interface RouteState {
  distanceMeters: number;
  etaMinutes: number;
  coordinates: Array<[number, number]>;
}

const POST_PICKUP_STATUSES = new Set(["QR_SCANNED_PAID", "OUT_FOR_DELIVERY"]);
const CITY_SPEED_MPS = 22_000 / 3_600; // 22 km/h average city speed
const ROUTE_REFRESH_MIN_DISTANCE_M = 150;
const ROUTE_REFRESH_MIN_INTERVAL_MS = 45_000;

function formatEtaMins(mins: number): string {
  return mins === 1 ? "1 min" : `${mins} mins`;
}

function estimateLocalEta(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number
): { distanceMeters: number; etaMinutes: number } {
  const distanceMeters = Math.round(
    haversineDistanceMeters(fromLat, fromLng, toLat, toLng) * 1.25
  );
  const etaMinutes = Math.max(
    1,
    Math.ceil(distanceMeters / CITY_SPEED_MPS / 60)
  );
  return { distanceMeters, etaMinutes };
}

function isValidCoord(lat: unknown, lng: unknown): lat is number {
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

function createRestaurantIcon(): L.DivIcon {
  return L.divIcon({
    className: "",
    iconSize: [34, 34],
    iconAnchor: [17, 17],
    html: `<div style="width:34px;height:34px;border-radius:9999px;background:#111827;border:2.5px solid #FFFFFF;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(17,24,39,0.28);">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M3 9l1-5h16l1 5"/>
        <path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9"/>
        <path d="M9 20v-6h6v6"/>
      </svg>
    </div>`,
  });
}

function createCustomerIcon(): L.DivIcon {
  return L.divIcon({
    className: "",
    iconSize: [34, 34],
    iconAnchor: [17, 17],
    html: `<div style="width:34px;height:34px;border-radius:9999px;background:#00A859;border:2.5px solid #FFFFFF;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(0,168,89,0.34);">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M3 10.5L12 3l9 7.5"/>
        <path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5"/>
      </svg>
    </div>`,
  });
}

function createDriverIcon(heading: number | null): L.DivIcon {
  const hasHeading =
    typeof heading === "number" &&
    Number.isFinite(heading) &&
    heading >= 0 &&
    heading <= 360;
  const deg = hasHeading ? Math.round(heading) : 0;

  const innerSvg = hasHeading
    ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="#FFFFFF" style="transform:rotate(${deg}deg);transition:transform 0.4s ease;">
        <path d="M12 2L19 21L12 17L5 21L12 2Z"/>
      </svg>`
    : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="5.5" cy="17.5" r="3"/>
        <circle cx="18.5" cy="17.5" r="3"/>
        <path d="M15 6h-3l-2 6h6l2.5 5.5"/>
        <path d="M8.5 17.5L11 12H7.5L5.5 17.5"/>
      </svg>`;

  return L.divIcon({
    className: "",
    iconSize: [40, 40],
    iconAnchor: [20, 20],
    html: `<div style="position:relative;width:40px;height:40px;display:flex;align-items:center;justify-content:center;">
      <span class="fd-driver-pulse" style="position:absolute;inset:2px;border-radius:9999px;background:rgba(0,168,89,0.35);"></span>
      <div style="position:relative;width:32px;height:32px;border-radius:9999px;background:#00A859;border:2.5px solid #FFFFFF;display:flex;align-items:center;justify-content:center;box-shadow:0 3px 10px rgba(0,168,89,0.40);">
        ${innerSvg}
      </div>
    </div>`,
  });
}

export default function LiveOrderMapInner({
  orderStatus,
  driverAssigned,
  driverArrivedAt = null,
  restaurant,
  customer,
  driverLocation,
}: LiveOrderMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const restMarkerRef = useRef<L.Marker | null>(null);
  const custMarkerRef = useRef<L.Marker | null>(null);
  const driverMarkerRef = useRef<L.Marker | null>(null);
  const primaryLineRef = useRef<L.Polyline | null>(null);
  const secondaryLineRef = useRef<L.Polyline | null>(null);

  const animFrameRef = useRef<number | null>(null);
  const lastDriverPosRef = useRef<[number, number] | null>(null);
  const lastDriverHeadingRef = useRef<number | null>(null);
  const lastRouteStageRef = useRef<string | null>(null);
  const lastBoundsStageRef = useRef<string | null>(null);
  const lastRouteFromRef = useRef<[number, number] | null>(null);
  const lastRouteTargetKeyRef = useRef<string | null>(null);
  const lastRouteFetchedAtRef = useRef<number>(0);

  const [route, setRoute] = useState<RouteState | null>(null);
  const [liveEta, setLiveEta] = useState<{
    distanceMeters: number;
    etaMinutes: number;
  } | null>(null);

  const hasValidBaseCoords =
    isValidCoord(restaurant.lat, restaurant.lng) &&
    isValidCoord(customer.lat, customer.lng);
  const hasValidDriverCoords =
    driverLocation !== null &&
    isValidCoord(driverLocation.lat, driverLocation.lng);

  const isPostPickup = POST_PICKUP_STATUSES.has(orderStatus);
  const showDriverPin = Boolean(driverAssigned && hasValidDriverCoords);

  const fitActiveBounds = useCallback(() => {
    const map = mapRef.current;
    if (!map || !hasValidBaseCoords) return;

    const points: Array<[number, number]> = [
      [restaurant.lat, restaurant.lng],
      [customer.lat, customer.lng],
    ];
    if (showDriverPin && driverLocation && hasValidDriverCoords) {
      points.push([driverLocation.lat, driverLocation.lng]);
    }

    const bounds = L.latLngBounds(points);
    map.fitBounds(bounds, { padding: [36, 36], maxZoom: 16 });
  }, [
    hasValidBaseCoords,
    hasValidDriverCoords,
    restaurant.lat,
    restaurant.lng,
    customer.lat,
    customer.lng,
    showDriverPin,
    driverLocation,
  ]);

  // Initialize Leaflet map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current || !hasValidBaseCoords) return;

    const map = L.map(containerRef.current, {
      center: [restaurant.lat, restaurant.lng],
      zoom: 14,
      zoomControl: false,
      attributionControl: true,
    });

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      subdomains: "abc",
      maxZoom: 19,
    }).addTo(map);

    mapRef.current = map;

    return () => {
      if (animFrameRef.current !== null) {
        cancelAnimationFrame(animFrameRef.current);
      }
      map.remove();
      mapRef.current = null;
      restMarkerRef.current = null;
      custMarkerRef.current = null;
      driverMarkerRef.current = null;
      primaryLineRef.current = null;
      secondaryLineRef.current = null;
      lastDriverPosRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Update Restaurant & Customer markers
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !hasValidBaseCoords) return;

    if (!restMarkerRef.current) {
      restMarkerRef.current = L.marker([restaurant.lat, restaurant.lng], {
        icon: createRestaurantIcon(),
      })
        .bindTooltip(restaurant.name, { direction: "top", offset: [0, -14] })
        .addTo(map);
    } else {
      restMarkerRef.current.setLatLng([restaurant.lat, restaurant.lng]);
    }

    if (!custMarkerRef.current) {
      custMarkerRef.current = L.marker([customer.lat, customer.lng], {
        icon: createCustomerIcon(),
      })
        .bindTooltip("Delivery location", { direction: "top", offset: [0, -14] })
        .addTo(map);
    } else {
      custMarkerRef.current.setLatLng([customer.lat, customer.lng]);
    }
  }, [
    hasValidBaseCoords,
    restaurant.lat,
    restaurant.lng,
    restaurant.name,
    customer.lat,
    customer.lng,
  ]);

  // Smoothly animate Driver marker over 1s when coordinates update
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!showDriverPin || !driverLocation) {
      if (driverMarkerRef.current) {
        driverMarkerRef.current.remove();
        driverMarkerRef.current = null;
      }
      lastDriverPosRef.current = null;
      return;
    }

    const targetLat = driverLocation.lat;
    const targetLng = driverLocation.lng;
    const targetHeading = driverLocation.heading ?? null;

    if (!driverMarkerRef.current) {
      driverMarkerRef.current = L.marker([targetLat, targetLng], {
        icon: createDriverIcon(targetHeading),
        zIndexOffset: 500,
      })
        .bindTooltip("Delivery Partner", { direction: "top", offset: [0, -16] })
        .addTo(map);
      lastDriverPosRef.current = [targetLat, targetLng];
      lastDriverHeadingRef.current = targetHeading;
      return;
    }

    const prevHeading = lastDriverHeadingRef.current;
    const headingChanged =
      (prevHeading === null) !== (targetHeading === null) ||
      (prevHeading !== null &&
        targetHeading !== null &&
        Math.abs(prevHeading - targetHeading) >= 10);
    if (headingChanged) {
      driverMarkerRef.current.setIcon(createDriverIcon(targetHeading));
      lastDriverHeadingRef.current = targetHeading;
    }

    const start = lastDriverPosRef.current ?? [targetLat, targetLng];
    const startLat = start[0];
    const startLng = start[1];

    if (
      Math.abs(startLat - targetLat) < 0.00001 &&
      Math.abs(startLng - targetLng) < 0.00001
    ) {
      return;
    }

    if (animFrameRef.current !== null) {
      cancelAnimationFrame(animFrameRef.current);
    }

    const durationMs = 1000;
    const startTime = performance.now();

    const step = (now: number) => {
      const t = Math.min(1, (now - startTime) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      const curLat = startLat + (targetLat - startLat) * eased;
      const curLng = startLng + (targetLng - startLng) * eased;
      driverMarkerRef.current?.setLatLng([curLat, curLng]);
      lastDriverPosRef.current = [curLat, curLng];

      if (t < 1) {
        animFrameRef.current = requestAnimationFrame(step);
      } else {
        animFrameRef.current = null;
      }
    };

    animFrameRef.current = requestAnimationFrame(step);
  }, [showDriverPin, driverLocation]);

  // Fetch OSRM route polyline only on stage change OR (>150m AND >=45s elapsed).
  // Between refreshes, update remaining distance & ETA locally using zero-cost Haversine.
  useEffect(() => {
    if (!hasValidBaseCoords) return;

    let fromLat: number;
    let fromLng: number;
    let toLat: number;
    let toLng: number;
    let stageKey: string;

    if (showDriverPin && driverLocation) {
      fromLat = driverLocation.lat;
      fromLng = driverLocation.lng;
      if (isPostPickup) {
        toLat = customer.lat;
        toLng = customer.lng;
        stageKey = "driver-to-customer";
      } else {
        toLat = restaurant.lat;
        toLng = restaurant.lng;
        stageKey = "driver-to-restaurant";
      }
    } else {
      fromLat = restaurant.lat;
      fromLng = restaurant.lng;
      toLat = customer.lat;
      toLng = customer.lng;
      stageKey = "restaurant-to-customer";
    }

    // Zero-cost local ETA update on every GPS tick
    setLiveEta(estimateLocalEta(fromLat, fromLng, toLat, toLng));

    const lastFrom = lastRouteFromRef.current;
    const targetKey = `${toLat},${toLng}`;
    const stageChanged =
      lastRouteStageRef.current !== stageKey ||
      lastRouteTargetKeyRef.current !== targetKey;
    const movedMeters = lastFrom
      ? haversineDistanceMeters(lastFrom[0], lastFrom[1], fromLat, fromLng)
      : Infinity;
    const elapsedMs = Date.now() - lastRouteFetchedAtRef.current;
    const shouldRefetchForDeviation =
      movedMeters > ROUTE_REFRESH_MIN_DISTANCE_M &&
      elapsedMs >= ROUTE_REFRESH_MIN_INTERVAL_MS;

    if (!stageChanged && !shouldRefetchForDeviation) {
      return;
    }

    lastRouteStageRef.current = stageKey;
    lastRouteFromRef.current = [fromLat, fromLng];
    lastRouteTargetKeyRef.current = targetKey;
    lastRouteFetchedAtRef.current = Date.now();

    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(
          `/api/routing/directions?fromLat=${encodeURIComponent(
            String(fromLat)
          )}&fromLng=${encodeURIComponent(
            String(fromLng)
          )}&toLat=${encodeURIComponent(
            String(toLat)
          )}&toLng=${encodeURIComponent(String(toLng))}`,
          { cache: "no-store" }
        );
        if (!res.ok || cancelled) return;
        const json = (await res.json()) as {
          distance_meters: number;
          eta_minutes: number;
          coordinates: Array<[number, number]>;
        };
        if (cancelled) return;
        setRoute({
          distanceMeters: json.distance_meters,
          etaMinutes: json.eta_minutes,
          coordinates: json.coordinates,
        });
        setLiveEta({
          distanceMeters: json.distance_meters,
          etaMinutes: json.eta_minutes,
        });
      } catch {
        // Leave previous route and local Haversine ETA visible on transient error
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    hasValidBaseCoords,
    showDriverPin,
    driverLocation,
    isPostPickup,
    restaurant.lat,
    restaurant.lng,
    customer.lat,
    customer.lng,
  ]);

  // Draw route polylines
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (primaryLineRef.current) {
      primaryLineRef.current.remove();
      primaryLineRef.current = null;
    }
    if (secondaryLineRef.current) {
      secondaryLineRef.current.remove();
      secondaryLineRef.current = null;
    }

    if (showDriverPin && driverLocation) {
      const coords =
        route && route.coordinates.length >= 2
          ? route.coordinates
          : ([
              [driverLocation.lat, driverLocation.lng],
              isPostPickup
                ? [customer.lat, customer.lng]
                : [restaurant.lat, restaurant.lng],
            ] as Array<[number, number]>);

      primaryLineRef.current = L.polyline(coords, {
        color: "#00A859",
        weight: 4,
        opacity: 0.92,
      }).addTo(map);

      if (!isPostPickup) {
        secondaryLineRef.current = L.polyline(
          [
            [restaurant.lat, restaurant.lng],
            [customer.lat, customer.lng],
          ],
          {
            color: "#686B78",
            weight: 2.5,
            opacity: 0.6,
            dashArray: "6 8",
          }
        ).addTo(map);
      }
    } else {
      secondaryLineRef.current = L.polyline(
        [
          [restaurant.lat, restaurant.lng],
          [customer.lat, customer.lng],
        ],
        {
          color: "#686B78",
          weight: 2.5,
          opacity: 0.55,
          dashArray: "6 8",
        }
      ).addTo(map);
    }
  }, [
    showDriverPin,
    driverLocation,
    isPostPickup,
    route,
    restaurant.lat,
    restaurant.lng,
    customer.lat,
    customer.lng,
  ]);

  // Auto-fit bounds only on initial mount or stage transitions (preserve user panning)
  useEffect(() => {
    if (!hasValidBaseCoords) return;
    const stageKey = !driverAssigned
      ? "unassigned"
      : isPostPickup
        ? "post"
        : showDriverPin
          ? "pre-gps"
          : "pre-wait";

    if (lastBoundsStageRef.current === stageKey) return;
    lastBoundsStageRef.current = stageKey;
    fitActiveBounds();
  }, [hasValidBaseCoords, driverAssigned, isPostPickup, showDriverPin, fitActiveBounds]);

  // Build crisp floating ETA pill text using zero-cost local ETA between OSRM refreshes
  const activeEta = liveEta ?? route;
  let pillText = "Preparing your order";
  if (driverArrivedAt && orderStatus === "OUT_FOR_DELIVERY") {
    pillText = "Rider has arrived at your doorstep!";
  } else if (driverAssigned && !driverLocation) {
    pillText = "Waiting for driver GPS...";
  } else if (driverAssigned && driverLocation) {
    const kmLabel = activeEta
      ? activeEta.distanceMeters < 100
        ? "< 0.1 km"
        : `${(activeEta.distanceMeters / 1000).toFixed(1)} km`
      : null;
    if (orderStatus === "DRIVER_AT_RESTAURANT") {
      pillText = "Partner at restaurant";
    } else if (isPostPickup) {
      pillText = activeEta
        ? `Arriving in ${formatEtaMins(activeEta.etaMinutes)} • ${kmLabel}`
        : "Out for delivery";
    } else {
      pillText = activeEta
        ? `Partner heading to restaurant • ${formatEtaMins(activeEta.etaMinutes)}`
        : "Partner heading to restaurant";
    }
  }

  if (!hasValidBaseCoords) {
    return (
      <div className="flex h-[200px] w-full items-center justify-center rounded-2xl border border-[#EAECEF] bg-[#F4F5F7] px-4 text-center text-[12px] font-semibold text-[#686B78]">
        Live map temporarily unavailable for this order&apos;s coordinates.
      </div>
    );
  }

  return (
    <div className="relative h-[260px] w-full overflow-hidden rounded-2xl border border-[#EAECEF] bg-[#F4F5F7] md:h-[320px]">
      <div ref={containerRef} className="h-full w-full" />

      {/* Top-Left Floating ETA Pill */}
      <div className="pointer-events-none absolute left-3 top-3 z-[400] max-w-[calc(100%-5rem)]">
        <div className="inline-flex items-center gap-1.5 rounded-full border border-[#EAECEF] bg-white/95 px-3 py-1.5 text-[12px] font-bold text-[#111827] tabular-nums shadow-sm">
          <span
            className={`size-2 shrink-0 rounded-full ${
              driverLocation && !driverLocation.is_stale
                ? "bg-[#00A859]"
                : "bg-[#686B78]"
            }`}
          />
          <span className="truncate">{pillText}</span>
          {driverLocation?.is_stale && (
            <span className="shrink-0 text-[10px] font-semibold text-[#686B78]">
              • Updating
            </span>
          )}
        </div>
      </div>

      {/* Bottom-Right Recenter Button */}
      <button
        type="button"
        onClick={fitActiveBounds}
        aria-label="Recenter map"
        className="absolute bottom-3 right-3 z-[400] inline-flex items-center gap-1 rounded-full border border-[#EAECEF] bg-white px-3 py-1.5 text-[11px] font-bold text-[#111827] shadow-sm hover:bg-[#F4F5F7]"
      >
        <Crosshair className="size-3.5 text-[#00A859]" />
        <span>Recenter</span>
      </button>
    </div>
  );
}
