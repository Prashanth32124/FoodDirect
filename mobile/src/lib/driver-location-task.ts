import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";

import { getApiAccessToken } from "@/lib/api";
import { ChunkedSecureStoreAdapter, getSupabaseClient } from "@/lib/supabase";

export const DRIVER_LOCATION_TASK_NAME = "food-direct-driver-location";
const DEV_TOKEN_STORAGE_KEY = "fd_mobile_dev_token";
const MIN_INTERVAL_MS = 5_000;
const MIN_DISPLACEMENT_M = 15;

export type DriverGpsShareStatus =
  | "idle"
  | "sharing-background"
  | "sharing-foreground"
  | "denied"
  | "error";

let lastSentAtMs = 0;
let lastSentCoords: [number, number] | null = null;
let foregroundSubscription: Location.LocationSubscription | null = null;

function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6_371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function resolveAccessToken(): Promise<string | null> {
  const inMemory = getApiAccessToken();
  if (inMemory) return inMemory;

  try {
    const devToken = await ChunkedSecureStoreAdapter.getItem(
      DEV_TOKEN_STORAGE_KEY
    );
    if (devToken) return devToken;
  } catch {
    // Ignore storage lookup errors
  }

  try {
    if (
      process.env.EXPO_PUBLIC_SUPABASE_URL &&
      process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY
    ) {
      const { data } = await getSupabaseClient().auth.getSession();
      if (data.session?.access_token) return data.session.access_token;
    }
  } catch {
    // Ignore session lookup errors
  }

  return null;
}

async function pushDriverLocation(
  location: Location.LocationObject
): Promise<void> {
  const { latitude: lat, longitude: lng, heading: rawHeading } = location.coords;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

  const now = Date.now();
  const movedMeters = lastSentCoords
    ? haversineMeters(lastSentCoords[0], lastSentCoords[1], lat, lng)
    : Infinity;

  if (
    lastSentCoords &&
    now - lastSentAtMs < MIN_INTERVAL_MS &&
    movedMeters <= MIN_DISPLACEMENT_M
  ) {
    return;
  }

  const baseUrl = process.env.EXPO_PUBLIC_API_BASE_URL?.replace(/\/+$/, "");
  if (!baseUrl) return;

  const token = await resolveAccessToken();
  if (!token) return;

  const heading =
    typeof rawHeading === "number" &&
    Number.isFinite(rawHeading) &&
    rawHeading >= 0 &&
    rawHeading <= 360
      ? rawHeading
      : null;

  const accuracyMeters =
    typeof location.coords.accuracy === "number" &&
    Number.isFinite(location.coords.accuracy) &&
    location.coords.accuracy >= 0
      ? Math.round(location.coords.accuracy)
      : null;

  try {
    const res = await fetch(`${baseUrl}/api/driver/location`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        lat,
        lng,
        heading,
        ...(accuracyMeters !== null ? { accuracy_meters: accuracyMeters } : {}),
      }),
    });
    if (res.ok) {
      lastSentAtMs = now;
      lastSentCoords = [lat, lng];
    }
  } catch {
    // Keep prior sent timestamp/coords so offline drops retry cleanly on reconnect
  }
}

// Register top-level background task cleanly (safe inside Expo Go too)
try {
  if (!TaskManager.isTaskDefined(DRIVER_LOCATION_TASK_NAME)) {
    TaskManager.defineTask(DRIVER_LOCATION_TASK_NAME, async ({ data, error }) => {
      if (error || !data) return;
      const locations = (data as { locations?: Location.LocationObject[] })
        .locations;
      if (!Array.isArray(locations) || locations.length === 0) return;
      const latest = locations[locations.length - 1];
      if (latest) {
        await pushDriverLocation(latest);
      }
    });
  }
} catch {
  // TaskManager may be unavailable in restricted environments (fallback handles foreground)
}

export async function hasBackgroundLocationPermission(): Promise<boolean> {
  try {
    const bg = await Location.getBackgroundPermissionsAsync();
    return bg.status === "granted";
  } catch {
    return false;
  }
}

export async function startDriverLocationTracking(
  onStatus: (status: DriverGpsShareStatus) => void,
  options?: { allowBackgroundRequest?: boolean }
): Promise<void> {
  try {
    const fg = await Location.requestForegroundPermissionsAsync();
    if (fg.status !== "granted") {
      onStatus("denied");
      return;
    }

    // Attempt foreground-service background updates ONLY when background permission
    // is already granted OR after the driver explicitly tapped "Agree" on the
    // prominent in-app disclosure modal (`allowBackgroundRequest: true`).
    try {
      const taskAvailable = await TaskManager.isAvailableAsync();
      if (taskAvailable) {
        let bgGranted = await hasBackgroundLocationPermission();
        if (!bgGranted && options?.allowBackgroundRequest) {
          const req = await Location.requestBackgroundPermissionsAsync().catch(
            () => null
          );
          bgGranted = req?.status === "granted";
        }

        if (bgGranted) {
          const alreadyStarted = await Location.hasStartedLocationUpdatesAsync(
            DRIVER_LOCATION_TASK_NAME
          );
          if (!alreadyStarted) {
            await Location.startLocationUpdatesAsync(DRIVER_LOCATION_TASK_NAME, {
              accuracy: Location.Accuracy.High,
              timeInterval: MIN_INTERVAL_MS,
              distanceInterval: MIN_DISPLACEMENT_M,
              pausesUpdatesAutomatically: false,
              showsBackgroundLocationIndicator: true,
              foregroundService: {
                notificationTitle: "Food Direct Delivery Active",
                notificationBody:
                  "Sharing live pickup/delivery location with your customer.",
                notificationColor: "#00A859",
              },
            });
          }
          onStatus("sharing-background");
          return;
        }
      }
    } catch {
      // Gracefully fall back to foreground watchPositionAsync (e.g., Expo Go)
    }

    if (foregroundSubscription) {
      foregroundSubscription.remove();
      foregroundSubscription = null;
    }

    foregroundSubscription = await Location.watchPositionAsync(
      {
        accuracy: Location.Accuracy.High,
        timeInterval: MIN_INTERVAL_MS,
        distanceInterval: MIN_DISPLACEMENT_M,
      },
      (loc) => {
        void pushDriverLocation(loc);
      }
    );
    onStatus("sharing-foreground");
  } catch {
    onStatus("error");
  }
}

export async function stopDriverLocationTracking(): Promise<void> {
  lastSentAtMs = 0;
  lastSentCoords = null;

  if (foregroundSubscription) {
    try {
      foregroundSubscription.remove();
    } catch {
      // Ignore cleanup error
    }
    foregroundSubscription = null;
  }

  try {
    const taskAvailable = await TaskManager.isAvailableAsync();
    if (taskAvailable) {
      const started = await Location.hasStartedLocationUpdatesAsync(
        DRIVER_LOCATION_TASK_NAME
      );
      if (started) {
        await Location.stopLocationUpdatesAsync(DRIVER_LOCATION_TASK_NAME);
      }
    }
  } catch {
    // Ignore stop errors when task was never registered
  }
}
