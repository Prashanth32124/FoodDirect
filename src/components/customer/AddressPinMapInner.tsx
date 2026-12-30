"use client";

import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { AlertTriangle, MapPin } from "lucide-react";
import {
  COARSE_GPS_ACCURACY_METERS,
  type LocationSource,
} from "@/lib/delivery-address";

export interface AddressPinMapProps {
  lat: number;
  lng: number;
  accuracyM?: number | null;
  locationSource: LocationSource;
  onPinChange: (lat: number, lng: number) => void;
  heightClassName?: string;
}

function createPinIcon(): L.DivIcon {
  return L.divIcon({
    className: "",
    iconSize: [34, 42],
    iconAnchor: [17, 40],
    html: `<div style="display:flex;flex-direction:column;align-items:center;">
      <div style="width:30px;height:30px;border-radius:9999px;background:#00A859;border:3px solid #FFFFFF;display:flex;align-items:center;justify-content:center;box-shadow:0 3px 10px rgba(0,168,89,0.45);">
        <div style="width:8px;height:8px;border-radius:9999px;background:#FFFFFF;"></div>
      </div>
      <div style="width:3px;height:10px;background:#111827;border-radius:2px;margin-top:-1px;"></div>
    </div>`,
  });
}

export default function AddressPinMapInner({
  lat,
  lng,
  accuracyM = null,
  locationSource,
  onPinChange,
  heightClassName = "h-[200px]",
}: AddressPinMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const programmaticMoveRef = useRef(false);
  const onPinChangeRef = useRef(onPinChange);
  onPinChangeRef.current = onPinChange;

  const isCoarseGps =
    locationSource === "GPS" &&
    typeof accuracyM === "number" &&
    Number.isFinite(accuracyM) &&
    accuracyM > COARSE_GPS_ACCURACY_METERS;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [lat, lng],
      zoom: 17,
      zoomControl: true,
      attributionControl: true,
    });

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      subdomains: "abc",
      maxZoom: 19,
    }).addTo(map);

    const marker = L.marker([lat, lng], {
      draggable: true,
      icon: createPinIcon(),
    }).addTo(map);

    marker.on("dragend", () => {
      if (programmaticMoveRef.current) return;
      const pos = marker.getLatLng();
      onPinChangeRef.current(pos.lat, pos.lng);
    });

    map.on("click", (ev: L.LeafletMouseEvent) => {
      marker.setLatLng(ev.latlng);
      onPinChangeRef.current(ev.latlng.lat, ev.latlng.lng);
    });

    mapRef.current = map;
    markerRef.current = marker;

    const resizeTimer = window.setTimeout(() => {
      map.invalidateSize();
    }, 120);

    return () => {
      window.clearTimeout(resizeTimer);
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const marker = markerRef.current;
    if (!map || !marker) return;

    const current = marker.getLatLng();
    if (
      Math.abs(current.lat - lat) > 0.00001 ||
      Math.abs(current.lng - lng) > 0.00001
    ) {
      programmaticMoveRef.current = true;
      marker.setLatLng([lat, lng]);
      map.setView([lat, lng], Math.max(map.getZoom(), 17), { animate: true });
      window.setTimeout(() => {
        programmaticMoveRef.current = false;
      }, 0);
    }
  }, [lat, lng]);

  return (
    <div className="space-y-2">
      <div
        className={`relative w-full overflow-hidden rounded-xl border border-[#EAECEF] bg-[#F4F5F7] ${heightClassName}`}
      >
        <div ref={containerRef} className="h-full w-full" />
        <div className="pointer-events-none absolute right-2 top-2 z-[400]">
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10px] font-bold shadow-sm ${
              isCoarseGps
                ? "border-amber-300 bg-amber-50 text-amber-900"
                : "border-[#EAECEF] bg-white/95 text-[#111827]"
            }`}
          >
            <MapPin className="size-3 text-[#00A859]" />
            {locationSource === "GPS" &&
            typeof accuracyM === "number" &&
            Number.isFinite(accuracyM)
              ? `GPS ±${Math.round(accuracyM)}m`
              : "Pinned on map"}
          </span>
        </div>
      </div>

      <p className="text-[11px] font-medium text-[#686B78]">
        Drag the green pin or tap the map to place it at your exact building
        gate.
      </p>

      {isCoarseGps && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-900">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-700" />
          <span>
            GPS signal is approximate (±{Math.round(accuracyM!)}m). Please drag
            the pin to your exact building gate before ordering.
          </span>
        </div>
      )}
    </div>
  );
}
