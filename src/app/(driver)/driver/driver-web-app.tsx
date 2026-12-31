"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  BellRing,
  Bike,
  Camera,
  CheckCircle2,
  ExternalLink,
  Headphones,
  Lock,
  LogOut,
  MapPin,
  Navigation,
  Phone,
  QrCode,
  RefreshCw,
  ShoppingBag,
  X,
} from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";
import { PartnerVerificationGate } from "@/components/PartnerVerificationGate";
import type { AdminRole, PartnerApprovalStatus } from "@/types/database";
import {
  LiveCameraCapture,
  type CapturedPhotoPayload,
} from "@/components/LiveCameraCapture";
import { WithdrawalRequestsPanel } from "@/components/wallet/WithdrawalRequestsPanel";
import { getCurrentPositionWithFallback } from "@/lib/browser-geo";
import {
  buildGoogleMapsTwoWheelerUrl,
  formatAccuracyBadge,
  hasStructuredAddress,
  isNullIsland,
  type LocationSource,
} from "@/lib/delivery-address";
import { haversineDistanceMeters } from "@/lib/geo";
import { formatINR } from "@/lib/money";
import {
  computeDriverJobMetrics,
  DEFAULT_DRIVER_ACCEPT_RADIUS_KM,
  DEFAULT_DRIVER_PREVIEW_RADIUS_KM,
  DEFAULT_ROAD_DISTANCE_FACTOR,
} from "@/lib/orders/driver-dispatch";
import { sanitizeTelHref } from "@/lib/orders/privacy";
import {
  formatSignedLedgerPaise,
  shouldGoOfflineAfterDelivery,
} from "@/lib/partner-helpers";
import { createClient as createSupabaseBrowserClient } from "@/lib/supabase/client";
import {
  ESCALATION_DESK_PHONE,
  ESCALATION_DESK_TEL,
} from "@/lib/support-constants";
import {
  playChimeBeep,
  requestBrowserNotificationPermission,
  sendBrowserNotification,
} from "@/lib/web-alert";

interface MeState {
  user: {
    id: string;
    phone: string;
    email?: string | null;
    full_name: string | null;
    role: string;
    driver_status?: PartnerApprovalStatus;
    driver_rejection_reason?: string | null;
    merchant_status?: PartnerApprovalStatus;
    merchant_rejection_reason?: string | null;
    admin_role?: AdminRole | null;
  };
}

interface DriverOrder {
  id: string;
  order_code: string;
  status: string;
  delivery_address: string;
  delivery_lat: number;
  delivery_lng: number;
  house_flat_no?: string | null;
  building_street?: string | null;
  landmark?: string | null;
  area_locality?: string | null;
  city?: string | null;
  pincode?: string | null;
  delivery_accuracy_m?: number | null;
  location_source?: LocationSource | null;
  distance_meters: number;
  delivery_base_paise?: number;
  delivery_fee_paise: number;
  tip_paise?: number;
  driver_payout_paise?: number;
  driver_payout?: number;
  pickup_distance_km?: number | null;
  drop_distance_km?: number | null;
  total_distance_km?: number | null;
  straight_line_pickup_km?: number | null;
  can_accept?: boolean;
  accept_radius_km?: number;
  preview_radius_km?: number;
  distance_to_zone_km?: number | null;
  food_base_paise?: number;
  food_subtotal_paise: number;
  item_count: number;
  payout_transfer_ref?: string | null;
  payout_status?: string | null;
  merchant_ready_at?: string | null;
  driver_arrived_at?: string | null;
  pickup_bill_photo_url?: string | null;
  handover_photo_url?: string | null;
  handover_photo_meta?: { lat?: number; lng?: number; captured_at?: string } | null;
  dispute_open_bag_photo_url?: string | null;
  all_items_confirmed?: boolean;
  handover_mode?: string | null;
  otp_unlocked_at?: string | null;
  doorstep_dispute_json?: {
    action: "PARTIAL_REFUND" | "FULL_REJECT";
    affected_items: Array<{ item_name: string; qty: number }>;
  } | null;
  deadlock_escalated_at?: string | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  items?: Array<{
    id: string;
    item_name_snapshot: string;
    qty: number;
    unit_price_paise: number;
  }>;
  restaurant: {
    id: string;
    name: string;
    area: string;
    address: string;
    lat: number;
    lng: number;
  } | null;
}

interface WalletPayload {
  cached_balance_paise: number;
  ledger: Array<{
    id: string;
    entry_type: string;
    amount_paise: number;
    note: string | null;
    created_at: string;
  }>;
}

