import { useCallback, useEffect, useRef, useState } from "react";
import {
  CameraView,
  useCameraPermissions,
  type BarcodeScanningResult,
} from "expo-camera";
import * as Location from "expo-location";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ShieldCheck,
} from "lucide-react-native";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { z } from "zod";

import { ApiError, apiGet, apiPost } from "@/lib/api";
import { formatINR } from "@/lib/money";
import { COLORS } from "@/lib/theme";

const jobsCheckSchema = z.object({
  active_order: z
    .object({
      id: z.string(),
      order_code: z.string(),
      status: z.string(),
      food_base_paise: z.number().int().positive().nullable().optional(),
      food_subtotal_paise: z.number().int().positive(),
      qr_scanned_at: z.string().nullable().optional(),
      payout_transfer_ref: z.string().nullable().optional(),
      restaurant: z
        .object({
          id: z.string(),
          name: z.string(),
          lat: z.number().optional(),
          lng: z.number().optional(),
        })
        .nullable(),
    })
    .nullable(),
});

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

const payoutResponseSchema = z.object({
  paid: z.literal(true),
  already_paid: z.boolean(),
  amount_paise: z.number().int().positive(),
  restaurant_name: z.string(),
  order_code: z.string(),
  pg_transfer_ref: z.string().nullable(),
  scanned_at: z.string(),
  requires_pickup_photo: z.boolean().optional(),
});

type PayoutReceipt = z.infer<typeof payoutResponseSchema>;

