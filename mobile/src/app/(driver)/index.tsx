import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Location from "expo-location";
import { useRouter } from "expo-router";
import {
  AlertTriangle,
  BellRing,
  Bike,
  Camera,
  CheckCircle2,
  ExternalLink,
  Lock,
  MapPin,
  Navigation,
  Phone,
  QrCode,
  Store,
} from "lucide-react-native";
import {
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { z } from "zod";

import { BackgroundLocationDisclosureModal } from "@/components/BackgroundLocationDisclosureModal";
import {
  LiveCameraModal,
  type MobileCapturedPhoto,
} from "@/components/LiveCameraModal";
import { PickupQrScannerModal } from "@/components/PickupQrScannerModal";
import { useAuth } from "@/context/AuthContext";
import { useDriverActiveOrder } from "@/context/DriverActiveOrderContext";
import { apiGet, apiPost } from "@/lib/api";
import {
  hasBackgroundLocationPermission,
  startDriverLocationTracking,
  stopDriverLocationTracking,
  type DriverGpsShareStatus,
} from "@/lib/driver-location-task";
import {
  buildGoogleMapsTwoWheelerUrl,
  formatAccuracyBadge,
  type LocationSource,
} from "@/lib/delivery-address";
import { formatINR } from "@/lib/money";
import { getSupabaseClient } from "@/lib/supabase";
import { ESCALATION_DESK_PHONE, ESCALATION_DESK_TEL } from "@/lib/support";
import { COLORS } from "@/lib/theme";

const DEFAULT_ACCEPT_RADIUS_KM = 2.5;
const DEFAULT_PREVIEW_RADIUS_KM = 5.0;
const DEFAULT_ROAD_DISTANCE_FACTOR = 1.3;

function roundKm1(km: number): number {
  return Math.round(km * 10) / 10;
}

function roundKm2(km: number): number {
  return Math.round(km * 100) / 100;
}

function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

const orderItemSchema = z.object({
  id: z.string(),
  item_name_snapshot: z.string(),
  qty: z.number().int().positive(),
  unit_price_paise: z.number().int().positive(),
});

const driverJobSchema = z.object({
  id: z.string(),
  order_code: z.string(),
  status: z.string(),
  delivery_address: z.string(),
  delivery_lat: z.number().optional(),
  delivery_lng: z.number().optional(),
  house_flat_no: z.string().nullable().optional(),
  building_street: z.string().nullable().optional(),
  landmark: z.string().nullable().optional(),
  area_locality: z.string().nullable().optional(),
  city: z.string().nullable().optional(),
  pincode: z.string().nullable().optional(),
  delivery_accuracy_m: z.number().nullable().optional(),
  location_source: z.enum(["GPS", "MAP_PIN"]).nullable().optional(),
  distance_meters: z.number(),
  delivery_base_paise: z.number().int().nonnegative().optional(),
  delivery_fee_paise: z.number().int().nonnegative(),
  tip_paise: z.number().int().nonnegative().optional(),
  driver_payout_paise: z.number().int().nonnegative().optional(),
  driver_payout: z.number().int().nonnegative().optional(),
  pickup_distance_km: z.number().nullable().optional(),
  drop_distance_km: z.number().nullable().optional(),
  total_distance_km: z.number().nullable().optional(),
  straight_line_pickup_km: z.number().nullable().optional(),
  can_accept: z.boolean().optional(),
  accept_radius_km: z.number().optional(),
  preview_radius_km: z.number().optional(),
  distance_to_zone_km: z.number().nullable().optional(),
  food_base_paise: z.number().int().nonnegative().optional(),
  food_subtotal_paise: z.number().int().positive(),
  merchant_ready_at: z.string().nullable().optional(),
  payout_transfer_ref: z.string().nullable().optional(),
  payout_status: z.string().nullable().optional(),
  driver_arrived_at: z.string().nullable().optional(),
  pickup_bill_photo_url: z.string().nullable().optional(),
  handover_photo_url: z.string().nullable().optional(),
  handover_photo_meta: z
    .object({
      lat: z.number().optional(),
      lng: z.number().optional(),
      captured_at: z.string().optional(),
    })
    .nullable()
    .optional(),
  dispute_open_bag_photo_url: z.string().nullable().optional(),
  all_items_confirmed: z.boolean().optional(),
  handover_mode: z.string().nullable().optional(),
  otp_unlocked_at: z.string().nullable().optional(),
  doorstep_dispute_json: z
    .object({
      action: z.enum(["PARTIAL_REFUND", "FULL_REJECT"]),
      affected_items: z.array(
        z.object({ item_name: z.string(), qty: z.number() })
      ),
    })
    .nullable()
    .optional(),
  deadlock_escalated_at: z.string().nullable().optional(),
  customer_name: z.string().nullable().optional(),
  customer_phone: z.string().nullable().optional(),
  item_count: z.number().int().nonnegative(),
  items: z.array(orderItemSchema).optional(),
  created_at: z.string(),
  restaurant: z
    .object({
      id: z.string(),
      name: z.string(),
      area: z.string(),
      address: z.string(),
      lat: z.number(),
      lng: z.number(),
    })
    .nullable(),
});

const driverJobsResponseSchema = z.object({
  profile: z.object({
    is_online: z.boolean(),
    vehicle_number: z.string().nullable(),
  }),
  active_order: driverJobSchema.nullable(),
  available_jobs: z.array(driverJobSchema),
  dispatch_config: z
    .object({
      accept_radius_km: z.number(),
      preview_radius_km: z.number(),
      road_distance_factor: z.number(),
    })
    .optional(),
  driver_location: z
    .object({
      lat: z.number().nullable(),
      lng: z.number().nullable(),
    })
    .optional(),
});

type DriverJob = z.infer<typeof driverJobSchema>;

function isSupabaseConfigured(): boolean {
  return Boolean(
    process.env.EXPO_PUBLIC_SUPABASE_URL &&
      process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY
  );
}

function openGoogleMaps(lat: number, lng: number) {
  const url = buildGoogleMapsTwoWheelerUrl(lat, lng);
  void Linking.openURL(url);
}

function openDialer(phone: string | null | undefined) {
  if (!phone) return;
  const cleaned = phone.replace(/[^\d+]/g, "");
  if (cleaned.replace(/\D/g, "").length < 7) return;
  void Linking.openURL(`tel:${cleaned}`);
}

export default function DriverHomeScreen() {
  const router = useRouter();
  const { user, refreshMe } = useAuth();
  const isApprovedDriver = user?.driver_status === "APPROVED";
  const { setActiveOrderSummary } = useDriverActiveOrder();
  const [locationPermission, requestLocationPermission] =
    Location.useForegroundPermissions();

  const [isOnline, setIsOnline] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [goOfflineAfterDelivery, setGoOfflineAfterDelivery] = useState(false);
  const [gpsShareStatus, setGpsShareStatus] =
    useState<DriverGpsShareStatus>("idle");
  const [activeOrder, setActiveOrder] = useState<DriverJob | null>(null);
  const [pickupQrOpen, setPickupQrOpen] = useState(false);
  const [availableJobs, setAvailableJobs] = useState<DriverJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [busyJobId, setBusyJobId] = useState<string | null>(null);
  const [otpInput, setOtpInput] = useState("");
  const [completing, setCompleting] = useState(false);

  const [cameraMode, setCameraMode] = useState<
    null | "pickup" | "handover" | "dispute"
  >(null);
  const [bgDisclosureOpen, setBgDisclosureOpen] = useState(false);
  const [bgDisclosureDismissedOrderId, setBgDisclosureDismissedOrderId] =
    useState<string | null>(null);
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
  const [dispatchConfig, setDispatchConfig] = useState({
    accept_radius_km: DEFAULT_ACCEPT_RADIUS_KM,
    preview_radius_km: DEFAULT_PREVIEW_RADIUS_KM,
    road_distance_factor: DEFAULT_ROAD_DISTANCE_FACTOR,
  });
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const devBypassEnabled = process.env.EXPO_PUBLIC_DEV_AUTH_BYPASS === "true";

  const loadJobs = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setRefreshing(true);
    }
    try {
      const coords = driverCoordsRef.current;
      const query = coords
        ? `?lat=${encodeURIComponent(String(coords.lat))}&lng=${encodeURIComponent(String(coords.lng))}`
        : "";
      const res = await apiGet(`/api/driver/jobs${query}`, {
        schema: driverJobsResponseSchema,
      });
      setIsOnline(res.profile.is_online);
      if (res.dispatch_config) {
        setDispatchConfig(res.dispatch_config);
      }
      if (
        !driverCoordsRef.current &&
        typeof res.driver_location?.lat === "number" &&
        typeof res.driver_location?.lng === "number"
      ) {
        const seeded = {
          lat: res.driver_location.lat,
          lng: res.driver_location.lng,
          accuracy: null,
          capturedAt: Date.now(),
        };
        driverCoordsRef.current = seeded;
        setDriverCoords(seeded);
      }
      setActiveOrder(res.active_order);
      setActiveOrderSummary(
        res.active_order
          ? {
              id: res.active_order.id,
              order_code: res.active_order.order_code,
              status: res.active_order.status,
            }
          : null
      );
      setAvailableJobs(res.available_jobs);
      setError(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load driver jobs."
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadJobs(false);
  }, [loadJobs]);

  useEffect(() => {
    if (!isOnline && !activeOrder) return;

    const interval = setInterval(() => {
      void loadJobs(false);
    }, 5000);

    let cleanupChannel: (() => void) | undefined;
    if (isSupabaseConfigured()) {
      try {
        const supabase = getSupabaseClient();
        const channel = supabase
          .channel("driver-confirmed-jobs")
          .on(
            "postgres_changes",
            { event: "*", schema: "public", table: "orders" },
            () => {
              void loadJobs(false);
            }
          )
          .subscribe();
        cleanupChannel = () => {
          void supabase.removeChannel(channel);
        };
      } catch {
        // Fallback polling continues cleanly
      }
    }

    return () => {
      clearInterval(interval);
      cleanupChannel?.();
    };
  }, [activeOrder, isOnline, loadJobs]);

  useEffect(() => {
    if (!activeOrder) {
      setGoOfflineAfterDelivery(false);
    }
  }, [activeOrder]);

  const activeOrderStatus = activeOrder?.status ?? null;
  const activeOrderId = activeOrder?.id ?? null;
  useEffect(() => {
    const LIVE_STATUSES = new Set([
      "DRIVER_ASSIGNED",
      "DRIVER_AT_RESTAURANT",
      "QR_SCANNED_PAID",
      "OUT_FOR_DELIVERY",
    ]);

    if (
      !isApprovedDriver ||
      !activeOrderId ||
      !activeOrderStatus ||
      !LIVE_STATUSES.has(activeOrderStatus)
    ) {
      setGpsShareStatus("idle");
      void stopDriverLocationTracking();
      return;
    }

    let cancelled = false;
    void (async () => {
      const bgGranted = await hasBackgroundLocationPermission();
      if (cancelled) return;

      if (bgGranted) {
        await startDriverLocationTracking((status) => {
          if (!cancelled) {
            setGpsShareStatus(status);
          }
        });
        return;
      }

      if (bgDisclosureDismissedOrderId !== activeOrderId) {
        setBgDisclosureOpen(true);
      } else {
        await startDriverLocationTracking(
          (status) => {
            if (!cancelled) {
              setGpsShareStatus(status);
            }
          },
          { allowBackgroundRequest: false }
        );
      }
    })();

    return () => {
      cancelled = true;
      void stopDriverLocationTracking();
    };
  }, [isApprovedDriver, activeOrderId, activeOrderStatus, bgDisclosureDismissedOrderId]);

  // Watch live GPS while online with no active order so cards auto-unlock inside 2.5km
  useEffect(() => {
    if (!isApprovedDriver || !isOnline || activeOrder || !locationPermission?.granted) {
      return;
    }

    let cancelled = false;
    let subscription: Location.LocationSubscription | null = null;
    let lastRefreshCoords: [number, number] | null = null;

    const start = async () => {
      try {
        subscription = await Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.Balanced,
            timeInterval: 8000,
            distanceInterval: 20,
          },
          (pos) => {
            if (cancelled) return;
            const acc =
              typeof pos.coords.accuracy === "number" &&
              Number.isFinite(pos.coords.accuracy)
                ? Math.round(pos.coords.accuracy)
                : null;
            const nextCoords = {
              lat: pos.coords.latitude,
              lng: pos.coords.longitude,
              accuracy: acc,
              capturedAt: Date.now(),
            };
            driverCoordsRef.current = nextCoords;
            setDriverCoords(nextCoords);
            if (acc !== null) {
              setGpsAccuracyMeters(acc);
            }
            const moved = lastRefreshCoords
              ? haversineMeters(
                  lastRefreshCoords[0],
                  lastRefreshCoords[1],
                  nextCoords.lat,
                  nextCoords.lng
                )
              : Infinity;
            if (moved > 30) {
              lastRefreshCoords = [nextCoords.lat, nextCoords.lng];
              void loadJobs(false);
            }
          }
        );
      } catch {
        // Fallback polling continues cleanly
      }
    };

    void start();
    return () => {
      cancelled = true;
      subscription?.remove();
    };
  }, [isOnline, activeOrder, locationPermission?.granted, loadJobs]);

  const { actionableJobs, previewJobs } = useMemo(() => {
    const acceptRadiusKm = dispatchConfig.accept_radius_km;
    const previewRadiusKm = dispatchConfig.preview_radius_km;
    const roadFactor = dispatchConfig.road_distance_factor;

    const enriched = availableJobs
      .map((job) => {
        if (
          driverCoords &&
          job.restaurant &&
          typeof job.delivery_lat === "number" &&
          typeof job.delivery_lng === "number"
        ) {
          const straightPickupKm =
            haversineMeters(
              driverCoords.lat,
              driverCoords.lng,
              job.restaurant.lat,
              job.restaurant.lng
            ) / 1000;
          const straightDropKm =
            haversineMeters(
              job.restaurant.lat,
              job.restaurant.lng,
              job.delivery_lat,
              job.delivery_lng
            ) / 1000;
          const pickupKm = roundKm1(straightPickupKm * roadFactor);
          const dropKm = roundKm1(straightDropKm * roadFactor);
          const totalKm = roundKm1(pickupKm + dropKm);
          const canAccept = straightPickupKm <= acceptRadiusKm;
          const withinPreview = straightPickupKm <= previewRadiusKm;
          const distToZone = canAccept
            ? 0
            : roundKm1(Math.max(0.1, straightPickupKm - acceptRadiusKm));
          return {
            ...job,
            pickup_distance_km: pickupKm,
            drop_distance_km: dropKm,
            total_distance_km: totalKm,
            straight_line_pickup_km: roundKm2(straightPickupKm),
            can_accept: canAccept,
            accept_radius_km: acceptRadiusKm,
            preview_radius_km: previewRadiusKm,
            distance_to_zone_km: distToZone,
            _withinPreview: withinPreview,
          };
        }

        return {
          ...job,
          pickup_distance_km: job.pickup_distance_km ?? null,
          drop_distance_km:
            job.drop_distance_km ?? roundKm1((job.distance_meters || 0) / 1000),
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

  // 1-second timer for 3-minute doorstep OTP deadlock countdown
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

  // Periodically compute distance from drop pin for 50m geofence badge
  useEffect(() => {
    if (
      !activeOrder ||
      activeOrder.status !== "OUT_FOR_DELIVERY" ||
      typeof activeOrder.delivery_lat !== "number" ||
      typeof activeOrder.delivery_lng !== "number" ||
      !locationPermission?.granted
    ) {
      setDropDistanceMeters(null);
      return;
    }
    let cancelled = false;
    const checkDist = async () => {
      try {
        const pos = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.High,
        });
        if (cancelled) return;
        const acc =
          typeof pos.coords.accuracy === "number" &&
          Number.isFinite(pos.coords.accuracy)
            ? Math.round(pos.coords.accuracy)
            : null;
        setGpsAccuracyMeters(acc);
        setDropDistanceMeters(
          Math.round(
            haversineMeters(
              pos.coords.latitude,
              pos.coords.longitude,
              activeOrder.delivery_lat!,
              activeOrder.delivery_lng!
            )
          )
        );
      } catch {
        // Ignore transient GPS miss
      }
    };
    void checkDist();
    const timer = setInterval(() => void checkDist(), 8_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activeOrder, locationPermission?.granted]);

  // Periodically compute distance from restaurant for 80m arrival / QR geofence
  useEffect(() => {
    const rest = activeOrder?.restaurant;
    if (
      !activeOrder ||
      !rest ||
      (activeOrder.status !== "DRIVER_ASSIGNED" &&
        activeOrder.status !== "DRIVER_AT_RESTAURANT" &&
        activeOrder.status !== "QR_SCANNED_PAID") ||
      !locationPermission?.granted
    ) {
      setRestDistanceMeters(null);
      return;
    }
    let cancelled = false;
    const checkRestDist = async () => {
      try {
        const pos = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.High,
        });
        if (cancelled) return;
        const acc =
          typeof pos.coords.accuracy === "number" &&
          Number.isFinite(pos.coords.accuracy)
            ? Math.round(pos.coords.accuracy)
            : null;
        setGpsAccuracyMeters(acc);
        setRestDistanceMeters(
          Math.round(
            haversineMeters(
              pos.coords.latitude,
              pos.coords.longitude,
              rest.lat,
              rest.lng
            )
          )
        );
      } catch {
        // Ignore transient GPS miss
      }
    };
    void checkRestDist();
    const timer = setInterval(() => void checkRestDist(), 8_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activeOrder, locationPermission?.granted]);

  const handlePhotoUpload = async (payload: MobileCapturedPhoto) => {
    if (!activeOrder || !cameraMode) return;
    setPhotoUploading(true);
    try {
      const endpoint =
        cameraMode === "pickup"
          ? `/api/driver/orders/${activeOrder.id}/pickup-photo`
          : cameraMode === "handover"
            ? `/api/driver/orders/${activeOrder.id}/handover-photo`
            : `/api/driver/orders/${activeOrder.id}/dispute-photo`;
      const res = await apiPost<Record<string, unknown>>(endpoint, payload);
      setCameraMode(null);
      await loadJobs(false);
      if (cameraMode === "pickup") {
        Alert.alert(
          "Pickup Photo Saved",
          res.advanced_to_out_for_delivery
            ? "Order is now OUT_FOR_DELIVERY."
            : "Now scan the restaurant Counter QR to pay."
        );
      } else if (cameraMode === "handover") {
        Alert.alert(
          "Handover Photo Uploaded",
          "Customer prompted to verify items. 3-minute OTP timer started."
        );
      } else {
        Alert.alert(
          "Dispute Photo Uploaded",
          "Customer Issue/Return OTP unlocked! Enter it to close this trip immediately."
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not upload photo.";
      setError(msg);
      throw err instanceof Error ? err : new Error(msg);
    } finally {
      setPhotoUploading(false);
    }
  };

  const handleEscalateDeadlock = async (order: DriverJob) => {
    if (busyJobId !== null) return;
    setBusyJobId(order.id);
    try {
      await apiPost(`/api/driver/orders/${order.id}/escalate-deadlock`, {});
      await loadJobs(false);
      Alert.alert(
        "Priority 1 Alert Sent",
        `Admin desk alerted. Call ${ESCALATION_DESK_PHONE} for immediate force-close.`
      );
    } catch (err) {
      Alert.alert(
        "Cannot Escalate Yet",
        err instanceof Error ? err.message : "Please wait for the 3-minute timer."
      );
    } finally {
      setBusyJobId(null);
    }
  };

  const handleCompleteGateDrop = async (order: DriverJob) => {
    if (completing) return;
    setCompleting(true);
    try {
      const res = await apiPost<{ earned_paise: number; order_code: string }>(
        `/api/orders/${order.id}/verify-otp`,
        { gate_drop_complete: true }
      );
      await refreshMe().catch(() => undefined);
      await loadJobs(false);
      Alert.alert(
        "Gate Drop Completed!",
        `Earned ${formatINR(res.earned_paise)} for ${res.order_code}.`
      );
    } catch (err) {
      Alert.alert(
        "Gate Drop Failed",
        err instanceof Error ? err.message : "Please try again."
      );
    } finally {
      setCompleting(false);
    }
  };

  const handleToggleOnline = async (nextOnline: boolean) => {
    if (toggling) return;
    if (!nextOnline && activeOrder) {
      setError("Complete your active delivery before going offline");
      return;
    }
    setToggling(true);
    setError(null);

    try {
      let current_lat: number | undefined;
      let current_lng: number | undefined;

      if (nextOnline && locationPermission?.granted) {
        try {
          const pos = await Location.getCurrentPositionAsync({
            accuracy: Location.Accuracy.Balanced,
          });
          current_lat = pos.coords.latitude;
          current_lng = pos.coords.longitude;
        } catch {
          // Proceed online even if GPS fix is delayed
        }
      }

      await apiPost("/api/driver/status", {
        is_online: nextOnline,
        ...(current_lat !== undefined ? { current_lat } : {}),
        ...(current_lng !== undefined ? { current_lng } : {}),
      });

      setIsOnline(nextOnline);
      await loadJobs(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to update online status."
      );
    } finally {
      setToggling(false);
    }
  };

  const handleAcceptJob = async (job: DriverJob) => {
    if (busyJobId !== null) return;
    setBusyJobId(job.id);
    setError(null);
    try {
      let lat: number | null = null;
      let lng: number | null = null;
      let accuracy: number | null = null;

      const perm = locationPermission?.granted
        ? locationPermission
        : await requestLocationPermission();

      if (perm.granted) {
        try {
          const pos = await Location.getCurrentPositionAsync({
            accuracy: Location.Accuracy.Balanced,
          });
          lat = pos.coords.latitude;
          lng = pos.coords.longitude;
          accuracy =
            typeof pos.coords.accuracy === "number" &&
            Number.isFinite(pos.coords.accuracy)
              ? Math.round(pos.coords.accuracy)
              : null;
          const fresh = { lat, lng, accuracy, capturedAt: Date.now() };
          driverCoordsRef.current = fresh;
          setDriverCoords(fresh);
        } catch {
          if (
            driverCoordsRef.current &&
            Date.now() - driverCoordsRef.current.capturedAt <= 30_000
          ) {
            lat = driverCoordsRef.current.lat;
            lng = driverCoordsRef.current.lng;
            accuracy = driverCoordsRef.current.accuracy;
          }
        }
      }

      if (lat === null || lng === null) {
        Alert.alert(
          "GPS Required",
          "Enable location permission to verify you are within the 2.5 km pickup zone."
        );
        return;
      }

      await apiPost(`/api/driver/jobs/${job.id}/accept`, {
        lat,
        lng,
        ...(accuracy !== null ? { accuracy_meters: accuracy } : {}),
      });
      await loadJobs(false);
    } catch (err) {
      Alert.alert(
        "Could not accept job",
        err instanceof Error ? err.message : "Job may already be taken."
      );
      await loadJobs(false);
    } finally {
      setBusyJobId(null);
    }
  };

  const handleArrive = async (order: DriverJob) => {
    if (busyJobId !== null) return;
    setBusyJobId(order.id);
    setError(null);
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== "granted") {
        const msg =
          "Location permission is required to verify you are within 80m of the restaurant.";
        setError(msg);
        Alert.alert("Location Required", msg);
        return;
      }

      const pos = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.High,
      });
      const acc =
        typeof pos.coords.accuracy === "number" &&
        Number.isFinite(pos.coords.accuracy)
          ? Math.round(pos.coords.accuracy)
          : 0;
      const rest = order.restaurant;
      if (rest) {
        const dist = Math.round(
          haversineMeters(
            pos.coords.latitude,
            pos.coords.longitude,
            rest.lat,
            rest.lng
          )
        );
        const effectiveLimit = 80 + Math.min(Math.max(acc, 0), 35);
        setRestDistanceMeters(dist);
        setGpsAccuracyMeters(acc || null);

        if (!devBypassEnabled && dist > effectiveLimit) {
          const msg = `You are ${dist}m away from ${rest.name}. Move within 80m of the restaurant to mark arrival.`;
          setError(msg);
          Alert.alert("Too Far From Restaurant", msg);
          return;
        }
      }

      await apiPost(`/api/driver/jobs/${order.id}/arrive`, {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        ...(acc > 0 ? { accuracy_meters: acc } : {}),
      });
      await loadJobs(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Please try again.";
      setError(msg);
      Alert.alert("Arrival Update Failed", msg);
    } finally {
      setBusyJobId(null);
    }
  };

  const handleOpenScanQr = async (order: DriverJob) => {
    setError(null);
    const rest = order.restaurant;
    if (!devBypassEnabled && rest) {
      try {
        const perm = await Location.requestForegroundPermissionsAsync();
        if (perm.status !== "granted") {
          const msg =
            "Location permission is required to verify you are within 80m of the counter before scanning QR.";
          setError(msg);
          Alert.alert("Location Required", msg);
          return;
        }
        const pos = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.High,
        });
        const acc =
          typeof pos.coords.accuracy === "number" &&
          Number.isFinite(pos.coords.accuracy)
            ? Math.round(pos.coords.accuracy)
            : 0;
        const dist = Math.round(
          haversineMeters(
            pos.coords.latitude,
            pos.coords.longitude,
            rest.lat,
            rest.lng
          )
        );
        const effectiveLimit = 80 + Math.min(Math.max(acc, 0), 35);
        setRestDistanceMeters(dist);
        setGpsAccuracyMeters(acc || null);
        if (dist > effectiveLimit) {
          const msg = `You are ${dist}m away from ${rest.name}. Move within 80m of the counter to scan and pay.`;
          setError(msg);
          Alert.alert("Move Closer to Counter", msg);
          return;
        }
      } catch {
        const msg =
          "Could not get a fresh GPS fix. Enable Location Services and retry.";
        setError(msg);
        Alert.alert("GPS Unavailable", msg);
        return;
      }
    }

    router.push({
      pathname: "/(driver)/scan-qr",
      params: { orderId: order.id },
    });
  };

  const handleMarkReachedCustomer = async (order: DriverJob) => {
    if (busyJobId !== null) return;
    setBusyJobId(order.id);
    setError(null);
    try {
      let arrivePayload: Record<string, number> = {};
      if (locationPermission?.granted) {
        try {
          const pos = await Location.getCurrentPositionAsync({
            accuracy: Location.Accuracy.High,
          });
          arrivePayload = {
            driver_lat: pos.coords.latitude,
            driver_lng: pos.coords.longitude,
            ...(typeof pos.coords.accuracy === "number" &&
            Number.isFinite(pos.coords.accuracy)
              ? { accuracy_meters: Math.round(pos.coords.accuracy) }
              : {}),
          };
        } catch {
          // Proceed cleanly if GPS fix is transiently unavailable
        }
      }
      const res = await apiPost<{
        arrived: boolean;
        already_arrived: boolean;
        driver_arrived_at: string | null;
      }>(`/api/driver/orders/${order.id}/arrived`, arrivePayload);
      setActiveOrder((prev) =>
        prev && prev.id === order.id
          ? {
              ...prev,
              driver_arrived_at:
                res.driver_arrived_at ?? new Date().toISOString(),
            }
          : prev
      );
      await loadJobs(false);
      Alert.alert(
        res.already_arrived ? "Already Notified" : "Customer Notified",
        res.already_arrived
          ? "The customer was already notified of your arrival."
          : "Customer notified! Ask for their 4-digit Delivery OTP."
      );
    } catch (err) {
      Alert.alert(
        "Notification Failed",
        err instanceof Error ? err.message : "Please try again."
      );
    } finally {
      setBusyJobId(null);
    }
  };

  const handleCompleteDelivery = async (order: DriverJob) => {
    if (completing) return;
    const trimmed = otpInput.trim();
    if (!/^\d{4}$/.test(trimmed)) {
      Alert.alert("Invalid OTP", "Enter the customer's exact 4-digit OTP.");
      return;
    }

    setCompleting(true);
    try {
      const res = await apiPost<{
        delivered: boolean;
        order_code: string;
        earned_paise: number;
      }>(`/api/orders/${order.id}/verify-otp`, { delivery_otp: trimmed });

      setOtpInput("");
      let offlineNote = "";
      if (goOfflineAfterDelivery) {
        try {
          await apiPost("/api/driver/status", { is_online: false });
          setIsOnline(false);
          setGoOfflineAfterDelivery(false);
          offlineNote = "\n\nYou are now Offline.";
        } catch {
          // Keep user notified even if status toggle fails
        }
      }
      await refreshMe().catch(() => undefined);
      await loadJobs(false);

      Alert.alert(
        "Delivery Completed!",
        `Awesome work! You earned ${formatINR(res.earned_paise)} for order ${res.order_code}.${offlineNote}`
      );
    } catch (err) {
      Alert.alert(
        "OTP Verification Failed",
        err instanceof Error ? err.message : "Could not complete delivery."
      );
    } finally {
      setCompleting(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right"]}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              void loadJobs(true);
            }}
            colors={[COLORS.accent]}
            tintColor={COLORS.accent}
          />
        }
      >
        {/* Online / Offline Switch Card */}
        <View style={styles.card}>
          <View style={styles.betweenRow}>
            <View style={[styles.row, styles.flex]}>
              <View
                style={[
                  styles.iconBox,
                  isOnline ? styles.iconBoxOk : styles.iconBoxWarn,
                ]}
              >
                <Bike
                  size={18}
                  color={isOnline ? COLORS.accent : COLORS.textMuted}
                />
              </View>
              <View style={styles.flex}>
                <Text style={styles.cardTitle}>
                  {isOnline ? "You are Online" : "You are Offline"}
                </Text>
                <Text style={styles.mutedText}>
                  {isOnline
                    ? "Receiving restaurant-confirmed pickup jobs"
                    : "Go online to receive confirmed pilot deliveries"}
                </Text>
              </View>
            </View>
            <Switch
              value={isOnline}
              disabled={toggling || (isOnline && Boolean(activeOrder))}
              onValueChange={(val) => {
                void handleToggleOnline(val);
              }}
              trackColor={{ false: COLORS.inputBorder, true: COLORS.accent }}
              thumbColor={COLORS.white}
            />
          </View>
          {isOnline && activeOrder && (
            <View style={styles.lockedBanner}>
              <View style={styles.lockedRow}>
                <Lock size={13} color={COLORS.warning} />
                <Text style={styles.lockedText}>
                  Complete your active delivery before going offline
                </Text>
              </View>
              <View style={styles.betweenRow}>
                <Text style={styles.autoOfflineLabel}>
                  Go Offline After Current Delivery
                </Text>
                <Switch
                  value={goOfflineAfterDelivery}
                  onValueChange={setGoOfflineAfterDelivery}
                  trackColor={{ false: COLORS.inputBorder, true: COLORS.warning }}
                  thumbColor={COLORS.white}
                />
              </View>
            </View>
          )}
        </View>

        {/* GPS Readiness Card */}
        {!locationPermission?.granted && (
          <View style={styles.card}>
            <View style={styles.row}>
              <View style={[styles.iconBox, styles.iconBoxWarn]}>
                <MapPin size={18} color={COLORS.warning} />
              </View>
              <View style={styles.flex}>
                <Text style={styles.cardTitle}>
                  Enable Precise GPS Location
                </Text>
                <Text style={styles.mutedText}>
                  Required for Counter QR payout verification within 80 meters.
                </Text>
              </View>
            </View>
            <Pressable
              onPress={() => {
                void requestLocationPermission();
              }}
              style={styles.tealButton}
            >
              <Text style={styles.tealButtonText}>Grant Location Access</Text>
            </Pressable>
          </View>
        )}

        {error && (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        {/* Active Delivery Stepper */}
        {activeOrder && (
          <View style={[styles.card, styles.activeCard]}>
            <View style={styles.betweenRow}>
              <Text style={styles.activeLabel}>ACTIVE DELIVERY</Text>
              {(gpsShareStatus === "sharing-background" ||
                gpsShareStatus === "sharing-foreground") && (
                <View style={styles.gpsChip}>
                  <View style={styles.gpsDot} />
                  <Text style={styles.gpsChipText}>
                    {gpsShareStatus === "sharing-background"
                      ? "Sharing live GPS (bg)"
                      : "Sharing live GPS"}
                  </Text>
                </View>
              )}
              {gpsShareStatus !== "sharing-background" && (
                <Pressable
                  onPress={() => setBgDisclosureOpen(true)}
                  style={styles.enableBgBtn}
                >
                  <Navigation size={11} color={COLORS.accent} />
                  <Text style={styles.enableBgBtnText}>
                    Enable Background GPS
                  </Text>
                </Pressable>
              )}
              {(gpsShareStatus === "denied" || gpsShareStatus === "error") && (
                <View style={styles.gpsWarnRow}>
                  <Text style={styles.gpsWarnText}>
                    {gpsShareStatus === "denied"
                      ? "GPS permission denied"
                      : "GPS unavailable"}
                  </Text>
                  {gpsShareStatus === "denied" && (
                    <Pressable
                      onPress={() => {
                        void Linking.openSettings();
                      }}
                    >
                      <Text style={styles.gpsSettingsLink}>Open Settings</Text>
                    </Pressable>
                  )}
                </View>
              )}
            </View>
            <View style={styles.betweenRow}>
              <Text style={styles.jobCode}>{activeOrder.order_code}</Text>
              <View style={styles.payoutBadge}>
                <Text style={styles.payoutText}>
                  Earn{" "}
                  {formatINR(
                    activeOrder.driver_payout_paise ??
                      activeOrder.delivery_base_paise ??
                      activeOrder.delivery_fee_paise
                  )}
                  {(activeOrder.tip_paise ?? 0) > 0
                    ? ` + ${formatINR(activeOrder.tip_paise ?? 0)} Tip`
                    : ""}
                </Text>
              </View>
            </View>

            <Text style={styles.restName}>
              {activeOrder.restaurant?.name ?? activeOrder.order_code}
            </Text>

            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
              <Text style={styles.stepPill}>
                {activeOrder.status.replace(/_/g, " ")}
              </Text>
              {activeOrder.merchant_ready_at &&
              (activeOrder.status === "DRIVER_ASSIGNED" ||
                activeOrder.status === "DRIVER_AT_RESTAURANT") ? (
                <Text
                  style={{
                    fontSize: 11,
                    fontWeight: "800",
                    color: COLORS.success,
                    backgroundColor: COLORS.successSoft,
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                    borderRadius: 999,
                  }}
                >
                  Food Ready
                </Text>
              ) : null}
            </View>

            {/* 3-Stage Progress Stepper (matches web driver-web-app.tsx) */}
            <View
              style={{
                flexDirection: "row",
                gap: 6,
                marginVertical: 4,
              }}
            >
              {[
                { key: "1", label: "1. Pickup", done: activeOrder.status !== "DRIVER_ASSIGNED" },
                {
                  key: "2",
                  label: "2. Counter QR",
                  done:
                    activeOrder.status === "QR_SCANNED_PAID" ||
                    activeOrder.status === "OUT_FOR_DELIVERY",
                },
                {
                  key: "3",
                  label: "3. Deliver OTP",
                  done: false,
                  active: activeOrder.status === "OUT_FOR_DELIVERY",
                },
              ].map((s) => (
                <View
                  key={s.key}
                  style={{
                    flex: 1,
                    paddingVertical: 5,
                    borderRadius: 8,
                    alignItems: "center",
                    backgroundColor: s.done
                      ? COLORS.accent
                      : s.active
                        ? COLORS.accentSoft
                        : COLORS.surfaceSubtle,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 10,
                      fontWeight: "800",
                      color: s.done
                        ? COLORS.white
                        : s.active
                          ? COLORS.accentDark
                          : COLORS.textMuted,
                    }}
                  >
                    {s.label}
                  </Text>
                </View>
              ))}
            </View>

            {/* Step 1: DRIVER_ASSIGNED */}
            {activeOrder.status === "DRIVER_ASSIGNED" && (
              <>
                <View style={styles.infoPanel}>
                  <Text style={styles.infoPanelTitle}>
                    Pickup: {activeOrder.restaurant?.name ?? "Restaurant"}
                  </Text>
                  <Text style={styles.mutedText}>
                    {activeOrder.restaurant?.address}
                  </Text>
                  {activeOrder.items && activeOrder.items.length > 0 && (
                    <View style={styles.itemsBox}>
                      {activeOrder.items.map((item) => (
                        <Text key={item.id} style={styles.itemLine}>
                          • {item.qty} × {item.item_name_snapshot}
                        </Text>
                      ))}
                    </View>
                  )}
                </View>

                {activeOrder.restaurant && (
                  <Pressable
                    onPress={() =>
                      openGoogleMaps(
                        activeOrder.restaurant!.lat,
                        activeOrder.restaurant!.lng
                      )
                    }
                    style={styles.outlineButton}
                  >
                    <ExternalLink size={15} color={COLORS.primary} />
                    <Text style={styles.outlineButtonText}>
                      Open in Google Maps
                    </Text>
                  </Pressable>
                )}

                {(() => {
                  const acc = Math.max(Math.round(gpsAccuracyMeters ?? 0), 0);
                  const restEffectiveLimit = 80 + Math.min(acc, 35);
                  const withinRestaurant =
                    devBypassEnabled ||
                    (restDistanceMeters !== null &&
                      restDistanceMeters <= restEffectiveLimit);
                  const outOfRange =
                    restDistanceMeters !== null && !withinRestaurant;

                  return (
                    <>
                      <Text style={styles.distBadge}>
                        {restDistanceMeters !== null
                          ? withinRestaurant
                            ? `${restDistanceMeters}m away — within 80m${acc > 0 ? ` (GPS ±${acc}m, limit ${restEffectiveLimit}m)` : ""}`
                            : `${restDistanceMeters}m away — move within 80m (${acc > 0 ? `GPS ±${acc}m, ` : ""}limit ${restEffectiveLimit}m)`
                          : "Checking distance to restaurant..."}
                      </Text>

                      <Pressable
                        disabled={busyJobId !== null}
                        onPress={() => {
                          void handleArrive(activeOrder);
                        }}
                        style={[
                          outOfRange ? styles.amberArriveBtn : styles.tealButton,
                          busyJobId !== null && styles.btnDisabled,
                        ]}
                      >
                        {busyJobId === activeOrder.id ? (
                          <ActivityIndicator
                            size="small"
                            color={outOfRange ? COLORS.warning : COLORS.white}
                          />
                        ) : (
                          <Text
                            style={
                              outOfRange
                                ? styles.amberArriveBtnText
                                : styles.tealButtonText
                            }
                          >
                            {outOfRange
                              ? "Re-check GPS & Arrive"
                              : "I Have Arrived at Restaurant"}
                          </Text>
                        )}
                      </Pressable>
                    </>
                  );
                })()}
              </>
            )}

            {/* Step 2: DRIVER_AT_RESTAURANT or QR_SCANNED_PAID (awaiting pickup photo) */}
            {(activeOrder.status === "DRIVER_AT_RESTAURANT" ||
              activeOrder.status === "QR_SCANNED_PAID") && (
              <>
                <View style={styles.photoGateBox}>
                  <Text style={styles.infoPanelTitle}>
                    Photo 1: Pickup + Printed Bill (Required)
                  </Text>
                  <Text style={styles.mutedText}>
                    Verify {activeOrder.item_count} items + bill before sealing.
                  </Text>
                  {activeOrder.pickup_bill_photo_url ? (
                    <Image
                      source={{ uri: activeOrder.pickup_bill_photo_url }}
                      style={styles.photoPreview}
                    />
                  ) : null}
                  <Pressable
                    onPress={() => setCameraMode("pickup")}
                    style={styles.navyPhotoBtn}
                  >
                    <Camera size={16} color={COLORS.white} />
                    <Text style={styles.tealButtonText}>
                      {activeOrder.pickup_bill_photo_url
                        ? "Retake Pickup + Bill Photo"
                        : "Take Live Photo: Closed Bag + Bill"}
                    </Text>
                  </Pressable>
                </View>

                <View style={styles.infoPanel}>
                  <Text style={styles.infoPanelTitle}>
                    Counter Settlement:{" "}
                    {formatINR(
                      activeOrder.food_base_paise ??
                        activeOrder.food_subtotal_paise
                    )}
                  </Text>
                  <Text style={styles.mutedText}>
                    {activeOrder.status === "QR_SCANNED_PAID"
                      ? "Counter payment settled! Capture Photo 1 above to unlock OUT_FOR_DELIVERY."
                      : `Collect the parcel at ${activeOrder.restaurant?.name ?? "the counter"}, then scan their personal Counter QR to pay instantly.`}
                  </Text>
                  {activeOrder.items && activeOrder.items.length > 0 && (
                    <View style={styles.itemsBox}>
                      {activeOrder.items.map((item) => (
                        <Text key={item.id} style={styles.itemLine}>
                          • {item.qty} × {item.item_name_snapshot}
                        </Text>
                      ))}
                    </View>
                  )}
                </View>

                {activeOrder.status === "DRIVER_AT_RESTAURANT" && (
                  <View style={{ gap: 8 }}>
                    <Pressable
                      onPress={() => setPickupQrOpen(true)}
                      style={styles.tealButtonRow}
                    >
                      <QrCode size={18} color={COLORS.white} />
                      <Text style={styles.tealButtonText}>
                        Scan Restaurant QR to Release Payment &amp; Pickup
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => {
                        void handleOpenScanQr(activeOrder);
                      }}
                      style={[
                        styles.tealButtonRow,
                        { backgroundColor: COLORS.primary },
                      ]}
                    >
                      <QrCode size={16} color={COLORS.white} />
                      <Text style={styles.tealButtonText}>
                        Legacy Counter QR Scanner
                      </Text>
                    </Pressable>
                  </View>
                )}
              </>
            )}

            {/* Step 3: OUT_FOR_DELIVERY */}
            {activeOrder.status === "OUT_FOR_DELIVERY" &&
              (() => {
                const hasHandoverPhoto = Boolean(
                  activeOrder.handover_photo_url
                );
                const effectiveLimitMeters =
                  50 +
                  Math.min(
                    Math.max(0, Math.round(gpsAccuracyMeters ?? 0)),
                    35
                  );
                const within50m =
                  devBypassEnabled ||
                  (dropDistanceMeters !== null &&
                    dropDistanceMeters <= effectiveLimitMeters);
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
                const needsDisputePhoto =
                  activeOrder.handover_mode === "DOORSTEP_ISSUE_OTP" &&
                  !activeOrder.dispute_open_bag_photo_url;
                const isGateDropWaived =
                  activeOrder.handover_mode === "GATE_DROP_WAIVED";

                return (
                  <>
                    <View style={styles.infoPanel}>
                      <View style={styles.betweenRow}>
                        <Text style={styles.infoPanelTitle}>
                          Drop-off Address
                        </Text>
                        {activeOrder.customer_name ? (
                          <Text style={styles.customerNameText}>
                            {activeOrder.customer_name}
                          </Text>
                        ) : null}
                      </View>
                      {activeOrder.house_flat_no ||
                      activeOrder.building_street ||
                      activeOrder.landmark ? (
                        <View style={styles.structuredAddressBox}>
                          <Text style={styles.structuredLinePrimary}>
                            {[activeOrder.house_flat_no, activeOrder.building_street]
                              .filter(Boolean)
                              .join(", ")}
                          </Text>
                          {activeOrder.landmark ? (
                            <Text style={styles.structuredLandmark}>
                              Landmark: {activeOrder.landmark}
                            </Text>
                          ) : null}
                          <Text style={styles.mutedText}>
                            {[
                              activeOrder.area_locality,
                              activeOrder.city,
                              activeOrder.pincode,
                            ]
                              .filter(Boolean)
                              .join(", ")}
                          </Text>
                        </View>
                      ) : (
                        <Text style={styles.mutedText}>
                          {activeOrder.delivery_address}
                        </Text>
                      )}
                      <Text style={styles.accuracyPillText}>
                        {formatAccuracyBadge(
                          activeOrder.delivery_accuracy_m,
                          activeOrder.location_source as LocationSource | null | undefined
                        )}
                      </Text>
                      <Text style={styles.distBadge}>
                        {dropDistanceMeters !== null
                          ? `${dropDistanceMeters}m from drop pin`
                          : "Acquiring GPS..."}
                        {gpsAccuracyMeters !== null && gpsAccuracyMeters > 0
                          ? ` (±${gpsAccuracyMeters}m)`
                          : ""}
                        {!within50m
                          ? ` (move within ${effectiveLimitMeters}m)`
                          : ""}
                      </Text>
                    </View>

                    <View style={styles.actionRow}>
                      {activeOrder.delivery_lat !== undefined &&
                        activeOrder.delivery_lng !== undefined && (
                          <Pressable
                            onPress={() =>
                              openGoogleMaps(
                                activeOrder.delivery_lat!,
                                activeOrder.delivery_lng!
                              )
                            }
                            style={[styles.outlineButton, styles.flex]}
                          >
                            <Navigation size={15} color={COLORS.primary} />
                            <Text style={styles.outlineButtonText}>
                              Open in Google Maps
                            </Text>
                          </Pressable>
                        )}

                      {activeOrder.customer_phone ? (
                        <Pressable
                          onPress={() => openDialer(activeOrder.customer_phone)}
                          style={[styles.callButton, styles.flex]}
                        >
                          <Phone size={15} color={COLORS.white} />
                          <Text style={styles.callButtonText}>
                            Call Customer
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>

                    {/* Photo 2: Mandatory Doorstep Handover Photo (50m geofence) */}
                    <View style={styles.photoGateBox}>
                      <Text style={styles.infoPanelTitle}>
                        Photo 2: Doorstep Handover (50m Geofence)
                      </Text>
                      <Text style={styles.mutedText}>
                        Unopened bag only — strictly do not open food lids.
                      </Text>
                      {activeOrder.handover_photo_url ? (
                        <Image
                          source={{ uri: activeOrder.handover_photo_url }}
                          style={styles.photoPreview}
                        />
                      ) : null}
                      <Pressable
                        disabled={!within50m}
                        onPress={() => setCameraMode("handover")}
                        style={[
                          styles.tealButtonRow,
                          !within50m && styles.btnDisabled,
                        ]}
                      >
                        <Camera size={16} color={COLORS.white} />
                        <Text style={styles.tealButtonText}>
                          {hasHandoverPhoto
                            ? "Retake Handover Photo"
                            : within50m
                              ? "Arrived — Take Handover Photo"
                              : "Move within 50m to Enable Arrived"}
                        </Text>
                      </Pressable>
                      {!hasHandoverPhoto && (
                        <Pressable
                          disabled={!within50m || busyJobId !== null}
                          onPress={() => {
                            void handleMarkReachedCustomer(activeOrder);
                          }}
                          style={[
                            styles.reachedButton,
                            (!within50m || busyJobId !== null) &&
                              styles.btnDisabled,
                          ]}
                        >
                          <BellRing size={15} color={COLORS.accent} />
                          <Text style={styles.reachedButtonText}>
                            Notify Customer I&apos;ve Reached
                          </Text>
                        </Pressable>
                      )}
                    </View>

                    {/* Path 2 Real-Time Dispute Photo 3 Prompt */}
                    {needsDisputePhoto ? (
                      <View style={styles.disputePromptBox}>
                        <Text style={styles.disputePromptTitle}>
                          Customer reported an issue — take 1 photo of the
                          opened bag and restaurant bill
                        </Text>
                        <Text style={styles.mutedText}>
                          Uploading unlocks the Issue/Return OTP. Your payout is
                          NOT blocked at the doorstep.
                        </Text>
                        <Pressable
                          onPress={() => setCameraMode("dispute")}
                          style={styles.disputeBtn}
                        >
                          <Camera size={16} color={COLORS.white} />
                          <Text style={styles.tealButtonText}>
                            Take Open-Bag + Bill Photo
                          </Text>
                        </Pressable>
                      </View>
                    ) : null}

                    {/* Path 3: Gate Drop Waived */}
                    {isGateDropWaived ? (
                      <Pressable
                        disabled={completing}
                        onPress={() => void handleCompleteGateDrop(activeOrder)}
                        style={[
                          styles.tealButtonRow,
                          completing && styles.btnDisabled,
                        ]}
                      >
                        <CheckCircle2 size={18} color={COLORS.white} />
                        <Text style={styles.tealButtonText}>
                          Complete Gate Drop (OTP Waived)
                        </Text>
                      </Pressable>
                    ) : hasHandoverPhoto ? (
                      <>
                        <View style={styles.otpBlock}>
                          <Text style={styles.otpLabel}>
                            {activeOrder.handover_mode === "DOORSTEP_ISSUE_OTP"
                              ? "Enter Customer's Issue / Return OTP"
                              : "Enter Customer's 4-Digit Delivery OTP"}
                          </Text>
                          <TextInput
                            value={otpInput}
                            onChangeText={(t) =>
                              setOtpInput(t.replace(/\D/g, "").slice(0, 4))
                            }
                            placeholder="••••"
                            placeholderTextColor={COLORS.textMuted}
                            keyboardType="number-pad"
                            maxLength={4}
                            style={styles.otpInput}
                          />
                        </View>

                        <Pressable
                          disabled={
                            completing ||
                            otpInput.length !== 4 ||
                            !activeOrder.otp_unlocked_at
                          }
                          onPress={() => {
                            void handleCompleteDelivery(activeOrder);
                          }}
                          style={[
                            styles.tealButtonRow,
                            (completing ||
                              otpInput.length !== 4 ||
                              !activeOrder.otp_unlocked_at) &&
                              styles.btnDisabled,
                          ]}
                        >
                          {completing ? (
                            <ActivityIndicator
                              size="small"
                              color={COLORS.white}
                            />
                          ) : (
                            <>
                              <CheckCircle2 size={18} color={COLORS.white} />
                              <Text style={styles.tealButtonText}>
                                Complete Delivery
                              </Text>
                            </>
                          )}
                        </Pressable>

                        {/* Path 4: 3-Minute Deadlock Escape Hatch */}
                        {!timerExpired ? (
                          <Text style={styles.timerHint}>
                            OTP Deadlock Timer: {timerText} remaining
                          </Text>
                        ) : (
                          <View style={styles.deadlockBox}>
                            <Pressable
                              disabled={busyJobId !== null}
                              onPress={() =>
                                void handleEscalateDeadlock(activeOrder)
                              }
                              style={styles.disputeBtn}
                            >
                              <AlertTriangle size={16} color={COLORS.white} />
                              <Text style={styles.tealButtonText}>
                                {activeOrder.deadlock_escalated_at
                                  ? "Escalated — P1 Alert Sent"
                                  : "Escalate — Customer Not Giving OTP"}
                              </Text>
                            </Pressable>
                            <Pressable
                              onPress={() =>
                                void Linking.openURL(ESCALATION_DESK_TEL)
                              }
                              style={styles.outlineButton}
                            >
                              <Phone size={15} color={COLORS.danger} />
                              <Text style={styles.deadlockCallText}>
                                Call Desk: {ESCALATION_DESK_PHONE}
                              </Text>
                            </Pressable>
                          </View>
                        )}
                      </>
                    ) : null}
                  </>
                );
              })()}
          </View>
        )}

        {/* Confirmed Jobs Feed (Zomato/Swiggy Cards + Radius-Locked Preview) */}
        {!activeOrder && (
          <>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>
                Available Pickups (Inside {dispatchConfig.accept_radius_km} km •{" "}
                {actionableJobs.length})
              </Text>
            </View>

            {loading ? (
              <View style={styles.centerBox}>
                <ActivityIndicator size="small" color={COLORS.primary} />
                <Text style={styles.mutedText}>Checking dispatch queue...</Text>
              </View>
            ) : !isOnline ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyTitle}>Offline</Text>
                <Text style={styles.mutedText}>
                  Switch Online above to view restaurant-confirmed deliveries
                  inside the Vijayawada pilot zone.
                </Text>
              </View>
            ) : actionableJobs.length === 0 && previewJobs.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyTitle}>
                  No pickups within {dispatchConfig.preview_radius_km} km
                </Text>
                <Text style={styles.mutedText}>
                  Only orders already confirmed by the kitchen appear here —
                  zero wasted trips!
                </Text>
              </View>
            ) : (
              <>
                {actionableJobs.length === 0 ? (
                  <View style={styles.emptyCard}>
                    <Text style={styles.emptyTitle}>
                      No pickups inside {dispatchConfig.accept_radius_km} km
                    </Text>
                    <Text style={styles.mutedText}>
                      Check nearby locked orders below and move closer to accept.
                    </Text>
                  </View>
                ) : (
                  actionableJobs.map((job) => {
                    const isAccepting = busyJobId === job.id;
                    const payoutPaise =
                      job.driver_payout_paise ??
                      job.delivery_base_paise ??
                      job.delivery_fee_paise;
                    return (
                      <View key={job.id} style={styles.card}>
                        <View style={styles.betweenRow}>
                          <View style={styles.flex}>
                            <View style={styles.row}>
                              <Store size={15} color={COLORS.primary} />
                              <Text style={styles.jobCode}>{job.order_code}</Text>
                              {job.merchant_ready_at ? (
                                <Text
                                  style={{
                                    fontSize: 10,
                                    fontWeight: "800",
                                    color: COLORS.success,
                                    backgroundColor: COLORS.successSoft,
                                    paddingHorizontal: 7,
                                    paddingVertical: 2,
                                    borderRadius: 999,
                                  }}
                                >
                                  Food Ready
                                </Text>
                              ) : null}
                            </View>
                            <Text style={styles.restName}>
                              {job.restaurant?.name ?? "Partner Kitchen"}
                            </Text>
                            <Text style={styles.mutedText}>
                              {job.restaurant?.area ?? "Vijayawada"} •{" "}
                              {job.item_count}{" "}
                              {job.item_count === 1 ? "item" : "items"}
                            </Text>
                          </View>
                          <View style={styles.payoutBadge}>
                            <Text style={styles.payoutLabel}>Your Payout</Text>
                            <Text style={styles.payoutText}>
                              {formatINR(payoutPaise)}
                            </Text>
                          </View>
                        </View>

                        <View style={styles.distanceStrip}>
                          <View style={styles.distanceCol}>
                            <Text style={styles.distanceLabel}>Pickup</Text>
                            <Text style={styles.distanceValue}>
                              {job.pickup_distance_km !== null &&
                              job.pickup_distance_km !== undefined
                                ? `${job.pickup_distance_km.toFixed(1)} km`
                                : "--"}
                            </Text>
                          </View>
                          <View style={[styles.distanceCol, styles.distanceDivider]}>
                            <Text style={styles.distanceLabel}>Drop</Text>
                            <Text style={styles.distanceValue}>
                              {job.drop_distance_km !== null &&
                              job.drop_distance_km !== undefined
                                ? `${job.drop_distance_km.toFixed(1)} km`
                                : `${(job.distance_meters / 1000).toFixed(1)} km`}
                            </Text>
                          </View>
                          <View style={styles.distanceCol}>
                            <Text style={styles.distanceLabel}>Total</Text>
                            <Text style={[styles.distanceValue, styles.distanceTotal]}>
                              {job.total_distance_km !== null &&
                              job.total_distance_km !== undefined
                                ? `${job.total_distance_km.toFixed(1)} km`
                                : "--"}
                            </Text>
                          </View>
                        </View>

                        <View style={styles.dropRow}>
                          <Navigation size={14} color={COLORS.accent} />
                          <Text style={styles.dropText} numberOfLines={2}>
                            {job.delivery_address}
                          </Text>
                        </View>

                        <Pressable
                          disabled={busyJobId !== null}
                          onPress={() => {
                            void handleAcceptJob(job);
                          }}
                          style={[
                            styles.tealButton,
                            busyJobId !== null && styles.btnDisabled,
                          ]}
                        >
                          {isAccepting ? (
                            <ActivityIndicator size="small" color={COLORS.white} />
                          ) : (
                            <Text style={styles.tealButtonText}>
                              Accept Order
                            </Text>
                          )}
                        </Pressable>
                      </View>
                    );
                  })
                )}

                {previewJobs.length > 0 ? (
                  <>
                    <View style={[styles.sectionHeader, { marginTop: 8 }]}>
                      <Text style={styles.sectionTitle}>
                        Nearby Orders — Move Closer to Accept (
                        {dispatchConfig.accept_radius_km}–
                        {dispatchConfig.preview_radius_km} km •{" "}
                        {previewJobs.length})
                      </Text>
                    </View>
                    {previewJobs.map((job) => {
                      const payoutPaise =
                        job.driver_payout_paise ??
                        job.delivery_base_paise ??
                        job.delivery_fee_paise;
                      const acceptRadius =
                        job.accept_radius_km ?? dispatchConfig.accept_radius_km;
                      const distToZone = job.distance_to_zone_km;
                      return (
                        <View
                          key={job.id}
                          style={[styles.card, styles.previewCard]}
                        >
                          <View style={styles.betweenRow}>
                            <View style={styles.flex}>
                              <View style={styles.row}>
                                <Lock size={13} color="#92400E" />
                                <Text style={styles.jobCode}>
                                  {job.order_code}
                                </Text>
                                <Text
                                  style={{
                                    fontSize: 10,
                                    fontWeight: "800",
                                    color: "#92400E",
                                    backgroundColor: "#FEF3C7",
                                    paddingHorizontal: 7,
                                    paddingVertical: 2,
                                    borderRadius: 999,
                                  }}
                                >
                                  Preview
                                </Text>
                                {job.merchant_ready_at ? (
                                  <Text
                                    style={{
                                      fontSize: 10,
                                      fontWeight: "800",
                                      color: COLORS.success,
                                      backgroundColor: COLORS.successSoft,
                                      paddingHorizontal: 7,
                                      paddingVertical: 2,
                                      borderRadius: 999,
                                    }}
                                  >
                                    Food Ready
                                  </Text>
                                ) : null}
                              </View>
                              <Text style={styles.restName}>
                                {job.restaurant?.name ?? "Partner Kitchen"}
                              </Text>
                              <Text style={styles.mutedText}>
                                {job.restaurant?.area ?? "Vijayawada"} •{" "}
                                {job.item_count}{" "}
                                {job.item_count === 1 ? "item" : "items"}
                              </Text>
                            </View>
                            <View style={styles.previewPayoutBadge}>
                              <Text style={styles.previewPayoutLabel}>
                                Your Payout
                              </Text>
                              <Text style={styles.previewPayoutText}>
                                {formatINR(payoutPaise)}
                              </Text>
                            </View>
                          </View>

                          <View style={styles.distanceStrip}>
                            <View style={styles.distanceCol}>
                              <Text style={styles.distanceLabel}>Pickup</Text>
                              <Text style={[styles.distanceValue, { color: "#92400E" }]}>
                                {job.pickup_distance_km !== null &&
                                job.pickup_distance_km !== undefined
                                  ? `${job.pickup_distance_km.toFixed(1)} km`
                                  : "--"}
                              </Text>
                            </View>
                            <View style={[styles.distanceCol, styles.distanceDivider]}>
                              <Text style={styles.distanceLabel}>Drop</Text>
                              <Text style={styles.distanceValue}>
                                {job.drop_distance_km !== null &&
                                job.drop_distance_km !== undefined
                                  ? `${job.drop_distance_km.toFixed(1)} km`
                                  : `${(job.distance_meters / 1000).toFixed(1)} km`}
                              </Text>
                            </View>
                            <View style={styles.distanceCol}>
                              <Text style={styles.distanceLabel}>Total</Text>
                              <Text style={styles.distanceValue}>
                                {job.total_distance_km !== null &&
                                job.total_distance_km !== undefined
                                  ? `${job.total_distance_km.toFixed(1)} km`
                                  : "--"}
                              </Text>
                            </View>
                          </View>

                          <Pressable disabled style={styles.lockedAcceptBtn}>
                            <Lock size={14} color="#4B5563" />
                            <Text style={styles.lockedAcceptBtnText}>
                              {distToZone !== null && distToZone !== undefined
                                ? `Move within ${acceptRadius} km to accept (${distToZone.toFixed(1)} km to zone)`
                                : `Move within ${acceptRadius} km to accept`}
                            </Text>
                          </Pressable>

                          {job.restaurant ? (
                            <Pressable
                              onPress={() =>
                                openGoogleMaps(
                                  job.restaurant!.lat,
                                  job.restaurant!.lng
                                )
                              }
                              style={styles.outlineButton}
                            >
                              <Navigation size={14} color={COLORS.accent} />
                              <Text style={styles.outlineButtonText}>
                                Navigate Toward Restaurant
                              </Text>
                            </Pressable>
                          ) : null}

                          <Text style={styles.previewCaption}>
                            Live demand — a closer rider may accept first.
                          </Text>
                        </View>
                      );
                    })}
                  </>
                ) : null}
              </>
            )}
          </>
        )}
      </ScrollView>

      <BackgroundLocationDisclosureModal
        visible={bgDisclosureOpen}
        onAgree={() => {
          setBgDisclosureOpen(false);
          void startDriverLocationTracking(
            (status) => {
              setGpsShareStatus(status);
            },
            { allowBackgroundRequest: true }
          );
        }}
        onNotNow={() => {
          setBgDisclosureOpen(false);
          if (activeOrderId) {
            setBgDisclosureDismissedOrderId(activeOrderId);
          }
          void startDriverLocationTracking(
            (status) => {
              setGpsShareStatus(status);
            },
            { allowBackgroundRequest: false }
          );
        }}
      />

      <LiveCameraModal
        visible={cameraMode !== null && Boolean(activeOrder)}
        title={
          cameraMode === "pickup"
            ? "Photo 1: Pickup + Bill"
            : cameraMode === "handover"
              ? "Photo 2: Doorstep Handover"
              : "Photo 3: Open-Bag + Bill"
        }
        overlayPrompt={
          cameraMode === "pickup"
            ? `Verify ${activeOrder?.item_count ?? 0} items + bill before sealing`
            : cameraMode === "handover"
              ? "Unopened bag only — do not open lids for hygiene"
              : "Capture opened bag alongside the restaurant bill"
        }
        subPrompt={
          cameraMode === "handover"
            ? "50m GPS geofence • Starts 3-min OTP timer"
            : "GPS + timestamp attached automatically"
        }
        submitting={photoUploading}
        onClose={() => setCameraMode(null)}
        onConfirm={handlePhotoUpload}
      />

      {activeOrder && (
        <PickupQrScannerModal
          visible={pickupQrOpen}
          orderId={activeOrder.id}
          restaurantName={activeOrder.restaurant?.name ?? "Restaurant"}
          onClose={() => setPickupQrOpen(false)}
          onReleased={() => {
            void loadJobs(true);
          }}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.surfaceMuted,
  },
  enableBgBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  enableBgBtnText: {
    color: COLORS.accent,
    fontSize: 10,
    fontWeight: "800",
  },
  content: {
    padding: 16,
    gap: 12,
    paddingBottom: 28,
  },
  flex: {
    flex: 1,
    gap: 2,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  betweenRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  card: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    gap: 10,
  },
  activeCard: {
    borderColor: COLORS.accent,
    borderWidth: 2,
  },
  activeLabel: {
    color: COLORS.accent,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  stepPill: {
    alignSelf: "flex-start",
    backgroundColor: COLORS.surfaceSubtle,
    color: COLORS.primary,
    fontSize: 11,
    fontWeight: "700",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  infoPanel: {
    backgroundColor: COLORS.surfaceMuted,
    borderRadius: 10,
    padding: 12,
    gap: 6,
  },
  infoPanelTitle: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: "800",
  },
  itemsBox: {
    marginTop: 4,
    gap: 3,
  },
  itemLine: {
    color: COLORS.text,
    fontSize: 13,
    fontWeight: "600",
  },
  outlineButton: {
    height: 40,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.primary,
    backgroundColor: COLORS.white,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  outlineButtonText: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "700",
  },
  actionRow: {
    flexDirection: "row",
    gap: 8,
  },
  customerNameText: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: "700",
  },
  callButton: {
    height: 40,
    borderRadius: 10,
    backgroundColor: COLORS.primary,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  callButtonText: {
    color: COLORS.white,
    fontSize: 13,
    fontWeight: "700",
  },
  reachedButton: {
    height: 44,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  reachedButtonText: {
    color: COLORS.accent,
    fontSize: 13,
    fontWeight: "800",
  },
  arrivedBadge: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    backgroundColor: COLORS.accentSoft,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.accent,
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  arrivedBadgeText: {
    color: COLORS.accent,
    fontSize: 13,
    fontWeight: "800",
  },
  otpBlock: {
    gap: 6,
  },
  otpLabel: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "700",
  },
  otpInput: {
    height: 50,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: COLORS.primary,
    backgroundColor: COLORS.white,
    textAlign: "center",
    fontSize: 22,
    fontWeight: "800",
    letterSpacing: 12,
    color: COLORS.primary,
  },
  iconBox: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  iconBoxOk: {
    backgroundColor: COLORS.accentSoft,
  },
  iconBoxWarn: {
    backgroundColor: COLORS.warningSoft,
  },
  cardTitle: {
    color: COLORS.primary,
    fontSize: 15,
    fontWeight: "700",
  },
  mutedText: {
    color: COLORS.textMuted,
    fontSize: 12,
    lineHeight: 17,
  },
  errorBox: {
    backgroundColor: COLORS.dangerSoft,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.danger,
    padding: 10,
  },
  errorText: {
    color: COLORS.danger,
    fontSize: 12,
    fontWeight: "600",
  },
  sectionHeader: {
    marginTop: 2,
  },
  sectionTitle: {
    color: COLORS.primary,
    fontSize: 15,
    fontWeight: "800",
  },
  centerBox: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 20,
  },
  emptyCard: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 20,
    alignItems: "center",
    gap: 6,
  },
  emptyTitle: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: "700",
  },
  jobCode: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "800",
    fontFamily: "monospace",
  },
  payoutBadge: {
    backgroundColor: COLORS.accentSoft,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 12,
    alignItems: "flex-end",
  },
  payoutLabel: {
    color: COLORS.accent,
    fontSize: 9,
    fontWeight: "800",
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  payoutText: {
    color: COLORS.accent,
    fontSize: 16,
    fontWeight: "800",
  },
  previewCard: {
    backgroundColor: "#F9FAFB",
  },
  previewPayoutBadge: {
    backgroundColor: COLORS.white,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: "flex-end",
  },
  previewPayoutLabel: {
    color: COLORS.textMuted,
    fontSize: 9,
    fontWeight: "800",
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  previewPayoutText: {
    color: COLORS.primary,
    fontSize: 16,
    fontWeight: "800",
  },
  distanceStrip: {
    flexDirection: "row",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceMuted,
    overflow: "hidden",
  },
  distanceCol: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 8,
    paddingHorizontal: 4,
  },
  distanceDivider: {
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: COLORS.border,
  },
  distanceLabel: {
    color: COLORS.textMuted,
    fontSize: 10,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  distanceValue: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "800",
    marginTop: 2,
  },
  distanceTotal: {
    color: COLORS.accent,
  },
  lockedAcceptBtn: {
    height: 44,
    borderRadius: 10,
    backgroundColor: "#E5E7EB",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 10,
  },
  lockedAcceptBtnText: {
    color: "#4B5563",
    fontSize: 12,
    fontWeight: "700",
  },
  previewCaption: {
    color: COLORS.textMuted,
    fontSize: 11,
    textAlign: "center",
  },
  restName: {
    color: COLORS.primary,
    fontSize: 16,
    fontWeight: "800",
  },
  dropRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: COLORS.surfaceMuted,
    padding: 9,
    borderRadius: 8,
  },
  dropText: {
    flex: 1,
    color: COLORS.text,
    fontSize: 12,
  },
  structuredAddressBox: {
    backgroundColor: COLORS.white,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 8,
    gap: 2,
  },
  structuredLinePrimary: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "800",
  },
  structuredLandmark: {
    color: "#008F4C",
    fontSize: 12,
    fontWeight: "700",
  },
  accuracyPillText: {
    alignSelf: "flex-start",
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
    fontSize: 10,
    fontWeight: "700",
    color: COLORS.primary,
    overflow: "hidden",
  },
  tealButton: {
    height: 44,
    borderRadius: 10,
    backgroundColor: COLORS.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  tealButtonRow: {
    height: 44,
    borderRadius: 10,
    backgroundColor: COLORS.accent,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  tealButtonText: {
    color: COLORS.white,
    fontSize: 13,
    fontWeight: "800",
  },
  amberArriveBtn: {
    width: "100%",
    height: 44,
    borderRadius: 10,
    backgroundColor: COLORS.warningSoft,
    borderWidth: 1,
    borderColor: COLORS.warning,
    alignItems: "center",
    justifyContent: "center",
  },
  amberArriveBtnText: {
    color: "#92400E",
    fontSize: 13,
    fontWeight: "800",
  },
  btnDisabled: {
    opacity: 0.5,
  },
  lockedBanner: {
    backgroundColor: COLORS.warningSoft,
    borderRadius: 10,
    padding: 10,
    gap: 8,
  },
  lockedRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  lockedText: {
    color: COLORS.warning,
    fontSize: 12,
    fontWeight: "700",
    flex: 1,
  },
  autoOfflineLabel: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: "600",
    flex: 1,
  },
  gpsChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: COLORS.accentSoft,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  gpsDot: {
    width: 6,
    height: 6,
    borderRadius: 999,
    backgroundColor: COLORS.accent,
  },
  gpsChipText: {
    color: COLORS.accent,
    fontSize: 10,
    fontWeight: "700",
  },
  gpsWarnRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  gpsWarnText: {
    color: COLORS.danger,
    fontSize: 10,
    fontWeight: "700",
  },
  gpsSettingsLink: {
    color: COLORS.primary,
    fontSize: 10,
    fontWeight: "800",
    textDecorationLine: "underline",
  },
  photoGateBox: {
    backgroundColor: COLORS.accentSoft,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.accent,
    padding: 12,
    gap: 8,
  },
  photoPreview: { width: "100%", height: 130, borderRadius: 10 },
  navyPhotoBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    height: 44,
    borderRadius: 10,
    backgroundColor: COLORS.primary,
  },
  distBadge: {
    color: COLORS.primary,
    fontSize: 11,
    fontWeight: "800",
    marginTop: 4,
  },
  disputePromptBox: {
    backgroundColor: COLORS.dangerSoft,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: COLORS.danger,
    padding: 12,
    gap: 8,
  },
  disputePromptTitle: {
    color: COLORS.danger,
    fontSize: 13,
    fontWeight: "800",
  },
  disputeBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    height: 44,
    borderRadius: 10,
    backgroundColor: COLORS.danger,
  },
  timerHint: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: "700",
    textAlign: "center",
  },
  deadlockBox: { gap: 8 },
  deadlockCallText: {
    color: COLORS.danger,
    fontSize: 12,
    fontWeight: "800",
  },
});