function getTodayIstDateString(): string {
  return new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

function getIstDateString(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  return new Date(ts + 330 * 60 * 1000).toISOString().slice(0, 10);
}

function ledgerStatusBadge(entryType: string): {
  label: string;
  className: string;
} {
  if (entryType === "DRIVER_EARNING") {
    return {
      label: "Settled",
      className: "bg-[#1BA672]/10 text-[#1BA672]",
    };
  }
  if (entryType === "TRAVEL_COMP") {
    return {
      label: "Cancelled w/ Travel Comp",
      className: "bg-[#FF2E7E]/10 text-[#FF2E7E]",
    };
  }
  return {
    label: "Pending",
    className: "bg-[#F4F5F7] text-[#686B78]",
  };
}

function getActiveStageIndex(status: string): number {
  if (status === "DRIVER_ASSIGNED") return 0;
  if (status === "DRIVER_AT_RESTAURANT" || status === "QR_SCANNED_PAID") return 1;
  if (status === "OUT_FOR_DELIVERY") return 2;
  return 0;
}

export function DriverWebApp({
  devBypassEnabled = false,
  initialUser,
}: {
  devBypassEnabled?: boolean;
  initialUser?: MeState["user"] | null;
}) {
  const [me, setMe] = useState<MeState | null>(
    initialUser ? { user: initialUser } : null
  );
  const [authLoaded, setAuthLoaded] = useState(initialUser !== undefined);

  const [isOnline, setIsOnline] = useState(false);
  const [jobsLoaded, setJobsLoaded] = useState(false);
  const [togglingOnline, setTogglingOnline] = useState(false);
  const [goOfflineAfterDelivery, setGoOfflineAfterDelivery] = useState(false);
  const [notifiedOrderIds, setNotifiedOrderIds] = useState<Set<string>>(
    () => new Set()
  );
  const [activeOrder, setActiveOrder] = useState<DriverOrder | null>(null);
  const [availableJobs, setAvailableJobs] = useState<DriverOrder[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [errorIsGps, setErrorIsGps] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const alertsEnabledRef = useRef(false);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const seenActionableJobIdsRef = useRef<Set<string>>(new Set());
  const jobsInFlightRef = useRef(false);
  const completingOrderIdRef = useRef<string | null>(null);
  const prevActiveOrderRef = useRef<DriverOrder | null>(null);
  const qrTimeoutRefIdRef = useRef<string | null>(null);
  const [dispatchConfig, setDispatchConfig] = useState<{
    accept_radius_km: number;
    preview_radius_km: number;
    road_distance_factor: number;
  }>({
    accept_radius_km: DEFAULT_DRIVER_ACCEPT_RADIUS_KM,
    preview_radius_km: DEFAULT_DRIVER_PREVIEW_RADIUS_KM,
    road_distance_factor: DEFAULT_ROAD_DISTANCE_FACTOR,
  });
  const [driverCoords, setDriverCoords] = useState<{
    lat: number;
    lng: number;
    accuracy: number | null;
    capturedAt: number;
  } | null>(null);
  const driverCoordsRef = useRef<{
    lat: number;
    lng: number;
    accuracy: number | null;
    capturedAt: number;
  } | null>(null);
  const lastFeedFetchCoordsRef = useRef<[number, number] | null>(null);

  const [qrInput, setQrInput] = useState("");
  const [scannerOpen, setScannerOpen] = useState(false);
  const [qrFacingMode, setQrFacingMode] = useState<"environment" | "user">(
    "environment"
  );
  const [hasMultipleCameras, setHasMultipleCameras] = useState(false);
  const [scannerError, setScannerError] = useState<string | null>(null);
  const qrScannerRef = useRef<{ stop: () => Promise<void>; clear: () => void } | null>(null);
  const qrSubmittingRef = useRef(false);
  const [qrReceipt, setQrReceipt] = useState<{
    amount_paise: number;
    restaurant_name: string;
    order_code: string;
    pg_transfer_ref: string | null;
  } | null>(null);
  const [qrTimeoutRefId, setQrTimeoutRefId] = useState<string | null>(null);

  useEffect(() => {
    alertsEnabledRef.current = alertsEnabled;
  }, [alertsEnabled]);

  useEffect(() => {
    qrTimeoutRefIdRef.current = qrTimeoutRefId;
  }, [qrTimeoutRefId]);

  const [otpDigits, setOtpDigits] = useState<string[]>(["", "", "", ""]);
  const otpRefs = useRef<Array<HTMLInputElement | null>>([]);
  const otpValue = otpDigits.join("");

  const [cameraMode, setCameraMode] = useState<
    null | "pickup" | "handover" | "dispute"
  >(null);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [dropDistanceMeters, setDropDistanceMeters] = useState<number | null>(
    null
  );
  const [restDistanceMeters, setRestDistanceMeters] = useState<number | null>(
    null
  );
  const [gpsAccuracyMeters, setGpsAccuracyMeters] = useState<number | null>(
    null
  );
  const [nowTick, setNowTick] = useState<number>(() => Date.now());

  const [wallet, setWallet] = useState<WalletPayload | null>(null);

  const [gpsShareStatus, setGpsShareStatus] = useState<
    "idle" | "sharing" | "paused" | "denied" | "error"
  >("idle");
  const [gpsRetryTick, setGpsRetryTick] = useState(0);
  const lastGpsSentAtRef = useRef<number>(0);
  const lastGpsSentCoordsRef = useRef<[number, number] | null>(null);

  const loadMe = useCallback(async () => {
    try {
      const res = await fetch("/api/me", {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (res.ok) setMe((await res.json()) as MeState);
      else if (res.status === 401 || res.status === 403) setMe(null);
    } catch {
      // Preserve current session state on transient network errors
    } finally {
      setAuthLoaded(true);
    }
  }, []);

  const loadEarnings = useCallback(async () => {
    try {
      const res = await fetch("/api/wallet", { cache: "no-store" });
      if (res.ok) {
        setWallet((await res.json()) as WalletPayload);
      }
    } catch {
      // Quiet retry
    }
  }, []);

  const loadJobs = useCallback(async () => {
    if (jobsInFlightRef.current) return;
    jobsInFlightRef.current = true;
    try {
      const coords = driverCoordsRef.current;
      const query = coords
        ? `?lat=${encodeURIComponent(String(coords.lat))}&lng=${encodeURIComponent(String(coords.lng))}`
        : "";
      const res = await fetch(`/api/driver/jobs${query}`, { cache: "no-store" });
      if (!res.ok) return;
      const json = await res.json();
      setIsOnline(Boolean(json.profile?.is_online));
      if (json.dispatch_config) {
        setDispatchConfig({
          accept_radius_km:
            typeof json.dispatch_config.accept_radius_km === "number"
              ? json.dispatch_config.accept_radius_km
              : DEFAULT_DRIVER_ACCEPT_RADIUS_KM,
          preview_radius_km:
            typeof json.dispatch_config.preview_radius_km === "number"
              ? json.dispatch_config.preview_radius_km
              : DEFAULT_DRIVER_PREVIEW_RADIUS_KM,
          road_distance_factor:
            typeof json.dispatch_config.road_distance_factor === "number"
              ? json.dispatch_config.road_distance_factor
              : DEFAULT_ROAD_DISTANCE_FACTOR,
        });
      }
      if (
        !driverCoordsRef.current &&
        typeof json.driver_location?.lat === "number" &&
        typeof json.driver_location?.lng === "number"
      ) {
        const seeded = {
          lat: json.driver_location.lat as number,
          lng: json.driver_location.lng as number,
          accuracy: null,
          capturedAt: Date.now(),
        };
        driverCoordsRef.current = seeded;
        setDriverCoords(seeded);
      }
      const nextActiveRaw = (json.active_order ?? null) as DriverOrder | null;
      const prevActive = prevActiveOrderRef.current;
      const nextActive =
        nextActiveRaw &&
        prevActive &&
        prevActive.id === nextActiveRaw.id &&
        prevActive.driver_arrived_at &&
        !nextActiveRaw.driver_arrived_at
          ? { ...nextActiveRaw, driver_arrived_at: prevActive.driver_arrived_at }
          : nextActiveRaw;

      if (nextActive?.driver_arrived_at) {
        setNotifiedOrderIds((prev) => {
          if (prev.has(nextActive.id)) return prev;
          const next = new Set(prev);
          next.add(nextActive.id);
          return next;
        });
      }

      // Clear stale "Arrived at restaurant..." banner once order advances to OUT_FOR_DELIVERY
      if (
        prevActive &&
        nextActive &&
        prevActive.id === nextActive.id &&
        prevActive.status === "DRIVER_AT_RESTAURANT" &&
        nextActive.status === "OUT_FOR_DELIVERY"
      ) {
        setActionMsg("Counter QR verified. Head to the customer's drop location.");
      }

      // Auto-recover timeout UI once backend/admin settles QR payout -> OUT_FOR_DELIVERY
      if (
        qrTimeoutRefIdRef.current &&
        prevActive &&
        nextActive &&
        prevActive.id === nextActive.id &&
        (prevActive.status === "DRIVER_AT_RESTAURANT" ||
          prevActive.status === "QR_SCANNED_PAID") &&
        nextActive.status === "OUT_FOR_DELIVERY"
      ) {
        setQrTimeoutRefId(null);
        setError(null);
        setQrReceipt({
          amount_paise:
            nextActive.food_base_paise ?? nextActive.food_subtotal_paise,
          restaurant_name: nextActive.restaurant?.name ?? "Restaurant",
          order_code: nextActive.order_code,
          pg_transfer_ref: nextActive.payout_transfer_ref ?? "SETTLED",
        });
      }

      // Detect Stage 2 customer cancel when active pre-pickup order disappears unexpectedly
      if (
        prevActive &&
        !nextActive &&
        (prevActive.status === "DRIVER_ASSIGNED" ||
          prevActive.status === "DRIVER_AT_RESTAURANT") &&
        completingOrderIdRef.current !== prevActive.id
      ) {
        setQrTimeoutRefId(null);
        setScannerOpen(false);
        setActionMsg(
          `Order ${prevActive.order_code} was cancelled by the customer — travel compensation credited.`
        );
        void loadEarnings();
      }
      if (!nextActive) {
        completingOrderIdRef.current = null;
      }

      prevActiveOrderRef.current = nextActive;
      setActiveOrder(nextActive);
      const nextJobs = (json.available_jobs ?? []) as DriverOrder[];
      setAvailableJobs(nextJobs);
      if (coords) {
        lastFeedFetchCoordsRef.current = [coords.lat, coords.lng];
      }
    } catch {
      // Quiet retry on next poll
    } finally {
      jobsInFlightRef.current = false;
      setJobsLoaded(true);
    }
  }, [loadEarnings]);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  useEffect(() => {
    if (!me || me.user.driver_status !== "APPROVED") return;
    void loadJobs();
    void loadEarnings();

    const pollId = setInterval(() => {
      void loadJobs();
    }, 5_000);

    let cleanupRealtime: (() => void) | undefined;
    if (
      process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    ) {
      try {
        const supabase = createSupabaseBrowserClient();
        const channel = supabase
          .channel("driver-web-orders")
          .on(
            "postgres_changes",
            { event: "*", schema: "public", table: "orders" },
            () => {
              void loadJobs();
            }
          )
          .subscribe();
        cleanupRealtime = () => {
          void supabase.removeChannel(channel);
        };
      } catch {
        // Polling fallback
      }
    }

    return () => {
      clearInterval(pollId);
      if (cleanupRealtime) cleanupRealtime();
    };
  }, [me, loadJobs, loadEarnings]);

  useEffect(() => {
    if (!activeOrder) {
      setGoOfflineAfterDelivery(false);
    }
  }, [activeOrder]);

  // Broadcast live driver GPS while an active delivery is assigned,
  // and keep tracking locally while online so 2.5km/5.0km job cards auto-unlock in real time.
  const activeOrderId = activeOrder?.id ?? null;
  const activeOrderStatus = activeOrder?.status ?? null;
  useEffect(() => {
    const LIVE_STATUSES = new Set([
      "DRIVER_ASSIGNED",
      "DRIVER_AT_RESTAURANT",
      "QR_SCANNED_PAID",
      "OUT_FOR_DELIVERY",
    ]);

    const hasActiveDelivery = Boolean(
      activeOrderId && activeOrderStatus && LIVE_STATUSES.has(activeOrderStatus)
    );

    if (me?.user.driver_status !== "APPROVED" || (!isOnline && !hasActiveDelivery)) {
      setGpsShareStatus("idle");
      lastGpsSentAtRef.current = 0;
      lastGpsSentCoordsRef.current = null;
      return;
    }

    if (
      typeof window === "undefined" ||
      !window.isSecureContext ||
      !("geolocation" in navigator)
    ) {
      setGpsShareStatus("error");
      return;
    }

    let cancelled = false;
    let watchId: number | null = null;
    let usedFallbackWatch = false;

    const pushLocation = (pos: GeolocationPosition) => {
      if (cancelled) return;
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      const rawHeading = pos.coords.heading;
      const heading =
        typeof rawHeading === "number" &&
        Number.isFinite(rawHeading) &&
        rawHeading >= 0 &&
        rawHeading <= 360
          ? rawHeading
          : null;

      const accuracyMeters =
        typeof pos.coords.accuracy === "number" &&
        Number.isFinite(pos.coords.accuracy)
          ? Math.round(pos.coords.accuracy)
          : null;

      const now = Date.now();
      const nextCoords = {
        lat,
        lng,
        accuracy: accuracyMeters,
        capturedAt: now,
      };
      driverCoordsRef.current = nextCoords;
      setDriverCoords(nextCoords);
      if (accuracyMeters !== null) {
        setGpsAccuracyMeters(accuracyMeters);
      }

      const prevFeedCoords = lastFeedFetchCoordsRef.current;
      const movedSinceFeedMeters = prevFeedCoords
        ? haversineDistanceMeters(prevFeedCoords[0], prevFeedCoords[1], lat, lng)
        : Infinity;
      if (!hasActiveDelivery && movedSinceFeedMeters > 25) {
        void loadJobs();
      }

      const elapsed = now - lastGpsSentAtRef.current;
      const prev = lastGpsSentCoordsRef.current;
      const movedMeters = prev
        ? haversineDistanceMeters(prev[0], prev[1], lat, lng)
        : Infinity;

      const minIntervalMs = hasActiveDelivery ? 5_000 : 15_000;
      const minMoveMeters = hasActiveDelivery ? 15 : 50;

      setGpsShareStatus("sharing");
      setErrorIsGps(false);

      if (
        activeOrder &&
        typeof activeOrder.delivery_lat === "number" &&
        typeof activeOrder.delivery_lng === "number"
      ) {
        setDropDistanceMeters(
          Math.round(
            haversineDistanceMeters(
              lat,
              lng,
              activeOrder.delivery_lat,
              activeOrder.delivery_lng
            )
          )
        );
      }

      if (
        activeOrder?.restaurant &&
        typeof activeOrder.restaurant.lat === "number" &&
        typeof activeOrder.restaurant.lng === "number"
      ) {
        setRestDistanceMeters(
          Math.round(
            haversineDistanceMeters(
              lat,
              lng,
              activeOrder.restaurant.lat,
              activeOrder.restaurant.lng
            )
          )
        );
      }

      // Throttle backend pings to avoid spam
      if (prev && elapsed < minIntervalMs && movedMeters <= minMoveMeters) {
        return;
      }

      lastGpsSentAtRef.current = now;
      lastGpsSentCoordsRef.current = [lat, lng];

      void fetch("/api/driver/location", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lat,
          lng,
          heading,
          ...(accuracyMeters !== null ? { accuracy_meters: accuracyMeters } : {}),
        }),
      }).catch(() => undefined);
    };

    const startWatch = (highAccuracy: boolean) => {
      if (cancelled) return;
      watchId = navigator.geolocation.watchPosition(
        pushLocation,
        (err) => {
          if (cancelled) return;
          if (err.code === 1) {
            setGpsShareStatus("denied");
            return;
          }
          if (highAccuracy && !usedFallbackWatch && (err.code === 2 || err.code === 3)) {
            usedFallbackWatch = true;
            setGpsShareStatus("paused");
            if (watchId !== null) {
              navigator.geolocation.clearWatch(watchId);
              watchId = null;
            }
            startWatch(false);
            return;
          }
          setGpsShareStatus("paused");
        },
        highAccuracy
          ? { enableHighAccuracy: true, timeout: 10_000, maximumAge: 5_000 }
          : { enableHighAccuracy: false, timeout: 15_000, maximumAge: 30_000 }
      );
    };

    startWatch(true);

    return () => {
      cancelled = true;
      if (watchId !== null) {
        navigator.geolocation.clearWatch(watchId);
      }
    };
  }, [me?.user.driver_status, isOnline, activeOrderId, activeOrderStatus, gpsRetryTick, activeOrder, loadJobs]);

  // Recompute job distances & accept-zone lock live as driver GPS updates
  const { actionableJobs, previewJobs } = useMemo(() => {
    const acceptRadiusKm = dispatchConfig.accept_radius_km;
    const previewRadiusKm = dispatchConfig.preview_radius_km;
    const roadDistanceFactor = dispatchConfig.road_distance_factor;

    const enriched = availableJobs
      .map((job) => {
        if (driverCoords && job.restaurant) {
          const metrics = computeDriverJobMetrics({
            driverLat: driverCoords.lat,
            driverLng: driverCoords.lng,
            restaurantLat: job.restaurant.lat,
            restaurantLng: job.restaurant.lng,
            customerLat: job.delivery_lat,
            customerLng: job.delivery_lng,
            acceptRadiusKm,
            previewRadiusKm,
            roadDistanceFactor,
          });
          return {
            ...job,
            pickup_distance_km: metrics.pickup_distance_km,
            drop_distance_km: metrics.drop_distance_km,
            total_distance_km: metrics.total_distance_km,
            straight_line_pickup_km: metrics.straight_line_pickup_km,
            can_accept: metrics.can_accept,
            accept_radius_km: metrics.accept_radius_km,
            preview_radius_km: metrics.preview_radius_km,
            distance_to_zone_km: metrics.distance_to_zone_km,
            _withinPreview: metrics.within_preview_radius,
          };
        }

        return {
          ...job,
          pickup_distance_km: job.pickup_distance_km ?? null,
          drop_distance_km:
            job.drop_distance_km ??
            Math.round(((job.distance_meters || 0) / 1000) * 10) / 10,
          total_distance_km: job.total_distance_km ?? null,
          straight_line_pickup_km: job.straight_line_pickup_km ?? null,
          can_accept: Boolean(job.can_accept),
          accept_radius_km: job.accept_radius_km ?? acceptRadiusKm,
          preview_radius_km: job.preview_radius_km ?? previewRadiusKm,
          distance_to_zone_km: job.distance_to_zone_km ?? null,
          _withinPreview: true,
        };
      })
      .filter((job) => job._withinPreview)
      .sort((a, b) => {
        if (a.can_accept !== b.can_accept) return a.can_accept ? -1 : 1;
        const distA =
          typeof a.straight_line_pickup_km === "number"
            ? a.straight_line_pickup_km
            : Number.POSITIVE_INFINITY;
        const distB =
          typeof b.straight_line_pickup_km === "number"
            ? b.straight_line_pickup_km
            : Number.POSITIVE_INFINITY;
        return distA - distB;
      });

    return {
      actionableJobs: enriched.filter((j) => j.can_accept),
      previewJobs: enriched.filter((j) => !j.can_accept),
    };
  }, [availableJobs, driverCoords, dispatchConfig]);

  // Ring dispatch chime ONLY for actionable jobs inside accept radius (never locked preview cards)
  useEffect(() => {
    for (const job of actionableJobs) {
      if (!seenActionableJobIdsRef.current.has(job.id)) {
        seenActionableJobIdsRef.current.add(job.id);
        if (alertsEnabledRef.current) {
          const payoutPaise =
            job.driver_payout_paise ??
            job.delivery_base_paise ??
            job.delivery_fee_paise;
          const totalLabel =
            job.total_distance_km !== null
              ? `${job.total_distance_km.toFixed(1)} km total`
              : `${(job.distance_meters / 1000).toFixed(1)} km`;
          sendBrowserNotification(
            `New Pickup: ${job.restaurant?.name ?? "Order"}`,
            `Earn ${formatINR(payoutPaise)} • ${totalLabel}`
          );
          playChimeBeep(audioCtxRef.current);
        }
      }
    }
  }, [actionableJobs]);

  // 1-second timer tick for the 3-minute doorstep OTP deadlock countdown
  useEffect(() => {
    if (
      !activeOrder ||
      activeOrder.status !== "OUT_FOR_DELIVERY" ||
      (!activeOrder.driver_arrived_at && !activeOrder.handover_photo_url)
    ) {
      return;
    }
    const id = setInterval(() => setNowTick(Date.now()), 1_000);
    return () => clearInterval(id);
  }, [activeOrder]);

  async function handlePhotoUpload(payload: CapturedPhotoPayload) {
    if (!activeOrder || !cameraMode) return;
    setPhotoUploading(true);
    setError(null);
    try {
      const endpoint =
        cameraMode === "pickup"
          ? `/api/driver/orders/${activeOrder.id}/pickup-photo`
          : cameraMode === "handover"
            ? `/api/driver/orders/${activeOrder.id}/handover-photo`
            : `/api/driver/orders/${activeOrder.id}/dispute-photo`;

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          photo_data_url: payload.photo_data_url,
          lat: payload.lat,
          lng: payload.lng,
          ...(typeof payload.accuracy_meters === "number"
            ? { accuracy_meters: payload.accuracy_meters }
            : {}),
          capture_source: "LIVE_CAMERA",
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Photo upload failed.");

      if (cameraMode === "pickup") {
        setActionMsg(
          json.advanced_to_out_for_delivery
            ? "Pickup + Bill photo saved! Order is now OUT_FOR_DELIVERY."
            : "Pickup + Bill photo saved. Now scan the Counter QR to pay restaurant."
        );
      } else if (cameraMode === "handover") {
        setActionMsg(
          "Doorstep handover photo uploaded! 3-minute OTP timer started."
        );
      } else {
        setActionMsg(
          "Open-bag dispute photo uploaded! Customer Issue/Return OTP unlocked."
        );
      }
      setCameraMode(null);
      await loadJobs();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Photo upload failed.";
      setError(msg);
      throw err instanceof Error ? err : new Error(msg);
    } finally {
      setPhotoUploading(false);
    }
  }

  async function handleEscalateDeadlock(orderId: string) {
    setBusyId(orderId);
    setError(null);
    try {
      const res = await fetch(
        `/api/driver/orders/${orderId}/escalate-deadlock`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        }
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Escalation failed.");
      setActionMsg(
        `Priority 1 deadlock alert raised! Call ${ESCALATION_DESK_PHONE} if needed.`
      );
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Escalation failed.");
    } finally {
      setBusyId(null);
    }
  }

  async function maybeGoOfflineAfterDelivery(): Promise<boolean> {
    if (!shouldGoOfflineAfterDelivery(goOfflineAfterDelivery, true)) {
      return false;
    }
    try {
      const offlineRes = await fetch("/api/driver/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_online: false }),
      });
      if (offlineRes.ok) {
        setIsOnline(false);
        setGoOfflineAfterDelivery(false);
        return true;
      }
    } catch {
      // Leave online if status switch fails transiently
    }
    return false;
  }

  async function handleCompleteGateDrop(orderId: string) {
    setBusyId(orderId);
    setError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/verify-otp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gate_drop_complete: true }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Gate drop completion failed.");
      completingOrderIdRef.current = orderId;
      let msg = "Gate drop completed! Earnings credited.";
      if (await maybeGoOfflineAfterDelivery()) {
        msg += " You are now Offline.";
      }
      setActionMsg(msg);
      await Promise.all([loadJobs(), loadEarnings()]);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Gate drop completion failed."
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleEnableAlerts() {
    await requestBrowserNotificationPermission();
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (AudioCtx && !audioCtxRef.current) {
        audioCtxRef.current = new AudioCtx();
      }
      playChimeBeep(audioCtxRef.current);
    } catch {
      // Ignore
    }
    setAlertsEnabled(true);
    setActionMsg("Dispatch chime and alerts enabled.");
  }

  const stopQrScanner = useCallback(async () => {
    const instance = qrScannerRef.current;
    qrScannerRef.current = null;
    if (instance) {
      try {
        await instance.stop();
      } catch {
        // Already stopped
      }
      try {
        instance.clear();
      } catch {
        // Ignore DOM clear error
      }
    }
  }, []);

  useEffect(() => {
    return () => {
      void stopQrScanner();
    };
  }, [stopQrScanner]);

  useEffect(() => {
    if (
      activeOrderStatus !== "DRIVER_AT_RESTAURANT" &&
      activeOrderStatus !== "QR_SCANNED_PAID"
    ) {
      setScannerOpen(false);
      void stopQrScanner();
    }
  }, [activeOrderStatus, stopQrScanner]);

  async function handleToggleOnline() {
    if (isOnline && activeOrder) {
      setError("Complete your active delivery before going offline.");
      return;
    }
    setTogglingOnline(true);
    setError(null);
    setActionMsg(null);
    try {
      const nextOnline = !isOnline;
      const bodyPayload: {
        is_online: boolean;
        current_lat?: number;
        current_lng?: number;
      } = { is_online: nextOnline };

      const posResult = await getCurrentPositionWithFallback({
        context: "driver",
      });
      if (posResult.ok) {
        bodyPayload.current_lat = posResult.lat;
        bodyPayload.current_lng = posResult.lng;
        const fresh = {
          lat: posResult.lat,
          lng: posResult.lng,
          accuracy:
            typeof posResult.accuracy === "number" &&
            Number.isFinite(posResult.accuracy)
              ? Math.round(posResult.accuracy)
              : null,
          capturedAt: Date.now(),
        };
        driverCoordsRef.current = fresh;
        setDriverCoords(fresh);
        setErrorIsGps(false);
      } else if (nextOnline) {
        setActionMsg(
          "You are Online without a GPS fix. Enable location services so customers can track your arrival."
        );
      }

      const res = await fetch("/api/driver/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyPayload),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Status update failed.");
      setIsOnline(nextOnline);
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update status.");
    } finally {
      setTogglingOnline(false);
    }
  }

  async function handleAcceptJob(orderId: string) {
    setBusyId(orderId);
    setError(null);
    setErrorIsGps(false);
    setActionMsg(null);
    try {
      let acceptLat: number | null = null;
      let acceptLng: number | null = null;
      let acceptAccuracy: number | null = null;

      const posResult = await getCurrentPositionWithFallback({
        context: "driver",
      });
      if (posResult.ok) {
        acceptLat = posResult.lat;
        acceptLng = posResult.lng;
        acceptAccuracy =
          typeof posResult.accuracy === "number" &&
          Number.isFinite(posResult.accuracy)
            ? Math.round(posResult.accuracy)
            : null;
        const fresh = {
          lat: acceptLat,
          lng: acceptLng,
          accuracy: acceptAccuracy,
          capturedAt: Date.now(),
        };
        driverCoordsRef.current = fresh;
        setDriverCoords(fresh);
      } else if (
        driverCoordsRef.current &&
        Date.now() - driverCoordsRef.current.capturedAt <= 30_000
      ) {
        acceptLat = driverCoordsRef.current.lat;
        acceptLng = driverCoordsRef.current.lng;
        acceptAccuracy = driverCoordsRef.current.accuracy;
      } else {
        setError(posResult.message);
        setErrorIsGps(true);
        return;
      }

      const res = await fetch(`/api/driver/jobs/${orderId}/accept`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lat: acceptLat,
          lng: acceptLng,
          ...(acceptAccuracy !== null ? { accuracy_meters: acceptAccuracy } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to claim job.");
      setActionMsg("Delivery accepted. Head to the restaurant counter.");
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to accept job.");
      await loadJobs();
    } finally {
      setBusyId(null);
    }
  }

  async function handleRetryGps() {
    setError(null);
    setErrorIsGps(false);
    setGpsShareStatus("paused");
    lastGpsSentAtRef.current = 0;
    lastGpsSentCoordsRef.current = null;
    setGpsRetryTick((n) => n + 1);

    const pos = await getCurrentPositionWithFallback({
      freshOnly: true,
      context: "driver",
    });
    if (!pos.ok) {
      setGpsShareStatus(pos.code === "PERMISSION_DENIED" ? "denied" : "paused");
      setError(pos.message);
      setErrorIsGps(true);
      return;
    }

    const acc = Math.max(0, Math.round(pos.accuracy ?? 0));
    setGpsAccuracyMeters(acc || null);
    const fresh = {
      lat: pos.lat,
      lng: pos.lng,
      accuracy: acc || null,
      capturedAt: Date.now(),
    };
    driverCoordsRef.current = fresh;
    setDriverCoords(fresh);
    setGpsShareStatus("sharing");
    setErrorIsGps(false);
    void loadJobs();

    if (
      activeOrder?.restaurant &&
      typeof activeOrder.restaurant.lat === "number" &&
      typeof activeOrder.restaurant.lng === "number"
    ) {
      setRestDistanceMeters(
        Math.round(
          haversineDistanceMeters(
            pos.lat,
            pos.lng,
            activeOrder.restaurant.lat,
            activeOrder.restaurant.lng
          )
        )
      );
    }
    if (
      activeOrder &&
      typeof activeOrder.delivery_lat === "number" &&
      typeof activeOrder.delivery_lng === "number"
    ) {
      setDropDistanceMeters(
        Math.round(
          haversineDistanceMeters(
            pos.lat,
            pos.lng,
            activeOrder.delivery_lat,
            activeOrder.delivery_lng
          )
        )
      );
    }
  }

  async function handleArrive(orderId: string) {
    setBusyId(orderId);
    setError(null);
    setErrorIsGps(false);
    setActionMsg(null);
    try {
      const posResult = await getCurrentPositionWithFallback({
        freshOnly: true,
        context: "driver",
      });
      if (!posResult.ok) {
        setGpsShareStatus(
          posResult.code === "PERMISSION_DENIED" ? "denied" : "paused"
        );
        setError(posResult.message);
        setErrorIsGps(true);
        return;
      }
      setGpsShareStatus("sharing");

      const rest = activeOrder?.restaurant;
      if (rest && typeof rest.lat === "number" && typeof rest.lng === "number") {
        const dist = Math.round(
          haversineDistanceMeters(
            posResult.lat,
            posResult.lng,
            rest.lat,
            rest.lng
          )
        );
        const acc = Math.max(0, Math.round(posResult.accuracy ?? 0));
        const effectiveLimit = 80 + Math.min(acc, 35);
        setRestDistanceMeters(dist);
        setGpsAccuracyMeters(acc || null);

        if (!devBypassEnabled && dist > effectiveLimit) {
          setError(
            `You are ${dist}m away from ${rest.name}. Move within 80m of the restaurant to mark arrival.`
          );
          return;
        }
      }

      const res = await fetch(`/api/driver/jobs/${orderId}/arrive`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lat: posResult.lat,
          lng: posResult.lng,
          ...(posResult.accuracy !== undefined
            ? { accuracy_meters: posResult.accuracy }
            : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to mark arrival.");
      setActionMsg(
        "Arrived at restaurant. Capture Pickup + Bill photo and scan Counter QR to release instant payout."
      );
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to mark arrival.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleOpenQrScanner() {
    if (!activeOrder) return;
    setScannerError(null);
    setError(null);
    setErrorIsGps(false);

    const rest = activeOrder.restaurant;
    if (
      !devBypassEnabled &&
      rest &&
      typeof rest.lat === "number" &&
      typeof rest.lng === "number"
    ) {
      const posResult = await getCurrentPositionWithFallback({
        freshOnly: true,
        context: "driver",
      });
      if (!posResult.ok) {
        setGpsShareStatus(
          posResult.code === "PERMISSION_DENIED" ? "denied" : "paused"
        );
        setScannerError(posResult.message);
        setError(posResult.message);
        setErrorIsGps(true);
        return;
      }
      setGpsShareStatus("sharing");
      const dist = Math.round(
        haversineDistanceMeters(posResult.lat, posResult.lng, rest.lat, rest.lng)
      );
      const acc = Math.max(0, Math.round(posResult.accuracy ?? 0));
      const effectiveLimit = 80 + Math.min(acc, 35);
      setRestDistanceMeters(dist);
      setGpsAccuracyMeters(acc || null);

      if (dist > effectiveLimit) {
        const msg = `You are ${dist}m away from ${rest.name}. Move within 80m of the counter to scan and pay.`;
        setScannerError(msg);
        setError(msg);
        return;
      }
    }

    setScannerOpen(true);
  }

  async function handleMarkArrivedAtCustomer(orderId: string) {
    setBusyId(orderId);
    setError(null);
    try {
      const pos = await getCurrentPositionWithFallback({
        freshOnly: true,
        context: "driver",
      }).catch(() => null);
      const res = await fetch(`/api/driver/orders/${orderId}/arrived`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          pos && pos.ok
            ? {
                driver_lat: pos.lat,
                driver_lng: pos.lng,
                ...(typeof pos.accuracy === "number"
                  ? { accuracy_meters: pos.accuracy }
                  : {}),
              }
            : {}
        ),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to notify customer.");
      const arrivedAt =
        (json.driver_arrived_at as string | null) ?? new Date().toISOString();
      setNotifiedOrderIds((prev) => {
        const next = new Set(prev);
        next.add(orderId);
        return next;
      });
      setActiveOrder((prev) =>
        prev && prev.id === orderId
          ? {
              ...prev,
              driver_arrived_at: arrivedAt,
            }
          : prev
      );
      if (prevActiveOrderRef.current?.id === orderId) {
        prevActiveOrderRef.current = {
          ...prevActiveOrderRef.current,
          driver_arrived_at: arrivedAt,
        };
      }
      setActionMsg(
        json.already_arrived
          ? "Customer was already notified of your arrival."
          : "Customer notified! Ask for their 4-digit Delivery OTP."
      );
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to notify customer.");
    } finally {
      setBusyId(null);
    }
  }

  const handleVerifyQrPayout = useCallback(
    async (overrideQr?: string) => {
      const qrToSubmit = (overrideQr ?? qrInput).trim();
      if (!activeOrder || !qrToSubmit || qrSubmittingRef.current) return;
      qrSubmittingRef.current = true;
      setBusyId(activeOrder.id);
      setError(null);
      setQrTimeoutRefId(null);
      try {
        const posResult = await getCurrentPositionWithFallback({
          freshOnly: true,
          context: "driver",
        });
        if (!posResult.ok) {
          setGpsShareStatus(
            posResult.code === "PERMISSION_DENIED" ? "denied" : "paused"
          );
          setError(posResult.message);
          setErrorIsGps(true);
          return;
        }
        setGpsShareStatus("sharing");
        if (qrToSubmit.toUpperCase().startsWith("FDQR1:")) {
          const res = await fetch(
            `/api/orders/${encodeURIComponent(activeOrder.id)}/pickup-scan`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                qr_token: qrToSubmit,
                lat: posResult.lat,
                lng: posResult.lng,
                ...(posResult.accuracy !== undefined
                  ? { accuracy_m: posResult.accuracy }
                  : {}),
              }),
            }
          );
          const json = await res.json();
          if (!res.ok) throw new Error(json.error ?? "Pickup QR verification failed.");
          const sp = json.split ?? {};
          const restPaise = Number(sp.restaurant_amount_paise ?? 0);
          const tipPaiseVal = Number(sp.driver_tip_paise ?? 0);
          const driverTotalPaise = Number(sp.driver_delivery_paise ?? 0) + tipPaiseVal;
          setQrReceipt({
            amount_paise: restPaise,
            restaurant_name: json.restaurant_name,
            order_code: json.order_code,
            pg_transfer_ref: null,
          });
          setActionMsg(
            `${formatINR(restPaise)} released to ${json.restaurant_name} · Your ${formatINR(driverTotalPaise)}${tipPaiseVal > 0 ? ` (incl. ${formatINR(tipPaiseVal)} tip)` : ""} unlocks at Delivery OTP.`
          );
          setQrInput("");
          await loadJobs();
          return;
        }
        const res = await fetch("/api/orders/verify-qr-payout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            order_id: activeOrder.id,
            qr_string: qrToSubmit,
            driver_lat: posResult.lat,
            driver_lng: posResult.lng,
            ...(posResult.accuracy !== undefined
              ? { driver_accuracy_m: posResult.accuracy }
              : {}),
          }),
        });
        const json = await res.json();
        if (res.status === 502 && json.code === "PAYOUT_TEMPORARY_ERROR") {
          setQrTimeoutRefId((json.transfer_id as string) ?? "PENDING");
          await loadJobs();
          return;
        }
        if (!res.ok) throw new Error(json.error ?? "QR verification failed.");
        setQrReceipt({
          amount_paise: json.amount_paise,
          restaurant_name: json.restaurant_name,
          order_code: json.order_code,
          pg_transfer_ref: json.pg_transfer_ref ?? null,
        });
        setQrInput("");
        await loadJobs();
      } catch (err) {
        setError(err instanceof Error ? err.message : "QR payout failed.");
      } finally {
        setBusyId(null);
        qrSubmittingRef.current = false;
      }
    },
    [activeOrder, qrInput, loadJobs]
  );

  useEffect(() => {
    if (!scannerOpen) {
      void stopQrScanner();
      return;
    }

    let cancelled = false;
    setScannerError(null);

    void (async () => {
      try {
        if (
          typeof navigator !== "undefined" &&
          navigator.mediaDevices &&
          typeof navigator.mediaDevices.enumerateDevices === "function"
        ) {
          const devices = await navigator.mediaDevices
            .enumerateDevices()
            .catch(() => []);
          const videoCount = devices.filter(
            (d) => d.kind === "videoinput"
          ).length;
          if (!cancelled) {
            setHasMultipleCameras(videoCount > 1);
          }
        }
        const { Html5Qrcode } = await import("html5-qrcode");
        if (cancelled) return;
        const containerEl = document.getElementById("fd-driver-qr-reader");
        if (!containerEl) return;
        const scanner = new Html5Qrcode("fd-driver-qr-reader");
        qrScannerRef.current = scanner;
        await scanner.start(
          { facingMode: qrFacingMode },
          { fps: 10, qrbox: { width: 220, height: 220 } },
          (decodedText) => {
            if (cancelled || qrSubmittingRef.current) return;
            setScannerOpen(false);
            void stopQrScanner().then(() => {
              void handleVerifyQrPayout(decodedText);
            });
          },
          () => {
            // Ignore per-frame decode misses
          }
        );
      } catch (err) {
        if (!cancelled) {
          setScannerError(
            err instanceof Error
              ? err.message
              : "Camera permission denied or unavailable. Enable camera access and try again."
          );
          setScannerOpen(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      void stopQrScanner();
    };
  }, [scannerOpen, qrFacingMode, stopQrScanner, handleVerifyQrPayout]);

  function handleOtpChange(index: number, rawVal: string) {
    const cleaned = rawVal.replace(/\D/g, "");
    if (!cleaned) {
      setOtpDigits((prev) => {
        const next = [...prev];
        next[index] = "";
        return next;
      });
      return;
    }

    if (cleaned.length > 1) {
      const sliced = cleaned.slice(0, 4).split("");
      const next = ["", "", "", ""];
      for (let i = 0; i < sliced.length; i += 1) next[i] = sliced[i];
      setOtpDigits(next);
      const focusIdx = Math.min(3, sliced.length - 1);
      otpRefs.current[focusIdx]?.focus();
      return;
    }

    setOtpDigits((prev) => {
      const next = [...prev];
      next[index] = cleaned;
      return next;
    });
    if (index < 3) {
      otpRefs.current[index + 1]?.focus();
    }
  }

  function handleOtpKeyDown(
    index: number,
    e: React.KeyboardEvent<HTMLInputElement>
  ) {
    if (e.key === "Backspace" && !otpDigits[index] && index > 0) {
      otpRefs.current[index - 1]?.focus();
    }
  }

  async function handleCompleteDelivery() {
    if (!activeOrder || !/^\d{4}$/.test(otpValue)) {
      setError("Enter the customer's exact 4-digit Delivery OTP.");
      return;
    }
    setBusyId(activeOrder.id);
    setError(null);
    try {
      const res = await fetch(`/api/orders/${activeOrder.id}/verify-otp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ delivery_otp: otpValue }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "OTP verification failed.");
      completingOrderIdRef.current = activeOrder.id;
      setOtpDigits(["", "", "", ""]);
      setQrReceipt(null);
      let completedMsg = `Delivered. Earned ${formatINR(
        activeOrder.delivery_base_paise ?? activeOrder.delivery_fee_paise
      )} instantly.`;
      if (await maybeGoOfflineAfterDelivery()) {
        completedMsg += " You are now Offline.";
      }
      setActionMsg(completedMsg);
      await Promise.all([loadJobs(), loadEarnings()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to complete order.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleSignOut() {
    if (activeOrder) {
      setError(
        `Complete your active delivery (${activeOrder.order_code}) before logging out.`
      );
      return;
    }
    const res = await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    }).catch(() => null);
    if (res && res.status === 409) {
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      setError(
        json.error ?? "Complete your active delivery before logging out."
      );
      return;
    }
    try {
      await createSupabaseBrowserClient().auth.signOut();
    } catch {
      // Ignore
    }
    setMe(null);
    setJobsLoaded(false);
    window.location.replace("/login?next=/driver");
  }

  const stats = useMemo(() => {
    const todayIst = getTodayIstDateString();
    let todayEarningsPaise = 0;
    let completedTrips = 0;
    let travelCompPaise = 0;

    for (const row of wallet?.ledger ?? []) {
      const rowDay = getIstDateString(row.created_at);
      if (row.entry_type === "DRIVER_EARNING") {
        completedTrips += 1;
        if (rowDay === todayIst) todayEarningsPaise += row.amount_paise;
      } else if (row.entry_type === "TRAVEL_COMP") {
        travelCompPaise += row.amount_paise;
        if (rowDay === todayIst) todayEarningsPaise += row.amount_paise;
      }
    }

    return {
      todayEarningsPaise,
      completedTrips,
      travelCompPaise,
      walletBalancePaise: wallet?.cached_balance_paise ?? 0,
    };
  }, [wallet]);

  if (!authLoaded) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-white text-sm font-medium text-[#686B78]">
        Loading Food Direct Partner...
      </div>
    );
  }

  if (!me) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-white px-4 text-[#111827]">
        <div className="w-full max-w-md space-y-4 rounded-2xl border border-[#EAECEF] bg-white p-6 text-center">
          <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-[#F4F5F7] text-[#111827]">
            <Bike className="size-6 text-[#00A859]" />
          </div>
          <h1 className="text-xl font-extrabold tracking-tight text-[#111827]">
            Food Direct Partner — Delivery
          </h1>
          <p className="text-[13px] leading-relaxed text-[#686B78]">
            {devBypassEnabled
              ? "Sign in with your registered rider mobile number (+919000000003) to accept pickups and settle Counter QR payouts."
              : "Sign in with your registered delivery partner account to apply or manage deliveries."}
          </p>
          <Link
            href="/login?next=/driver"
            className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#00A859] px-4 text-sm font-bold text-white transition-colors hover:bg-[#008F4C]"
          >
            <span>Sign In as Driver</span>
            <ArrowRight className="size-4" />
          </Link>
        </div>
      </div>
    );
  }

  if (me.user.driver_status !== "APPROVED") {
    return (
      <PartnerVerificationGate
        partnerType="DRIVER"
        status={me.user.driver_status ?? "NOT_APPLIED"}
        rejectionReason={me.user.driver_rejection_reason}
        userLabel={me.user.full_name ?? me.user.email ?? me.user.phone}
        onRefresh={loadMe}
        onSignOut={handleSignOut}
      />
    );
  }

  const stageIndex = activeOrder ? getActiveStageIndex(activeOrder.status) : -1;

  return (
    <div className="min-h-dvh bg-white text-[#111827]">
      {/* Compact Sticky Top Bar */}
      <header className="sticky top-0 z-20 border-b border-[#EAECEF] bg-white">
        <div className="mx-auto flex h-14 w-full max-w-md items-center justify-between gap-2 px-4 lg:max-w-5xl">
          <div className="flex min-w-0 items-center gap-2.5">
            <BrandLogo size={32} priority />
            <div className="min-w-0">
              <p className="truncate text-[14px] font-extrabold tracking-tight text-[#111827]">
                Food Direct Partner
              </p>
              <p className="truncate text-[11px] font-medium text-[#686B78] tabular-nums">
                {me.user.full_name ?? "Delivery Partner"} • {me.user.phone}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Link
              href="/app"
              className="hidden h-8 items-center gap-1 rounded-full border border-[#EAECEF] bg-white px-2.5 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7] sm:inline-flex"
            >
              <ShoppingBag className="size-3.5 text-[#00A859]" />
              <span>Customer</span>
            </Link>
            {/* Online / Offline Toggle Pill */}
            <button
              type="button"
              disabled={
                !jobsLoaded || togglingOnline || (isOnline && Boolean(activeOrder))
              }
              title={
                !jobsLoaded
                  ? "Checking duty status..."
                  : isOnline && activeOrder
                    ? "Complete your active delivery before going offline"
                    : undefined
              }
              onClick={() => void handleToggleOnline()}
              className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-bold transition-colors ${
                !jobsLoaded
                  ? "cursor-wait border border-[#EAECEF] bg-[#F4F5F7] text-[#686B78]"
                  : isOnline && activeOrder
                    ? "cursor-not-allowed bg-[#00A859] text-white opacity-90"
                    : isOnline
                      ? "bg-[#00A859] text-white hover:bg-[#008F4C]"
                      : "border border-[#EAECEF] bg-[#F4F5F7] text-[#686B78] hover:text-[#111827]"
              }`}
            >
              {isOnline && activeOrder ? (
                <Lock className="size-3.5" />
              ) : (
                <span
                  className={`size-2 rounded-full ${
                    !jobsLoaded
                      ? "animate-pulse bg-[#94A3B8]"
                      : isOnline
                        ? "bg-white"
                        : "bg-[#686B78]"
                  }`}
                />
              )}
              <span>
                {!jobsLoaded
                  ? "Checking..."
                  : togglingOnline
                    ? "Updating"
                    : isOnline
                      ? "Online"
                      : "Offline"}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void handleEnableAlerts()}
              aria-label="Enable dispatch alerts"
              className={`flex size-8 items-center justify-center rounded-full border transition-colors ${
                alertsEnabled
                  ? "border-[#00A859]/30 bg-[#00A859]/10 text-[#00A859]"
                  : "border-[#EAECEF] bg-[#F4F5F7] text-[#111827] hover:bg-[#EAECEF]"
              }`}
            >
              {alertsEnabled ? (
                <BellRing className="size-4" />
              ) : (
                <Bell className="size-4" />
              )}
            </button>

            <button
              type="button"
              onClick={() => void handleSignOut()}
              aria-label={activeOrder ? "Logout locked during active delivery" : "Sign out"}
              title={
                activeOrder
                  ? `Complete your active delivery (${activeOrder.order_code}) before logging out.`
                  : "Sign out"
              }
              className={`inline-flex h-8 items-center gap-1 rounded-full border px-2.5 text-[12px] font-semibold transition-colors ${
                activeOrder
                  ? "border-[#EAECEF] bg-[#F4F5F7] text-[#686B78] opacity-80"
                  : "border-[#EAECEF] bg-white text-[#111827] hover:bg-[#F4F5F7]"
              }`}
            >
              {activeOrder ? (
                <Lock className="size-3.5 text-[#FF2E7E]" />
              ) : (
                <LogOut className="size-3.5" />
              )}
              <span className="hidden sm:inline">
                {activeOrder ? "Locked" : "Sign Out"}
              </span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-md space-y-5 px-4 py-5 lg:max-w-5xl">
        {/* Top Summary Strip */}
        <section className="grid grid-cols-3 gap-2.5 sm:gap-3">
          <div className="rounded-2xl border border-[#EAECEF] bg-white p-3.5">
            <p className="text-[11px] font-semibold text-[#686B78]">
              Today&apos;s Earnings
            </p>
            <p className="mt-1 text-lg font-extrabold tracking-tight text-[#111827] tabular-nums sm:text-xl">
              {formatINR(stats.todayEarningsPaise)}
            </p>
          </div>

          <div className="rounded-2xl border border-[#EAECEF] bg-white p-3.5">
            <p className="text-[11px] font-semibold text-[#686B78]">
              Completed Trips
            </p>
            <p className="mt-1 text-lg font-extrabold tracking-tight text-[#111827] tabular-nums sm:text-xl">
              {stats.completedTrips}
            </p>
          </div>

          <div className="rounded-2xl border border-[#EAECEF] bg-white p-3.5">
            <p className="text-[11px] font-semibold text-[#686B78]">
              Settled Wallet
            </p>
            <p className="mt-1 text-lg font-extrabold tracking-tight text-[#1BA672] tabular-nums sm:text-xl">
              {formatINR(stats.walletBalancePaise)}
            </p>
          </div>
        </section>

        {/* Global GPS Status & Retry Bar while Online */}
        {jobsLoaded && (isOnline || Boolean(activeOrder)) && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] px-3.5 py-2 text-[12px]">
            <div className="flex items-center gap-2 font-semibold text-[#111827]">
              <span
                className={`size-2 shrink-0 rounded-full ${
                  gpsShareStatus === "sharing"
                    ? "animate-pulse bg-[#1BA672]"
                    : gpsShareStatus === "denied" || gpsShareStatus === "error"
                      ? "bg-[#D32F2F]"
                      : "bg-[#D97706]"
                }`}
              />
              <span>
                {gpsShareStatus === "sharing"
                  ? activeOrder
                    ? `Live GPS sharing active${
                        gpsAccuracyMeters ? ` (±${gpsAccuracyMeters}m)` : ""
                      }`
                    : `Live GPS active${
                        gpsAccuracyMeters ? ` (±${gpsAccuracyMeters}m)` : ""
                      }`
                  : gpsShareStatus === "denied"
                    ? "GPS permission denied — enable location services"
                    : gpsShareStatus === "error"
                      ? "GPS signal unavailable"
                      : gpsShareStatus === "paused"
                        ? "GPS paused — retrying"
                        : "Acquiring GPS fix..."}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleRetryGps()}
              className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-bold transition-colors ${
                gpsShareStatus === "sharing"
                  ? "border-[#EAECEF] bg-white text-[#111827] hover:bg-[#EAECEF]/50"
                  : "border-[#D32F2F]/35 bg-white text-[#D32F2F] hover:bg-red-50"
              }`}
            >
              <RefreshCw className="size-3" />
              <span>
                {gpsShareStatus === "sharing" ? "Refresh GPS" : "Retry GPS"}
              </span>
            </button>
          </div>
        )}

        {/* Active Delivery Lock Notice */}
        {activeOrder && isOnline && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] px-3.5 py-2.5 text-[12px]">
            <div className="flex items-center gap-2 font-semibold text-[#111827]">
              <Lock className="size-3.5 shrink-0 text-[#FF2E7E]" />
              <span>Complete your active delivery before going offline</span>
            </div>
            <label className="flex cursor-pointer items-center gap-2 font-semibold text-[#686B78]">
              <input
                type="checkbox"
                checked={goOfflineAfterDelivery}
                onChange={(e) => setGoOfflineAfterDelivery(e.target.checked)}
                className="size-3.5 accent-[#00A859]"
              />
              <span>Go offline after delivery</span>
            </label>
          </div>
        )}

        {actionMsg && (
          <div className="flex items-center gap-2 rounded-xl border border-[#1BA672]/25 bg-[#1BA672]/10 px-4 py-3 text-[13px] font-semibold text-[#111827]">
            <CheckCircle2 className="size-4 shrink-0 text-[#1BA672]" />
            <span>{actionMsg}</span>
          </div>
        )}

        {error && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-4 py-3 text-[13px] font-semibold text-[#D32F2F]">
            <div className="flex min-w-0 items-center gap-2">
              <AlertTriangle className="size-4 shrink-0" />
              <span>{error}</span>
            </div>
            {errorIsGps && (
              <button
                type="button"
                onClick={() => void handleRetryGps()}
                className="shrink-0 rounded-lg border border-[#D32F2F]/35 bg-white px-2.5 py-1 text-[11px] font-bold text-[#D32F2F] hover:bg-[#D32F2F]/5"
              >
                Retry GPS
              </button>
            )}
          </div>
        )}

        {/* Instant Settlement Receipt Banner */}
        {qrReceipt && (
          <div className="rounded-2xl border border-[#1BA672]/30 bg-[#1BA672]/10 p-5 text-center">
            <CheckCircle2 className="mx-auto size-8 text-[#1BA672]" />
            <p className="mt-2 text-lg font-extrabold tracking-tight text-[#111827] tabular-nums">
              {formatINR(qrReceipt.amount_paise)} Paid Instantly
            </p>
            <p className="mt-0.5 text-[13px] font-semibold text-[#111827]">
              {qrReceipt.restaurant_name} •{" "}
              <span className="font-mono tabular-nums">
                {qrReceipt.order_code}
              </span>
            </p>
            <p className="mt-1 font-mono text-[11px] text-[#686B78] tabular-nums">
              Ref: {qrReceipt.pg_transfer_ref ?? "SETTLED"}
            </p>
            <button
              type="button"
              onClick={() => setQrReceipt(null)}
              className="mt-4 h-11 w-full rounded-xl bg-[#00A859] text-sm font-bold text-white hover:bg-[#008F4C]"
            >
              Continue to Customer Drop
            </button>
          </div>
        )}

        {/* Responsive 2-column desktop layout / single-column mobile */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left Column: Active Delivery Flow + Available Pickups */}
          <div className="space-y-5 lg:col-span-7">
            {activeOrder && (
              <section className="rounded-2xl border border-[#EAECEF] bg-white p-4 sm:p-5">
                {/* Order Header */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EAECEF] pb-3.5">
                  <div>
                    <p className="text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
                      Active Delivery
                    </p>
                    <p className="font-mono text-[16px] font-extrabold text-[#111827] tabular-nums">
                      {activeOrder.order_code}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {activeOrder.merchant_ready_at &&
                      activeOrder.status !== "OUT_FOR_DELIVERY" && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[#1BA672]/15 px-2.5 py-1 text-[11px] font-bold text-[#1BA672]">
                          <CheckCircle2 className="size-3" />
                          Food Ready
                        </span>
                      )}
                    {gpsShareStatus === "sharing" && (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-[#1BA672]/10 px-2.5 py-1 text-[11px] font-bold text-[#1BA672]">
                        <span className="size-1.5 animate-pulse rounded-full bg-[#1BA672]" />
                        Sharing live GPS with customer
                      </span>
                    )}
                    {(gpsShareStatus === "paused" ||
                      gpsShareStatus === "error") && (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FEF3C7] px-2.5 py-1 text-[11px] font-bold text-[#B45309]">
                        <span className="size-1.5 rounded-full bg-[#D97706]" />
                        GPS paused — retrying
                      </span>
                    )}
                    <span className="rounded-full bg-[#00A859]/10 px-2.5 py-1 text-[11px] font-bold text-[#00A859]">
                      {activeOrder.status.replaceAll("_", " ")}
                    </span>
                  </div>
                </div>

                {(gpsShareStatus === "denied" || gpsShareStatus === "error") && (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-3 py-2 text-[12px] font-medium text-[#D32F2F]">
                    <span>
                      {gpsShareStatus === "denied"
                        ? "GPS permission denied — enable location in browser settings to share live arrival with the customer."
                        : "GPS signal unavailable — check device location services and retry."}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        lastGpsSentAtRef.current = 0;
                        lastGpsSentCoordsRef.current = null;
                        setGpsShareStatus("idle");
                        setGpsRetryTick((n) => n + 1);
                      }}
                      className="shrink-0 rounded-lg border border-[#D32F2F]/35 bg-white px-2.5 py-1 text-[11px] font-bold text-[#D32F2F] hover:bg-[#D32F2F]/5"
                    >
                      Retry GPS
                    </button>
                  </div>
                )}

                {/* 3-Stage Stepper Timeline */}
                <div className="mt-4 grid grid-cols-3 gap-2">
                  {[
                    { label: "1. Pickup", idx: 0 },
                    { label: "2. Counter QR", idx: 1 },
                    { label: "3. Deliver OTP", idx: 2 },
                  ].map((step) => {
                    const done = stageIndex > step.idx;
                    const current = stageIndex === step.idx;
                    return (
                      <div key={step.label} className="space-y-1.5">
                        <div
                          className={`h-1.5 w-full rounded-full ${
                            done || current ? "bg-[#00A859]" : "bg-[#EAECEF]"
                          }`}
                        />
                        <p
                          className={`text-[11px] font-bold ${
                            current
                              ? "text-[#00A859]"
                              : done
                                ? "text-[#1BA672]"
                                : "text-[#686B78]"
                          }`}
                        >
                          {step.label}
                        </p>
                      </div>
                    );
                  })}
                </div>

                {/* Stage 1: Assigned — Pickup */}
                {activeOrder.status === "DRIVER_ASSIGNED" && (
                  <div className="mt-4 space-y-4">
                    <div className="rounded-xl border border-[#EAECEF] bg-[#F4F5F7] p-4">
                      <p className="text-[11px] font-bold text-[#686B78] uppercase">
                        Pickup Restaurant
                      </p>
                      <p className="mt-1 text-[16px] font-extrabold text-[#111827]">
                        {activeOrder.restaurant?.name ?? "Restaurant"}
                      </p>
                      <p className="mt-0.5 text-[13px] text-[#686B78]">
                        {activeOrder.restaurant?.address}
                      </p>
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#EAECEF] pt-3 text-[12px]">
                        <span className="font-bold text-[#111827] tabular-nums">
                          Counter Bill:{" "}
                          {formatINR(
                            activeOrder.food_base_paise ??
                              activeOrder.food_subtotal_paise
                          )}
                        </span>
                        <span className="font-bold text-[#00A859] tabular-nums">
                          Your Fee:{" "}
                          {formatINR(
                            activeOrder.delivery_base_paise ??
                              activeOrder.delivery_fee_paise
                          )}
                          {(activeOrder.tip_paise ?? 0) > 0
                            ? ` + ${formatINR(activeOrder.tip_paise ?? 0)} Tip`
                            : ""}
                        </span>
                      </div>
                    </div>

                    {activeOrder.restaurant && (
                      <a
                        href={`https://www.google.com/maps/dir/?api=1&destination=${activeOrder.restaurant.lat},${activeOrder.restaurant.lng}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-[#EAECEF] bg-white text-[13px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
                      >
                        <Navigation className="size-4 text-[#00A859]" />
                        <span>Navigate to Restaurant</span>
                        <ExternalLink className="size-3.5 text-[#686B78]" />
                      </a>
                    )}

                    {(() => {
                      const restEffectiveLimit =
                        80 +
                        Math.min(
                          Math.max(0, Math.round(gpsAccuracyMeters ?? 0)),
                          35
                        );
                      const withinRestaurant =
                        devBypassEnabled ||
                        (restDistanceMeters !== null &&
                          restDistanceMeters <= restEffectiveLimit);
                      const accDisplay =
                        gpsAccuracyMeters !== null && gpsAccuracyMeters > 0
                          ? gpsAccuracyMeters
                          : null;
                      const outOfRange =
                        restDistanceMeters !== null && !withinRestaurant;
                      return (
                        <div className="space-y-2">
                          <div className="flex flex-wrap items-center gap-2 text-[11px]">
                            <span
                              className={`rounded-full px-2.5 py-0.5 font-bold tabular-nums ${
                                withinRestaurant
                                  ? "bg-[#1BA672]/15 text-[#0F8A65]"
                                  : "bg-[#FF2E7E]/10 text-[#FF2E7E]"
                              }`}
                            >
                              {restDistanceMeters !== null
                                ? withinRestaurant
                                  ? `${restDistanceMeters}m away — within 80m of ${activeOrder.restaurant?.name ?? "restaurant"}${accDisplay !== null ? ` (GPS ±${accDisplay}m, limit ${restEffectiveLimit}m)` : ""}`
                                  : `${restDistanceMeters}m away — move within 80m (${accDisplay !== null ? `GPS ±${accDisplay}m, ` : ""}limit ${restEffectiveLimit}m)`
                                : "Checking distance to restaurant..."}
                            </span>
                          </div>
                          <button
                            type="button"
                            disabled={busyId === activeOrder.id}
                            onClick={() => void handleArrive(activeOrder.id)}
                            className={`h-12 w-full rounded-xl text-[14px] font-bold transition-colors disabled:opacity-50 ${
                              outOfRange
                                ? "border border-[#F59E0B]/40 bg-[#FEF3C7] text-[#92400E] hover:bg-[#FDE68A]"
                                : "bg-[#00A859] text-white hover:bg-[#008F4C]"
                            }`}
                          >
                            {busyId === activeOrder.id
                              ? "Verifying GPS..."
                              : outOfRange
                                ? "Re-check GPS & Arrive"
                                : "I Have Arrived at Restaurant"}
                          </button>
                        </div>
                      );
                    })()}
                  </div>
                )}

                {/* Stage 2: At Restaurant (or QR payout retry lock / awaiting pickup photo) — Pickup Checklist + Photo 1 + Counter QR */}
                {(activeOrder.status === "DRIVER_AT_RESTAURANT" ||
                  activeOrder.status === "QR_SCANNED_PAID") && (
                  <div className="mt-4 space-y-4">
                    {/* Photo 1: Mandatory Live-Camera Restaurant Pickup + Bill Photo */}
                    <div className="space-y-2.5 rounded-xl border border-[#00A859]/30 bg-[#00A859]/5 p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <p className="text-[12px] font-extrabold text-[#111827]">
                            Photo 1: Pickup + Printed Bill (Required)
                          </p>
                          <p className="text-[11px] text-[#686B78]">
                            Verify {activeOrder.item_count} items + bill before
                            sealing
                          </p>
                        </div>
                        {activeOrder.pickup_bill_photo_url && (
                          <span className="rounded-full bg-[#1BA672]/15 px-2 py-0.5 text-[10px] font-extrabold text-[#1BA672]">
                            Saved
                          </span>
                        )}
                      </div>

                      {activeOrder.pickup_bill_photo_url && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={activeOrder.pickup_bill_photo_url}
                          alt="Pickup bill verification"
                          className="h-32 w-full rounded-xl border border-[#EAECEF] object-cover"
                        />
                      )}

                      <button
                        type="button"
                        onClick={() => setCameraMode("pickup")}
                        className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#111827] text-[13px] font-bold text-white hover:bg-[#111827]/90"
                      >
                        <Camera className="size-4" />
                        <span>
                          {activeOrder.pickup_bill_photo_url
                            ? "Retake Pickup + Bill Photo"
                            : "Take Live Photo: Closed Bag + Bill"}
                        </span>
                      </button>

                      {activeOrder.status === "QR_SCANNED_PAID" &&
                        !activeOrder.pickup_bill_photo_url && (
                          <p className="text-[11px] font-bold text-[#D32F2F]">
                            Counter payment settled! Capture the Pickup + Bill
                            photo above to unlock OUT_FOR_DELIVERY.
                          </p>
                        )}
                    </div>

                    <div className="rounded-xl border border-[#EAECEF] bg-white p-3.5">
                      <p className="text-[11px] font-bold text-[#686B78] uppercase">
                        Pickup Checklist ({activeOrder.item_count} items)
                      </p>
                      {(activeOrder.items ?? []).length === 0 ? (
                        <p className="mt-1 text-[13px] text-[#686B78]">
                          Confirm sealed parcel with{" "}
                          {activeOrder.restaurant?.name ?? "restaurant staff"}.
                        </p>
                      ) : (
                        <ul className="mt-2 divide-y divide-[#EAECEF]">
                          {(activeOrder.items ?? []).map((item) => (
                            <li
                              key={item.id}
                              className="flex items-center justify-between py-2 text-[13px]"
                            >
                              <span className="font-semibold text-[#111827]">
                                {item.item_name_snapshot}
                              </span>
                              <span className="rounded-md bg-[#F4F5F7] px-2 py-0.5 font-bold text-[#111827] tabular-nums">
                                × {item.qty}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>

                    <div className="space-y-3 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] p-4">
                      <div className="flex items-center gap-2">
                        <span className="flex size-8 items-center justify-center rounded-lg bg-[#00A859]/10 text-[#00A859]">
                          <QrCode className="size-4" />
                        </span>
                        <div>
                          <p className="text-[13px] font-extrabold text-[#111827]">
                            Scan Restaurant Counter QR
                          </p>
                          <p className="text-[11px] text-[#686B78] tabular-nums">
                            Instant payout of{" "}
                            {formatINR(
                              activeOrder.food_base_paise ??
                                activeOrder.food_subtotal_paise
                            )}{" "}
                            directly to restaurant
                          </p>
                        </div>
                      </div>

                      {!scannerOpen ? (
                        <button
                          type="button"
                          disabled={busyId === activeOrder.id}
                          onClick={() => void handleOpenQrScanner()}
                          className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#00A859] text-[14px] font-bold text-white transition-colors hover:bg-[#008F4C] disabled:opacity-50"
                        >
                          <Camera className="size-4" />
                          <span>
                            {busyId === activeOrder.id
                              ? "Verifying QR & GPS..."
                              : `Scan Counter QR & Pay ${formatINR(
                                  activeOrder.food_base_paise ??
                                    activeOrder.food_subtotal_paise
                                )}`}
                          </span>
                        </button>
                      ) : (
                        <div className="space-y-2">
                          <div
                            id="fd-driver-qr-reader"
                            className="overflow-hidden rounded-xl border border-[#EAECEF] bg-black"
                          />
                          <div className="flex gap-2">
                            {hasMultipleCameras && (
                              <button
                                type="button"
                                onClick={() =>
                                  setQrFacingMode((prev) =>
                                    prev === "environment"
                                      ? "user"
                                      : "environment"
                                  )
                                }
                                className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#EAECEF] bg-white text-[13px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
                              >
                                <RefreshCw className="size-4" />
                                <span>
                                  {qrFacingMode === "environment"
                                    ? "Switch to Front"
                                    : "Switch to Rear"}
                                </span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setScannerOpen(false);
                                void stopQrScanner();
                              }}
                              className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#EAECEF] bg-white text-[13px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
                            >
                              <X className="size-4" />
                              <span>Close Camera</span>
                            </button>
                          </div>
                        </div>
                      )}

                      {scannerError && (
                        <div className="space-y-2 rounded-lg border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-3 py-2.5 text-[12px] font-medium text-[#D32F2F]">
                          <p>{scannerError}</p>
                          <a
                            href={ESCALATION_DESK_TEL}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#D32F2F]/35 bg-white px-2.5 text-[11px] font-bold text-[#D32F2F] hover:bg-red-50"
                          >
                            <Phone className="size-3.5" />
                            <span>
                              Call Escalation Desk ({ESCALATION_DESK_PHONE})
                            </span>
                          </a>
                        </div>
                      )}

                      {devBypassEnabled && (
                        <div className="space-y-2 border-t border-[#EAECEF] pt-3">
                          <p className="text-[11px] font-bold text-[#686B78]">
                            Dev Mode: Manual QR Paste
                          </p>
                          <input
                            value={qrInput}
                            onChange={(e) => setQrInput(e.target.value)}
                            placeholder="fd://pay?mid=...&v=1&sig=..."
                            className="h-11 w-full rounded-xl border border-[#EAECEF] bg-white px-3 font-mono text-[12px] text-[#111827] placeholder:text-[#686B78] focus:border-[#00A859] focus:outline-none"
                          />
                          <button
                            type="button"
                            disabled={
                              busyId === activeOrder.id || !qrInput.trim()
                            }
                            onClick={() => void handleVerifyQrPayout()}
                            className="h-10 w-full rounded-xl bg-[#111827] text-[13px] font-bold text-white tabular-nums transition-colors hover:bg-[#111827]/90 disabled:opacity-50"
                          >
                            Verify Pasted QR &amp; Pay{" "}
                            {formatINR(
                              activeOrder.food_base_paise ??
                                activeOrder.food_subtotal_paise
                            )}
                          </button>
                        </div>
                      )}

                      {qrTimeoutRefId && (
                        <div className="space-y-2 rounded-xl border border-[#FF2E7E]/30 bg-white p-3 text-[12px] font-medium text-[#111827]">
                          <p>
                            <AlertTriangle className="mr-1.5 inline size-4 text-[#FF2E7E]" />
                            Bank server slow — support alerted (Ref:{" "}
                            <span className="font-mono font-bold tabular-nums">
                              {qrTimeoutRefId}
                            </span>
                            ). We&apos;ll automatically update as soon as payout
                            settles.
                          </p>
                          <a
                            href={ESCALATION_DESK_TEL}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#D32F2F]/35 bg-white px-2.5 text-[11px] font-bold text-[#D32F2F] hover:bg-red-50"
                          >
                            <Phone className="size-3.5" />
                            <span>
                              Call Escalation Desk ({ESCALATION_DESK_PHONE})
                            </span>
                          </a>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Stage 3: En Route to Customer — 50m Geofence + Handover Photo 2 + Dispute Photo 3 + 3-Min Deadlock Timer */}
                {activeOrder.status === "OUT_FOR_DELIVERY" &&
                  (() => {
                    const customerTelHref = sanitizeTelHref(
                      activeOrder.customer_phone
                    );
                    const hasHandoverPhoto = Boolean(
                      activeOrder.handover_photo_url
                    );
                    const arrivedIso =
                      activeOrder.driver_arrived_at ??
                      activeOrder.handover_photo_meta?.captured_at ??
                      null;
                    const arrivedMs = arrivedIso
                      ? Date.parse(arrivedIso)
                      : Number.NaN;
                    const elapsedMs = Number.isFinite(arrivedMs)
                      ? Math.max(0, nowTick - arrivedMs)
                      : 0;
                    const remainingSecs = Math.max(
                      0,
                      Math.ceil((180_000 - elapsedMs) / 1000)
                    );
                    const timerExpired =
                      hasHandoverPhoto &&
                      Number.isFinite(arrivedMs) &&
                      remainingSecs === 0;
                    const timerText = `${String(
                      Math.floor(remainingSecs / 60)
                    ).padStart(2, "0")}:${String(remainingSecs % 60).padStart(
                      2,
                      "0"
                    )}`;
                    const bypassClientGps = devBypassEnabled;
                    const effectiveLimitMeters =
                      50 +
                      Math.min(
                        Math.max(0, Math.round(gpsAccuracyMeters ?? 0)),
                        35
                      );
                    const within50m =
                      bypassClientGps ||
                      (dropDistanceMeters !== null &&
                        dropDistanceMeters <= effectiveLimitMeters);

                    const needsDisputePhoto =
                      activeOrder.handover_mode === "DOORSTEP_ISSUE_OTP" &&
                      !activeOrder.dispute_open_bag_photo_url;
                    const isGateDropWaived =
                      activeOrder.handover_mode === "GATE_DROP_WAIVED";

                    return (
                      <div className="mt-4 space-y-4">
                        <div className="rounded-xl border border-[#EAECEF] bg-[#F4F5F7] p-4">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-[11px] font-bold text-[#686B78] uppercase">
                              Customer Drop Address
                            </p>
                            {activeOrder.customer_name && (
                              <span className="truncate text-[12px] font-bold text-[#111827]">
                                {activeOrder.customer_name}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 space-y-1">
                            {hasStructuredAddress(activeOrder) ? (
                              <div className="rounded-lg border border-[#EAECEF] bg-white p-2.5 text-[12px] text-[#111827]">
                                <p className="font-extrabold">
                                  {activeOrder.house_flat_no}
                                  {activeOrder.building_street
                                    ? `, ${activeOrder.building_street}`
                                    : ""}
                                </p>
                                {activeOrder.landmark && (
                                  <p className="font-semibold text-[#008F4C]">
                                    Landmark: {activeOrder.landmark}
                                  </p>
                                )}
                                <p className="text-[#686B78]">
                                  {[
                                    activeOrder.area_locality,
                                    activeOrder.city,
                                    activeOrder.pincode,
                                  ]
                                    .filter(Boolean)
                                    .join(", ")}
                                </p>
                              </div>
                            ) : (
                              <p className="flex items-start gap-1.5 text-[14px] font-bold text-[#111827]">
                                <MapPin className="mt-0.5 size-4 shrink-0 text-[#00A859]" />
                                <span>{activeOrder.delivery_address}</span>
                              </p>
                            )}
                            <span className="inline-flex rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-[#111827] ring-1 ring-[#EAECEF]">
                              {formatAccuracyBadge(
                                activeOrder.delivery_accuracy_m,
                                activeOrder.location_source
                              )}
                            </span>
                          </div>
                          <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
                            <span
                              className={`rounded-full px-2.5 py-0.5 font-bold tabular-nums ${
                                within50m
                                  ? "bg-[#1BA672]/15 text-[#0F8A65]"
                                  : "bg-[#FF2E7E]/10 text-[#FF2E7E]"
                              }`}
                            >
                              {dropDistanceMeters !== null
                                ? `${dropDistanceMeters}m from drop pin`
                                : "Acquiring GPS..."}
                              {gpsAccuracyMeters !== null && gpsAccuracyMeters > 0
                                ? ` (±${gpsAccuracyMeters}m)`
                                : ""}
                              {!within50m
                                ? ` (move within ${effectiveLimitMeters}m)`
                                : ""}
                            </span>
                          </div>
                          <div className="mt-3 flex flex-wrap gap-2">
                            {!isNullIsland(
                              activeOrder.delivery_lat,
                              activeOrder.delivery_lng
                            ) && (
                              <a
                                href={buildGoogleMapsTwoWheelerUrl(
                                  activeOrder.delivery_lat,
                                  activeOrder.delivery_lng
                                )}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#EAECEF] bg-white px-3 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
                              >
                                <Navigation className="size-3.5 text-[#00A859]" />
                                <span>Open in Google Maps</span>
                              </a>
                            )}
                            {customerTelHref ? (
                              <a
                                href={customerTelHref}
                                className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#111827] px-3 text-[12px] font-bold text-white hover:bg-[#111827]/90"
                              >
                                <Phone className="size-3.5" />
                                <span>Call Customer</span>
                              </a>
                            ) : (
                              <a
                                href={ESCALATION_DESK_TEL}
                                className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#EAECEF] bg-white px-3 text-[12px] font-bold text-[#111827]"
                              >
                                <Headphones className="size-3.5 text-[#686B78]" />
                                <span>Desk: {ESCALATION_DESK_PHONE}</span>
                              </a>
                            )}
                          </div>
                        </div>

                        {/* Photo 2: Mandatory Doorstep Handover Photo (50m geofenced) */}
                        <div className="space-y-2.5 rounded-xl border border-[#00A859]/30 bg-[#00A859]/5 p-3.5">
                          <div className="flex items-center justify-between gap-2">
                            <div>
                              <p className="text-[12px] font-extrabold text-[#111827]">
                                Photo 2: Doorstep Handover (50m Geofence)
                              </p>
                              <p className="text-[11px] text-[#686B78]">
                                Unopened bag only — do not open food lids
                              </p>
                            </div>
                            {hasHandoverPhoto && (
                              <span className="rounded-full bg-[#1BA672]/15 px-2 py-0.5 text-[10px] font-extrabold text-[#1BA672]">
                                Verified
                              </span>
                            )}
                          </div>

                          {activeOrder.handover_photo_url && (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={activeOrder.handover_photo_url}
                              alt="Doorstep handover"
                              className="h-32 w-full rounded-xl border border-[#EAECEF] object-cover"
                            />
                          )}

                          <button
                            type="button"
                            disabled={!within50m}
                            onClick={() => setCameraMode("handover")}
                            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#00A859] text-[13px] font-extrabold text-white hover:bg-[#008F4C] disabled:opacity-50"
                          >
                            <Camera className="size-4" />
                            <span>
                              {hasHandoverPhoto
                                ? "Retake Handover Photo"
                                : within50m
                                  ? "Arrived — Take Handover Photo"
                                  : "Move within 50m to Enable Arrived"}
                            </span>
                          </button>

                          {!hasHandoverPhoto && (() => {
                            const customerNotified =
                              Boolean(activeOrder.driver_arrived_at) ||
                              notifiedOrderIds.has(activeOrder.id);
                            if (customerNotified) {
                              return (
                                <div className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-[#1BA672]/35 bg-[#1BA672]/10 px-3 text-[12px] font-bold text-[#0F8A65]">
                                  <CheckCircle2 className="size-3.5" />
                                  <span>
                                    Customer Notified
                                    {activeOrder.driver_arrived_at
                                      ? ` (${new Date(
                                          activeOrder.driver_arrived_at
                                        ).toLocaleTimeString([], {
                                          hour: "2-digit",
                                          minute: "2-digit",
                                        })})`
                                      : ""}
                                  </span>
                                </div>
                              );
                            }
                            return (
                              <button
                                type="button"
                                disabled={!within50m || busyId === activeOrder.id}
                                onClick={() =>
                                  void handleMarkArrivedAtCustomer(
                                    activeOrder.id
                                  )
                                }
                                className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-[#00A859]/30 bg-white text-[12px] font-bold text-[#008F4C] disabled:opacity-50"
                              >
                                <BellRing className="size-3.5" />
                                <span>
                                  {busyId === activeOrder.id
                                    ? "Notifying..."
                                    : "Notify Customer I'm Here"}
                                </span>
                              </button>
                            );
                          })()}
                        </div>

                        {/* Path 2 Real-Time 1-Tap Dispute Prompt */}
                        {needsDisputePhoto && (
                          <div className="space-y-2.5 rounded-xl border-2 border-[#D32F2F] bg-[#D32F2F]/5 p-4">
                            <p className="text-[13px] font-extrabold text-[#D32F2F]">
                              Customer reported an issue — take 1 photo of the
                              opened bag and restaurant bill
                            </p>
                            <p className="text-[11px] text-[#686B78]">
                              Uploading this photo unlocks the Issue/Return OTP
                              immediately. Your delivery payout is NOT blocked
                              or deducted at the doorstep.
                            </p>
                            <button
                              type="button"
                              onClick={() => setCameraMode("dispute")}
                              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#D32F2F] text-[13px] font-extrabold text-white hover:bg-[#B91C1C]"
                            >
                              <Camera className="size-4" />
                              <span>Take Open-Bag + Bill Photo</span>
                            </button>
                          </div>
                        )}

                        {/* Path 3: Gate Drop Waived */}
                        {isGateDropWaived && (
                          <div className="space-y-2.5 rounded-xl border border-[#00A859]/35 bg-[#00A859]/10 p-4 text-center">
                            <p className="text-[13px] font-extrabold text-[#0F8A65]">
                              Customer selected Gate Drop (OTP Waived)
                            </p>
                            <p className="text-[11px] text-[#111827]">
                              Leave the sealed bag at the gate/door using your
                              GPS-locked handover photo.
                            </p>
                            <button
                              type="button"
                              disabled={busyId === activeOrder.id}
                              onClick={() =>
                                void handleCompleteGateDrop(activeOrder.id)
                              }
                              className="h-12 w-full rounded-xl bg-[#00A859] text-[14px] font-extrabold text-white hover:bg-[#008F4C] disabled:opacity-50"
                            >
                              Complete Gate Drop &amp; Credit{" "}
                              {formatINR(
                                activeOrder.delivery_base_paise ??
                                  activeOrder.delivery_fee_paise
                              )}
                            </button>
                          </div>
                        )}

                        {/* Path 1 & 2: 4-Digit OTP Entry */}
                        {hasHandoverPhoto && !isGateDropWaived && (
                          <div className="space-y-3 rounded-xl border border-[#EAECEF] bg-white p-4 text-center">
                            <p className="text-[13px] font-extrabold text-[#111827]">
                              {activeOrder.handover_mode === "DOORSTEP_ISSUE_OTP"
                                ? "Enter Customer's Issue / Return OTP"
                                : "Enter 4-Digit Customer Delivery OTP"}
                            </p>
                            <p className="text-[11px] text-[#686B78]">
                              {activeOrder.otp_unlocked_at
                                ? "Customer OTP is unlocked — enter it below to complete delivery."
                                : "Waiting for customer to check items & unlock OTP on their app."}
                            </p>

                            <div className="flex items-center justify-center gap-3 py-1">
                              {[0, 1, 2, 3].map((idx) => (
                                <input
                                  key={idx}
                                  ref={(el) => {
                                    otpRefs.current[idx] = el;
                                  }}
                                  type="text"
                                  inputMode="numeric"
                                  maxLength={4}
                                  value={otpDigits[idx]}
                                  onChange={(e) =>
                                    handleOtpChange(idx, e.target.value)
                                  }
                                  onKeyDown={(e) => handleOtpKeyDown(idx, e)}
                                  aria-label={`OTP digit ${idx + 1}`}
                                  className="size-12 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] text-center font-mono text-xl font-extrabold text-[#111827] tabular-nums focus:border-[#00A859] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#00A859]/25"
                                />
                              ))}
                            </div>

                            <button
                              type="button"
                              disabled={
                                busyId === activeOrder.id ||
                                otpValue.length !== 4 ||
                                !activeOrder.otp_unlocked_at
                              }
                              onClick={() => void handleCompleteDelivery()}
                              className="h-12 w-full rounded-xl bg-[#00A859] text-[14px] font-bold text-white tabular-nums transition-colors hover:bg-[#008F4C] disabled:opacity-50"
                            >
                              {busyId === activeOrder.id
                                ? "Completing..."
                                : `Complete Delivery & Credit ${formatINR(
                                    activeOrder.delivery_base_paise ??
                                      activeOrder.delivery_fee_paise
                                  )}`}
                            </button>

                            {/* Path 4: 3-Minute Deadlock Escape Hatch */}
                            <div className="border-t border-[#EAECEF] pt-3">
                              {!timerExpired ? (
                                <p className="text-[11px] font-bold text-[#686B78] tabular-nums">
                                  OTP Deadlock Timer: {timerText} remaining
                                  before escalation unlocks
                                </p>
                              ) : (
                                <div className="space-y-2">
                                  <button
                                    type="button"
                                    disabled={busyId === activeOrder.id}
                                    onClick={() =>
                                      void handleEscalateDeadlock(activeOrder.id)
                                    }
                                    className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-[#D32F2F] text-[12px] font-extrabold text-white hover:bg-[#B91C1C]"
                                  >
                                    <AlertTriangle className="size-4" />
                                    <span>
                                      {activeOrder.deadlock_escalated_at
                                        ? "Escalated — P1 Alert Sent to Admin"
                                        : "Escalate — Customer Not Giving OTP"}
                                    </span>
                                  </button>
                                  <a
                                    href={ESCALATION_DESK_TEL}
                                    className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-[#D32F2F]/30 bg-white text-[12px] font-bold text-[#D32F2F]"
                                  >
                                    <Phone className="size-3.5" />
                                    <span>
                                      Call Escalation Desk:{" "}
                                      {ESCALATION_DESK_PHONE}
                                    </span>
                                  </a>
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}
              </section>
            )}

            {/* Available Pickups Queue (Zomato/Swiggy-Style Cards + Radius-Locked Preview) */}
            <section className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-[16px] font-extrabold tracking-tight text-[#111827]">
                  Available Pickups{" "}
                  <span className="text-[13px] font-semibold text-[#686B78] tabular-nums">
                    (Inside {dispatchConfig.accept_radius_km} km • {actionableJobs.length})
                  </span>
                </h2>
                <button
                  type="button"
                  onClick={() => void loadJobs()}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#EAECEF] bg-white px-3 py-1.5 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
                >
                  <RefreshCw className="size-3.5" />
                  <span>Refresh</span>
                </button>
              </div>

              {!jobsLoaded ? (
                <div className="rounded-2xl border border-dashed border-[#EAECEF] bg-[#F4F5F7]/60 px-4 py-10 text-center">
                  <p className="text-[14px] font-bold text-[#111827]">
                    Checking duty status...
                  </p>
                  <p className="mt-1 text-[12px] text-[#686B78]">
                    Syncing your active trip and nearby pickups.
                  </p>
                </div>
              ) : !isOnline ? (
                <div className="rounded-2xl border border-dashed border-[#EAECEF] bg-[#F4F5F7]/60 px-4 py-10 text-center">
                  <p className="text-[14px] font-bold text-[#111827]">
                    You are currently Offline
                  </p>
                  <p className="mt-1 text-[12px] text-[#686B78]">
                    Switch your duty toggle to Online to start receiving
                    confirmed pickup jobs.
                  </p>
                </div>
              ) : actionableJobs.length === 0 && previewJobs.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[#EAECEF] bg-[#F4F5F7]/60 px-4 py-10 text-center">
                  <p className="text-[14px] font-bold text-[#111827]">
                    No pickups waiting within {dispatchConfig.preview_radius_km} km
                  </p>
                  <p className="mt-1 text-[12px] text-[#686B78]">
                    New orders appear automatically once kitchens confirm stock
                    availability.
                  </p>
                </div>
              ) : (
                <div className="space-y-5">
                  {actionableJobs.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-[#EAECEF] bg-[#F4F5F7]/60 px-4 py-6 text-center">
                      <p className="text-[13px] font-bold text-[#111827]">
                        No pickups inside your {dispatchConfig.accept_radius_km} km zone right now
                      </p>
                      <p className="mt-1 text-[12px] text-[#686B78]">
                        Check nearby locked orders below and move closer to accept.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {actionableJobs.map((job) => {
                        const payoutPaise =
                          job.driver_payout_paise ??
                          job.delivery_base_paise ??
                          job.delivery_fee_paise;
                        return (
                          <div
                            key={job.id}
                            className="space-y-3 rounded-2xl border border-[#EAECEF] bg-white p-4 shadow-sm"
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <p className="font-mono text-[12px] font-bold text-[#686B78] tabular-nums">
                                    {job.order_code}
                                  </p>
                                  {job.merchant_ready_at && (
                                    <span className="inline-flex items-center gap-0.5 rounded-full bg-[#1BA672]/15 px-2 py-0.5 text-[10px] font-bold text-[#1BA672]">
                                      Food Ready
                                    </span>
                                  )}
                                </div>
                                <p className="mt-0.5 truncate text-[16px] font-extrabold text-[#111827]">
                                  {job.restaurant?.name ?? "Restaurant"}
                                </p>
                                <p className="truncate text-[12px] text-[#686B78]">
                                  {job.restaurant?.area ?? job.restaurant?.address}
                                </p>
                              </div>
                              <div className="shrink-0 rounded-xl bg-[#00A859]/10 px-3 py-1.5 text-right">
                                <p className="text-[10px] font-bold tracking-wide text-[#008F4C] uppercase">
                                  Your Payout
                                </p>
                                <p className="text-[18px] leading-tight font-extrabold text-[#00A859] tabular-nums">
                                  {formatINR(payoutPaise)}
                                </p>
                              </div>
                            </div>

                            {/* 3-Column Compact Distance Strip */}
                            <div className="grid grid-cols-3 divide-x divide-[#EAECEF] rounded-xl border border-[#EAECEF] bg-[#F4F5F7]/70 text-center">
                              <div className="px-2 py-2">
                                <p className="text-[10px] font-semibold tracking-wide text-[#686B78] uppercase">
                                  Pickup
                                </p>
                                <p className="mt-0.5 text-[13px] font-extrabold text-[#111827] tabular-nums">
                                  {job.pickup_distance_km !== null &&
                                  job.pickup_distance_km !== undefined
                                    ? `${job.pickup_distance_km.toFixed(1)} km`
                                    : "--"}
                                </p>
                              </div>
                              <div className="px-2 py-2">
                                <p className="text-[10px] font-semibold tracking-wide text-[#686B78] uppercase">
                                  Drop
                                </p>
                                <p className="mt-0.5 text-[13px] font-extrabold text-[#111827] tabular-nums">
                                  {job.drop_distance_km !== null &&
                                  job.drop_distance_km !== undefined
                                    ? `${job.drop_distance_km.toFixed(1)} km`
                                    : `${(job.distance_meters / 1000).toFixed(1)} km`}
                                </p>
                              </div>
                              <div className="px-2 py-2">
                                <p className="text-[10px] font-semibold tracking-wide text-[#686B78] uppercase">
                                  Total
                                </p>
                                <p className="mt-0.5 text-[13px] font-extrabold text-[#00A859] tabular-nums">
                                  {job.total_distance_km !== null &&
                                  job.total_distance_km !== undefined
                                    ? `${job.total_distance_km.toFixed(1)} km`
                                    : "--"}
                                </p>
                              </div>
                            </div>

                            <div className="flex items-center justify-between gap-2 text-[12px] text-[#686B78]">
                              <span className="truncate">
                                <span className="font-semibold text-[#111827]">Drop:</span>{" "}
                                {job.delivery_address}
                              </span>
                              <span className="shrink-0 font-semibold tabular-nums">
                                {job.item_count} {job.item_count === 1 ? "item" : "items"}
                              </span>
                            </div>

                            <button
                              type="button"
                              disabled={Boolean(activeOrder) || busyId === job.id}
                              onClick={() => void handleAcceptJob(job.id)}
                              className="h-12 w-full rounded-xl bg-[#00A859] text-[14px] font-extrabold text-white transition-colors hover:bg-[#008F4C] disabled:opacity-50"
                            >
                              {busyId === job.id
                                ? "Accepting..."
                                : activeOrder
                                  ? "Complete Active Delivery First"
                                  : "Accept Order"}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {previewJobs.length > 0 && (
                    <div className="space-y-3 pt-2">
                      <div className="flex items-center justify-between">
                        <h3 className="text-[14px] font-extrabold text-[#111827]">
                          Nearby Orders — Move Closer to Accept{" "}
                          <span className="text-[12px] font-semibold text-[#686B78] tabular-nums">
                            ({dispatchConfig.accept_radius_km}–{dispatchConfig.preview_radius_km} km • {previewJobs.length})
                          </span>
                        </h3>
                      </div>

                      {previewJobs.map((job) => {
                        const payoutPaise =
                          job.driver_payout_paise ??
                          job.delivery_base_paise ??
                          job.delivery_fee_paise;
                        const acceptRadius =
                          job.accept_radius_km ?? dispatchConfig.accept_radius_km;
                        const distToZone = job.distance_to_zone_km;
                        return (
                          <div
                            key={job.id}
                            className="space-y-3 rounded-2xl border border-[#EAECEF] bg-[#F9FAFB] p-4"
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <p className="font-mono text-[12px] font-bold text-[#686B78] tabular-nums">
                                    {job.order_code}
                                  </p>
                                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                                    <Lock className="size-2.5" />
                                    <span>Preview</span>
                                  </span>
                                </div>
                                <p className="mt-0.5 truncate text-[16px] font-extrabold text-[#111827]">
                                  {job.restaurant?.name ?? "Restaurant"}
                                </p>
                                <p className="truncate text-[12px] text-[#686B78]">
                                  {job.restaurant?.area ?? job.restaurant?.address}
                                </p>
                              </div>
                              <div className="shrink-0 rounded-xl bg-white px-3 py-1.5 text-right ring-1 ring-[#EAECEF]">
                                <p className="text-[10px] font-bold tracking-wide text-[#686B78] uppercase">
                                  Your Payout
                                </p>
                                <p className="text-[18px] leading-tight font-extrabold text-[#111827] tabular-nums">
                                  {formatINR(payoutPaise)}
                                </p>
                              </div>
                            </div>

                            {/* 3-Column Compact Distance Strip */}
                            <div className="grid grid-cols-3 divide-x divide-[#EAECEF] rounded-xl border border-[#EAECEF] bg-white text-center">
                              <div className="px-2 py-2">
                                <p className="text-[10px] font-semibold tracking-wide text-[#686B78] uppercase">
                                  Pickup
                                </p>
                                <p className="mt-0.5 text-[13px] font-extrabold text-amber-700 tabular-nums">
                                  {job.pickup_distance_km !== null &&
                                  job.pickup_distance_km !== undefined
                                    ? `${job.pickup_distance_km.toFixed(1)} km`
                                    : "--"}
                                </p>
                              </div>
                              <div className="px-2 py-2">
                                <p className="text-[10px] font-semibold tracking-wide text-[#686B78] uppercase">
                                  Drop
                                </p>
                                <p className="mt-0.5 text-[13px] font-extrabold text-[#111827] tabular-nums">
                                  {job.drop_distance_km !== null &&
                                  job.drop_distance_km !== undefined
                                    ? `${job.drop_distance_km.toFixed(1)} km`
                                    : `${(job.distance_meters / 1000).toFixed(1)} km`}
                                </p>
                              </div>
                              <div className="px-2 py-2">
                                <p className="text-[10px] font-semibold tracking-wide text-[#686B78] uppercase">
                                  Total
                                </p>
                                <p className="mt-0.5 text-[13px] font-extrabold text-[#111827] tabular-nums">
                                  {job.total_distance_km !== null &&
                                  job.total_distance_km !== undefined
                                    ? `${job.total_distance_km.toFixed(1)} km`
                                    : "--"}
                                </p>
                              </div>
                            </div>

                            <div className="flex items-center justify-between gap-2 text-[12px] text-[#686B78]">
                              <span className="truncate">
                                <span className="font-semibold text-[#111827]">Drop:</span>{" "}
                                {job.delivery_address}
                              </span>
                              <span className="shrink-0 font-semibold tabular-nums">
                                {job.item_count} {job.item_count === 1 ? "item" : "items"}
                              </span>
                            </div>

                            <button
                              type="button"
                              disabled
                              className="inline-flex h-11 w-full cursor-not-allowed items-center justify-center gap-1.5 rounded-xl bg-[#E5E7EB] px-3 text-[13px] font-bold text-[#4B5563]"
                            >
                              <Lock className="size-3.5 shrink-0" />
                              <span>
                                {distToZone !== null && distToZone !== undefined
                                  ? `Move within ${acceptRadius} km to accept (${distToZone.toFixed(1)} km to zone)`
                                  : `Move within ${acceptRadius} km to accept (GPS required)`}
                              </span>
                            </button>

                            {job.restaurant &&
                              typeof job.restaurant.lat === "number" &&
                              typeof job.restaurant.lng === "number" && (
                                <a
                                  href={`https://www.google.com/maps/dir/?api=1&destination=${job.restaurant.lat},${job.restaurant.lng}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-[#D1D5DB] bg-white text-[13px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
                                >
                                  <Navigation className="size-3.5 text-[#00A859]" />
                                  <span>Navigate Toward Restaurant</span>
                                  <ExternalLink className="size-3 text-[#686B78]" />
                                </a>
                              )}

                            <p className="text-center text-[11px] text-[#686B78]">
                              Live demand — a closer rider may accept first.
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>

          {/* Right Column: Withdrawals, Past Deliveries & Earnings Ledger */}
          <div className="space-y-4 lg:col-span-5">
            <WithdrawalRequestsPanel
              mode="driver"
              onMutated={() => {
                void loadEarnings();
              }}
            />

            <div className="flex items-center justify-between">
              <h2 className="text-[16px] font-extrabold tracking-tight text-[#111827]">
                Past Deliveries &amp; Ledger
              </h2>
              <button
                type="button"
                onClick={() => void loadEarnings()}
                className="text-[12px] font-bold text-[#00A859] hover:text-[#008F4C]"
              >
                Refresh
              </button>
            </div>

            <div className="overflow-hidden rounded-2xl border border-[#EAECEF] bg-white">
              {(wallet?.ledger ?? []).length === 0 ? (
                <div className="px-4 py-10 text-center text-[13px] text-[#686B78]">
                  No completed deliveries or payouts recorded yet.
                </div>
              ) : (
                <div className="divide-y divide-[#EAECEF]">
                  {(wallet?.ledger ?? []).map((row) => {
                    const badge = ledgerStatusBadge(row.entry_type);
                    const amount = formatSignedLedgerPaise(row.amount_paise);
                    return (
                      <div
                        key={row.id}
                        className="flex items-center justify-between gap-3 px-4 py-3"
                      >
                        <div className="min-w-0 space-y-1">
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${badge.className}`}
                          >
                            {badge.label}
                          </span>
                          <p className="truncate text-[13px] font-semibold text-[#111827]">
                            {row.note ?? row.entry_type}
                          </p>
                          <p className="text-[11px] text-[#686B78] tabular-nums">
                            {new Date(row.created_at).toLocaleString()}
                          </p>
                        </div>
                        <p
                          className={`shrink-0 text-[14px] font-extrabold tabular-nums ${
                            amount.isNegative
                              ? "text-[#D32F2F]"
                              : "text-[#1BA672]"
                          }`}
                        >
                          {amount.text}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      </main>

      <LiveCameraCapture
        open={cameraMode !== null && Boolean(activeOrder)}
        title={
          cameraMode === "pickup"
            ? "Photo 1: Pickup + Printed Bill"
            : cameraMode === "handover"
              ? "Photo 2: Doorstep Handover"
              : "Photo 3: Open-Bag + Bill Dispute"
        }
        overlayPrompt={
          cameraMode === "pickup"
            ? `Verify ${activeOrder?.item_count ?? 0} items + bill before sealing`
            : cameraMode === "handover"
              ? "Photo of unopened bag at doorstep — do not open lids for hygiene"
              : "Capture opened bag alongside the printed restaurant bill"
        }
        subPrompt={
          cameraMode === "handover"
            ? "50m GPS geofence verified • Starts 3-min OTP timer"
            : "GPS + timestamp attached automatically"
        }
        submitting={photoUploading}
        onClose={() => setCameraMode(null)}
        onConfirm={handlePhotoUpload}
      />
    </div>
  );
}