export default function DriverScanQrScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ orderId?: string }>();
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();

  const [targetOrderId, setTargetOrderId] = useState<string | null>(
    params.orderId ?? null
  );
  const [targetOrderCode, setTargetOrderCode] = useState<string | null>(null);
  const [targetAmountPaise, setTargetAmountPaise] = useState<number | null>(null);
  const [targetRestaurantName, setTargetRestaurantName] = useState<string | null>(null);
  const [targetRestaurantCoords, setTargetRestaurantCoords] = useState<{
    lat: number;
    lng: number;
  } | null>(null);
  const [geofenceStatus, setGeofenceStatus] = useState<
    "checking" | "allowed" | "blocked"
  >("checking");
  const [geofenceError, setGeofenceError] = useState<string | null>(null);

  const [verifying, setVerifying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pendingTimeout, setPendingTimeout] = useState<{
    transferId: string | null;
    qrString: string;
    message: string;
  } | null>(null);
  const [receipt, setReceipt] = useState<PayoutReceipt | null>(null);

  // Safeguard #3: Keep isSubmittingRef true across errors until explicit "Scan Again" tap
  const isSubmittingRef = useRef(false);

  const devBypassEnabled = process.env.EXPO_PUBLIC_DEV_AUTH_BYPASS === "true";
  const [devPanelOpen, setDevPanelOpen] = useState(false);
  const [manualQr, setManualQr] = useState("");

  const loadActiveOrder = useCallback(async () => {
    try {
      const res = await apiGet("/api/driver/jobs", { schema: jobsCheckSchema });
      if (res.active_order) {
        setTargetOrderId(params.orderId ?? res.active_order.id);
        setTargetOrderCode(res.active_order.order_code);
        setTargetAmountPaise(
          res.active_order.food_base_paise ?? res.active_order.food_subtotal_paise
        );
        setTargetRestaurantName(res.active_order.restaurant?.name ?? null);
        if (
          res.active_order.restaurant &&
          typeof res.active_order.restaurant.lat === "number" &&
          typeof res.active_order.restaurant.lng === "number"
        ) {
          setTargetRestaurantCoords({
            lat: res.active_order.restaurant.lat,
            lng: res.active_order.restaurant.lng,
          });
        }
      }
    } catch {
      // Leave targetOrderId from route params if available
    }
  }, [params.orderId]);

  useEffect(() => {
    void loadActiveOrder();
  }, [loadActiveOrder]);

  const checkRestaurantGeofence = useCallback(async () => {
    if (devBypassEnabled || !targetRestaurantCoords) {
      setGeofenceStatus("allowed");
      setGeofenceError(null);
      return;
    }

    setGeofenceStatus("checking");
    setGeofenceError(null);
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== "granted") {
        setGeofenceStatus("blocked");
        setGeofenceError(
          "Location permission is required to verify you are within 80m of the restaurant counter."
        );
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
          targetRestaurantCoords.lat,
          targetRestaurantCoords.lng
        )
      );
      const effectiveLimit = 80 + Math.min(Math.max(acc, 0), 35);
      if (dist > effectiveLimit) {
        setGeofenceStatus("blocked");
        setGeofenceError(
          `You are ${dist}m away from ${targetRestaurantName ?? "the restaurant"}. Move within 80m of the counter to scan and pay.`
        );
        return;
      }
      setGeofenceStatus("allowed");
    } catch {
      setGeofenceStatus("blocked");
      setGeofenceError(
        "Could not verify your live GPS position. Enable Location Services and retry."
      );
    }
  }, [devBypassEnabled, targetRestaurantCoords, targetRestaurantName]);

  useEffect(() => {
    void checkRestaurantGeofence();
  }, [checkRestaurantGeofence]);

  // Safeguard #3: Auto-recovery polling on bank timeout (cleans up on unmount
  // and stops immediately once OUT_FOR_DELIVERY is detected)
  useEffect(() => {
    if (!pendingTimeout || receipt || !targetOrderId) {
      return;
    }

    let cancelled = false;
    const intervalId = setInterval(() => {
      void (async () => {
        try {
          const res = await apiGet("/api/driver/jobs", {
            schema: jobsCheckSchema,
          });
          if (cancelled) return;

          const active = res.active_order;
          if (
            active &&
            active.id === targetOrderId &&
            active.status === "OUT_FOR_DELIVERY"
          ) {
            clearInterval(intervalId);
            setPendingTimeout(null);
            setErrorMsg(null);
            setReceipt({
              paid: true,
              already_paid: false,
              amount_paise:
                active.food_base_paise ?? active.food_subtotal_paise,
              restaurant_name:
                active.restaurant?.name ?? targetRestaurantName ?? "Restaurant",
              order_code: active.order_code,
              pg_transfer_ref: active.payout_transfer_ref ?? "SETTLED_BY_SUPPORT",
              scanned_at: active.qr_scanned_at ?? new Date().toISOString(),
            });
          }
        } catch {
          // Keep polling quietly while bank/support finishes settlement
        }
      })();
    }, 5_000);

    return () => {
      cancelled = true;
      clearInterval(intervalId);
    };
  }, [pendingTimeout, receipt, targetOrderId, targetRestaurantName]);

  const resetScannerLock = () => {
    isSubmittingRef.current = false;
    setErrorMsg(null);
    setPendingTimeout(null);
  };

  const submitQrPayload = useCallback(
    async (qrString: string) => {
      if (isSubmittingRef.current || receipt) {
        return;
      }
      isSubmittingRef.current = true;
      setVerifying(true);
      setErrorMsg(null);

      try {
        if (!targetOrderId) {
          setErrorMsg(
            "No active order at restaurant found. Arrive at the pickup restaurant first."
          );
          return;
        }

        const perm = await Location.requestForegroundPermissionsAsync();
        if (perm.status !== "granted") {
          setErrorMsg(
            "Precise location permission is required to verify 80m Counter QR proximity. Please grant location access and tap Scan Again."
          );
          return;
        }

        let driverLat: number;
        let driverLng: number;
        let driverAccuracyM: number | undefined;
        try {
          const position = await Location.getCurrentPositionAsync({
            accuracy: Location.Accuracy.High,
          });
          driverLat = position.coords.latitude;
          driverLng = position.coords.longitude;
          driverAccuracyM =
            typeof position.coords.accuracy === "number" &&
            Number.isFinite(position.coords.accuracy)
              ? Math.round(position.coords.accuracy)
              : undefined;
        } catch {
          setErrorMsg(
            "Could not obtain a GPS fix. Move near an open doorway or enable Location Services, then tap Scan Again."
          );
          return;
        }

        const trimmedQr = qrString.trim();
        if (trimmedQr.toUpperCase().startsWith("FDQR1:")) {
          const splitRes = await apiPost<{
            released: boolean;
            already_released: boolean;
            order_code: string;
            restaurant_name: string;
            split: {
              restaurant_amount_paise: number;
              driver_delivery_paise: number;
              driver_tip_paise: number;
            };
          }>(`/api/orders/${encodeURIComponent(targetOrderId)}/pickup-scan`, {
            qr_token: trimmedQr,
            lat: driverLat,
            lng: driverLng,
            ...(driverAccuracyM !== undefined ? { accuracy_m: driverAccuracyM } : {}),
          });
          setPendingTimeout(null);
          setReceipt({
            paid: true,
            already_paid: splitRes.already_released,
            amount_paise: splitRes.split.restaurant_amount_paise,
            restaurant_name: splitRes.restaurant_name,
            order_code: splitRes.order_code,
            pg_transfer_ref: `PICKUP_SPLIT_${splitRes.order_code}`,
            scanned_at: new Date().toISOString(),
          });
          return;
        }

        const result = await apiPost(
          "/api/orders/verify-qr-payout",
          {
            order_id: targetOrderId,
            qr_string: qrString.trim(),
            driver_lat: driverLat,
            driver_lng: driverLng,
            ...(driverAccuracyM !== undefined
              ? { driver_accuracy_m: driverAccuracyM }
              : {}),
          },
          { schema: payoutResponseSchema }
        );

        setPendingTimeout(null);
        setReceipt(result);
      } catch (err) {
        // Keep isSubmittingRef.current === true so CameraView doesn't spam retries
        if (
          err instanceof ApiError &&
          err.status === 502 &&
          err.code === "PAYOUT_TEMPORARY_ERROR"
        ) {
          const detailsRecord =
            err.details && typeof err.details === "object"
              ? (err.details as Record<string, unknown>)
              : undefined;
          const transferId =
            typeof detailsRecord?.transfer_id === "string"
              ? detailsRecord.transfer_id
              : null;
          setErrorMsg(null);
          setPendingTimeout({
            transferId,
            qrString: qrString.trim(),
            message: err.message,
          });
        } else {
          setPendingTimeout(null);
          setErrorMsg(
            err instanceof Error ? err.message : "QR payout verification failed."
          );
        }
      } finally {
        setVerifying(false);
      }
    },
    [receipt, targetOrderId]
  );

  const handleBarcodeScanned = (result: BarcodeScanningResult) => {
    if (isSubmittingRef.current || receipt) {
      return;
    }
    void submitQrPayload(result.data);
  };

  // Full-Screen Green Counter Payment Receipt (show to cashier!)
  if (receipt) {
    return (
      <SafeAreaView
        style={styles.receiptSafeArea}
        edges={["top", "bottom", "left", "right"]}
      >
        <View style={styles.receiptBody}>
          <View style={styles.receiptIconCircle}>
            <CheckCircle2 size={54} color="#059669" />
          </View>
          <Text style={styles.receiptPaidTag}>
            {receipt.already_paid ? "ALREADY SETTLED" : "PAYMENT SUCCESSFUL"}
          </Text>
          <Text style={styles.receiptHeadline}>
            ✓ {formatINR(receipt.amount_paise)} PAID INSTANTLY
          </Text>
          <Text style={styles.receiptRest}>TO {receipt.restaurant_name}</Text>

          <View style={styles.receiptMetaCard}>
            <Text style={styles.receiptMetaLine}>
              Order: {receipt.order_code}
            </Text>
            <Text style={styles.receiptMetaLine}>
              Ref: {receipt.pg_transfer_ref ?? "SETTLED"}
            </Text>
            <Text style={styles.receiptMetaTime}>
              {new Date(receipt.scanned_at).toLocaleString()}
            </Text>
          </View>

          <Text style={styles.receiptShowNote}>
            Show this green screen to the restaurant cashier before leaving with
            the order.
          </Text>

          <Pressable
            onPress={() => router.replace("/(driver)")}
            style={styles.receiptDoneBtn}
          >
            <Text style={styles.receiptDoneText}>
              {receipt.requires_pickup_photo
                ? "Take Pickup + Bill Photo"
                : "Start Delivery to Customer"}
            </Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  if (!cameraPermission) {
    return (
      <SafeAreaView style={styles.centerContainer} edges={["left", "right"]}>
        <ActivityIndicator size="large" color={COLORS.primary} />
        <Text style={styles.mutedText}>Checking camera permissions...</Text>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right"]}>
      {geofenceStatus === "blocked" ? (
        <View style={styles.permissionWrap}>
          <View style={styles.permissionCard}>
            <View style={styles.iconCircle}>
              <AlertTriangle size={26} color={COLORS.danger} />
            </View>
            <Text style={styles.title}>Move Within 80m of Counter</Text>
            <Text style={styles.description}>
              {geofenceError ??
                "You must be within 80m of the restaurant counter to scan and pay."}
            </Text>
            <Pressable
              onPress={() => {
                void checkRestaurantGeofence();
              }}
              style={styles.tealButton}
            >
              <Text style={styles.tealButtonText}>Re-check GPS</Text>
            </Pressable>
          </View>
        </View>
      ) : geofenceStatus === "checking" ? (
        <View style={styles.centerContainer}>
          <ActivityIndicator size="large" color={COLORS.primary} />
          <Text style={styles.mutedText}>
            Checking 80m restaurant counter geofence...
          </Text>
        </View>
      ) : !cameraPermission.granted ? (
        <View style={styles.permissionWrap}>
          <View style={styles.permissionCard}>
            <View style={styles.iconCircle}>
              <Camera size={26} color={COLORS.primary} />
            </View>
            <Text style={styles.title}>Camera Access Required</Text>
            <Text style={styles.description}>
              Allow camera access to scan the merchant&apos;s signed Counter QR
              and settle payment instantly.
            </Text>
            <Pressable
              onPress={() => {
                void requestCameraPermission();
              }}
              style={styles.tealButton}
            >
              <Text style={styles.tealButtonText}>Grant Camera Permission</Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <View style={styles.cameraWrapper}>
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            onBarcodeScanned={handleBarcodeScanned}
          />
          <View style={styles.overlay}>
            <View style={styles.scanFrame} />
            <Text style={styles.scanHint}>
              {targetOrderCode && targetAmountPaise
                ? `${targetOrderCode} • Settle ${formatINR(targetAmountPaise)}`
                : "Align the merchant Counter QR inside the frame"}
            </Text>
          </View>
        </View>
      )}

      <ScrollView
        style={styles.footerScroll}
        contentContainerStyle={styles.footerCard}
        keyboardShouldPersistTaps="handled"
      >
        {verifying ? (
          <View style={styles.row}>
            <ActivityIndicator size="small" color={COLORS.accent} />
            <Text style={styles.footerTitle}>
              Running 5-point verification &amp; instant payout...
            </Text>
          </View>
        ) : pendingTimeout ? (
          <View style={styles.timeoutBox}>
            <View style={styles.row}>
              <AlertTriangle size={18} color={COLORS.warning} />
              <Text style={styles.timeoutTitle}>
                Bank Server Slow — Support Alerted
              </Text>
            </View>
            <Text style={styles.timeoutText}>
              Stay at the counter — we are checking every 5 seconds for automatic
              or support settlement. Do not pay cash.
            </Text>
            <Text style={styles.timeoutRef}>
              Ref: {pendingTimeout.transferId ?? "PENDING"}
            </Text>
            <Pressable
              onPress={() => {
                const qrToRetry = pendingTimeout.qrString;
                isSubmittingRef.current = false;
                void submitQrPayload(qrToRetry);
              }}
              style={styles.amberButton}
            >
              <Text style={styles.amberButtonText}>Retry Payout Now</Text>
            </Pressable>
          </View>
        ) : errorMsg ? (
          <View style={styles.errorBox}>
            <View style={styles.row}>
              <AlertTriangle size={18} color={COLORS.danger} />
              <Text style={styles.errorTitle}>Verification Rejected</Text>
            </View>
            <Text style={styles.errorText}>{errorMsg}</Text>
            <Pressable onPress={resetScannerLock} style={styles.navyButton}>
              <Text style={styles.navyButtonText}>Scan Again</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.row}>
            <ShieldCheck size={18} color={COLORS.accent} />
            <Text style={styles.mutedSmall}>
              5-point check: HMAC signature, active DB token, Restaurant ID, 80m
              GPS geofence &amp; server-locked subtotal.
            </Text>
          </View>
        )}

        {/* Dev Emulator QR Paste Fallback */}
        {devBypassEnabled && (
          <View style={styles.devWrap}>
            <Pressable
              onPress={() => setDevPanelOpen((o) => !o)}
              style={styles.devHeader}
            >
              <Text style={styles.devHeaderText}>Dev: Paste QR Payload</Text>
              {devPanelOpen ? (
                <ChevronUp size={16} color={COLORS.primary} />
              ) : (
                <ChevronDown size={16} color={COLORS.primary} />
              )}
            </Pressable>
            {devPanelOpen && (
              <View style={styles.devBody}>
                <TextInput
                  value={manualQr}
                  onChangeText={setManualQr}
                  placeholder="fd://pay?mid=...&v=1&sig=..."
                  placeholderTextColor={COLORS.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={styles.devInput}
                />
                <Pressable
                  disabled={verifying || manualQr.trim().length === 0}
                  onPress={() => {
                    isSubmittingRef.current = false;
                    void submitQrPayload(manualQr);
                  }}
                  style={[
                    styles.tealButton,
                    (verifying || manualQr.trim().length === 0) &&
                      styles.btnDisabled,
                  ]}
                >
                  <Text style={styles.tealButtonText}>
                    Verify &amp; Settle QR
                  </Text>
                </Pressable>
              </View>
            )}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.primary,
  },
  centerContainer: {
    flex: 1,
    backgroundColor: COLORS.surfaceMuted,
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
    gap: 12,
  },
  permissionWrap: {
    flex: 1,
    backgroundColor: COLORS.surfaceMuted,
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
  },
  permissionCard: {
    width: "100%",
    backgroundColor: COLORS.white,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 24,
    alignItems: "center",
    gap: 12,
  },
  iconCircle: {
    width: 56,
    height: 56,
    borderRadius: 14,
    backgroundColor: COLORS.surfaceSubtle,
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    color: COLORS.primary,
    fontSize: 18,
    fontWeight: "700",
    textAlign: "center",
  },
  description: {
    color: COLORS.textMuted,
    fontSize: 13,
    textAlign: "center",
    lineHeight: 19,
  },
  mutedText: {
    color: COLORS.textMuted,
    fontSize: 13,
  },
  cameraWrapper: {
    flex: 1,
    position: "relative",
    backgroundColor: "#000000",
  },
  overlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
    padding: 24,
  },
  scanFrame: {
    width: 230,
    height: 230,
    borderRadius: 20,
    borderWidth: 3,
    borderColor: COLORS.accent,
    backgroundColor: "transparent",
  },
  scanHint: {
    color: COLORS.white,
    fontSize: 13,
    fontWeight: "700",
    textAlign: "center",
    backgroundColor: "rgba(27,54,93,0.85)",
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
  },
  footerScroll: {
    maxHeight: 260,
    backgroundColor: COLORS.white,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  footerCard: {
    padding: 16,
    gap: 12,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  footerTitle: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: "700",
    flex: 1,
  },
  mutedSmall: {
    flex: 1,
    color: COLORS.textMuted,
    fontSize: 12,
    lineHeight: 17,
  },
  errorBox: {
    backgroundColor: COLORS.dangerSoft,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.danger,
    padding: 12,
    gap: 8,
  },
  errorTitle: {
    color: COLORS.danger,
    fontSize: 14,
    fontWeight: "800",
  },
  errorText: {
    color: COLORS.danger,
    fontSize: 12,
    lineHeight: 17,
  },
  timeoutBox: {
    backgroundColor: COLORS.warningSoft,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.warning,
    padding: 12,
    gap: 8,
  },
  timeoutTitle: {
    color: COLORS.warning,
    fontSize: 14,
    fontWeight: "800",
    flex: 1,
  },
  timeoutText: {
    color: COLORS.text,
    fontSize: 12,
    lineHeight: 17,
  },
  timeoutRef: {
    color: COLORS.warning,
    fontSize: 11,
    fontWeight: "700",
    fontFamily: "monospace",
  },
  amberButton: {
    height: 40,
    borderRadius: 10,
    backgroundColor: COLORS.warning,
    alignItems: "center",
    justifyContent: "center",
  },
  amberButtonText: {
    color: COLORS.white,
    fontSize: 13,
    fontWeight: "700",
  },
  tealButton: {
    width: "100%",
    height: 44,
    borderRadius: 10,
    backgroundColor: COLORS.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  tealButtonText: {
    color: COLORS.white,
    fontSize: 14,
    fontWeight: "700",
  },
  navyButton: {
    height: 40,
    borderRadius: 10,
    backgroundColor: COLORS.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  navyButtonText: {
    color: COLORS.white,
    fontSize: 13,
    fontWeight: "700",
  },
  btnDisabled: {
    opacity: 0.5,
  },
  devWrap: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    overflow: "hidden",
  },
  devHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 9,
    backgroundColor: COLORS.surfaceMuted,
  },
  devHeaderText: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: "700",
  },
  devBody: {
    padding: 10,
    gap: 8,
    backgroundColor: COLORS.white,
  },
  devInput: {
    height: 40,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    paddingHorizontal: 10,
    fontSize: 12,
    fontFamily: "monospace",
    color: COLORS.text,
  },
  receiptSafeArea: {
    flex: 1,
    backgroundColor: "#059669",
  },
  receiptBody: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    gap: 12,
  },
  receiptIconCircle: {
    width: 88,
    height: 88,
    borderRadius: 44,
    backgroundColor: COLORS.white,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  receiptPaidTag: {
    color: "#D1FAE5",
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 1.2,
  },
  receiptHeadline: {
    color: COLORS.white,
    fontSize: 28,
    fontWeight: "900",
    textAlign: "center",
  },
  receiptRest: {
    color: COLORS.white,
    fontSize: 17,
    fontWeight: "700",
    textAlign: "center",
  },
  receiptMetaCard: {
    width: "100%",
    backgroundColor: "rgba(255,255,255,0.16)",
    borderRadius: 14,
    padding: 16,
    gap: 4,
    alignItems: "center",
    marginTop: 6,
  },
  receiptMetaLine: {
    color: COLORS.white,
    fontSize: 14,
    fontWeight: "700",
    fontFamily: "monospace",
  },
  receiptMetaTime: {
    color: "#D1FAE5",
    fontSize: 12,
    marginTop: 2,
  },
  receiptShowNote: {
    color: "#ECFDF5",
    fontSize: 13,
    textAlign: "center",
    lineHeight: 19,
    maxWidth: 290,
  },
  receiptDoneBtn: {
    width: "100%",
    height: 50,
    borderRadius: 12,
    backgroundColor: COLORS.white,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 12,
  },
  receiptDoneText: {
    color: "#059669",
    fontSize: 15,
    fontWeight: "800",
  },
});
