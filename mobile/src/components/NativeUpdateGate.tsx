import * as Application from "expo-application";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AppState,
  Linking,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { COLORS } from "@/lib/theme";

const APP_VERSION_URL = "https://food-direct-rosy.vercel.app/api/app-version";
const FALLBACK_DOWNLOAD_URL = "https://food-direct-rosy.vercel.app/download";
const FOREGROUND_THROTTLE_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 6000;

interface AndroidVersionInfo {
  latest_version_code: number;
  latest_version_name: string;
  download_url: string;
  force_update: boolean;
  release_notes: string;
}

interface AppVersionResponse {
  android?: Partial<AndroidVersionInfo>;
}

function resolveSafeHttpsUrl(raw: unknown): string {
  if (typeof raw !== "string") return FALLBACK_DOWNLOAD_URL;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("https://")) return FALLBACK_DOWNLOAD_URL;
  return trimmed;
}

export function NativeUpdateGate() {
  const [updateInfo, setUpdateInfo] = useState<AndroidVersionInfo | null>(null);
  const lastCheckAtRef = useRef(0);
  const dismissedVersionRef = useRef<number | null>(null);
  const inFlightRef = useRef(false);

  const checkForUpdate = useCallback(async (forceCheck = false) => {
    if (Platform.OS !== "android") return;
    if (inFlightRef.current) return;

    const now = Date.now();
    if (!forceCheck && now - lastCheckAtRef.current < FOREGROUND_THROTTLE_MS) {
      return;
    }

    const installedCode = Number(Application.nativeBuildVersion);
    if (!Number.isInteger(installedCode) || installedCode <= 0) {
      return;
    }

    inFlightRef.current = true;
    lastCheckAtRef.current = now;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(APP_VERSION_URL, {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (!response.ok) return;

      const data = (await response.json()) as AppVersionResponse;
      const android = data?.android;
      const latestCode = Number(android?.latest_version_code);
      if (
        !Number.isInteger(latestCode) ||
        latestCode <= 0 ||
        latestCode <= installedCode
      ) {
        return;
      }

      const forceUpdate = android?.force_update === true;
      if (!forceUpdate && dismissedVersionRef.current === latestCode) {
        return;
      }

      setUpdateInfo({
        latest_version_code: latestCode,
        latest_version_name:
          typeof android?.latest_version_name === "string" &&
          android.latest_version_name.trim().length > 0
            ? android.latest_version_name.trim()
            : "",
        download_url: resolveSafeHttpsUrl(android?.download_url),
        force_update: forceUpdate,
        release_notes:
          typeof android?.release_notes === "string"
            ? android.release_notes.trim()
            : "",
      });
    } catch {
      // Fail silently when offline or upstream is unreachable
    } finally {
      clearTimeout(timeoutId);
      inFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (Platform.OS !== "android") return;

    void checkForUpdate(true);

    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        void checkForUpdate(false);
      }
    });

    return () => {
      subscription.remove();
    };
  }, [checkForUpdate]);

  if (!updateInfo) {
    return null;
  }

  const handleUpdatePress = () => {
    void Linking.openURL(updateInfo.download_url).catch(() => {
      // Ignore link-open failures silently
    });
  };

  const handleDismiss = () => {
    if (updateInfo.force_update) return;
    dismissedVersionRef.current = updateInfo.latest_version_code;
    setUpdateInfo(null);
  };

  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={handleDismiss}
    >
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <Text style={styles.badge}>
            {updateInfo.force_update ? "REQUIRED UPDATE" : "UPDATE AVAILABLE"}
          </Text>
          <Text style={styles.title}>
            {updateInfo.latest_version_name
              ? `Food Direct v${updateInfo.latest_version_name}`
              : "New version of Food Direct"}
          </Text>
          <Text style={styles.subtitle}>
            {updateInfo.force_update
              ? "Please update to the latest version to keep ordering smoothly."
              : "A newer Android version is ready with the latest improvements."}
          </Text>

          {updateInfo.release_notes.length > 0 && (
            <View style={styles.notesBox}>
              <Text style={styles.notesLabel}>What&apos;s new</Text>
              <Text style={styles.notesText}>{updateInfo.release_notes}</Text>
            </View>
          )}

          <View style={styles.actions}>
            {!updateInfo.force_update && (
              <Pressable
                style={({ pressed }) => [
                  styles.secondaryButton,
                  pressed && styles.pressed,
                ]}
                onPress={handleDismiss}
              >
                <Text style={styles.secondaryButtonText}>Later</Text>
              </Pressable>
            )}
            <Pressable
              style={({ pressed }) => [
                styles.primaryButton,
                updateInfo.force_update && styles.fullWidthButton,
                pressed && styles.pressed,
              ]}
              onPress={handleUpdatePress}
            >
              <Text style={styles.primaryButtonText}>Update App</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(17, 24, 39, 0.58)",
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
  },
  card: {
    width: "100%",
    maxWidth: 380,
    backgroundColor: COLORS.background,
    borderRadius: 20,
    padding: 22,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  badge: {
    alignSelf: "flex-start",
    backgroundColor: COLORS.accentSoft,
    color: COLORS.accentDark,
    fontSize: 11,
    fontWeight: "800",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    overflow: "hidden",
    marginBottom: 10,
  },
  title: {
    fontSize: 19,
    fontWeight: "800",
    color: COLORS.text,
  },
  subtitle: {
    marginTop: 6,
    fontSize: 14,
    lineHeight: 20,
    color: COLORS.textMuted,
  },
  notesBox: {
    marginTop: 14,
    backgroundColor: COLORS.surfaceSubtle,
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  notesLabel: {
    fontSize: 11,
    fontWeight: "800",
    color: COLORS.text,
    marginBottom: 4,
    textTransform: "uppercase",
  },
  notesText: {
    fontSize: 13,
    lineHeight: 19,
    color: COLORS.textMuted,
  },
  actions: {
    marginTop: 18,
    flexDirection: "row",
    gap: 10,
  },
  secondaryButton: {
    flex: 1,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: COLORS.background,
  },
  secondaryButtonText: {
    fontSize: 14,
    fontWeight: "700",
    color: COLORS.text,
  },
  primaryButton: {
    flex: 1,
    height: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: COLORS.accent,
  },
  fullWidthButton: {
    flex: 1,
  },
  primaryButtonText: {
    fontSize: 14,
    fontWeight: "800",
    color: COLORS.white,
  },
  pressed: {
    opacity: 0.85,
  },
});
