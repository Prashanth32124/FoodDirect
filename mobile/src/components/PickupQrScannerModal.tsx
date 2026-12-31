import { useCallback, useRef, useState } from "react";
import {
  CameraView,
  useCameraPermissions,
  type BarcodeScanningResult,
} from "expo-camera";
import * as Location from "expo-location";
import { CheckCircle2, QrCode, X } from "lucide-react-native";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { apiPost } from "@/lib/api";
import { formatINR } from "@/lib/money";
import { COLORS } from "@/lib/theme";

interface PickupScanResponse {
  released: boolean;
  already_released: boolean;
  order_code: string;
  restaurant_name: string;
  qr_scan_distance_m: number | null;
  qr_proximity_flagged: boolean;
  split: {
    gross_total_paise: number;
    restaurant_amount_paise: number;
    driver_delivery_paise: number;
    driver_tip_paise: number;
    platform_fee_paise: number;
    restaurant_status: string;
    driver_status: string;
  };
}

export function PickupQrScannerModal({
  visible,
  orderId,
  restaurantName,
  onClose,
  onReleased,
}: {
  visible: boolean;
  orderId: string;
  restaurantName: string;
  onClose: () => void;
  onReleased: () => void;
}) {
  const [permission, requestPermission] = useCameraPermissions();
  const [submitting, setSubmitting] = useState(false);
  const [manualToken, setManualToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PickupScanResponse | null>(null);
  const lockRef = useRef(false);

  const submitToken = useCallback(
    async (rawToken: string) => {
      const token = rawToken.trim();
      if (!token || lockRef.current || result) return;
      lockRef.current = true;
      setSubmitting(true);
      setError(null);
      try {
        let coords: { lat?: number; lng?: number; accuracy_m?: number } = {};
        try {
          const perm = await Location.requestForegroundPermissionsAsync();
          if (perm.status === "granted") {
            const pos = await Location.getCurrentPositionAsync({
              accuracy: Location.Accuracy.High,
            });
            coords = {
              lat: pos.coords.latitude,
              lng: pos.coords.longitude,
              ...(typeof pos.coords.accuracy === "number"
                ? { accuracy_m: Math.round(pos.coords.accuracy) }
                : {}),
            };
          }
        } catch {
          // Proceed cleanly; server flags proximity if GPS unavailable
        }

        const res = await apiPost<PickupScanResponse>(
          `/api/orders/${encodeURIComponent(orderId)}/pickup-scan`,
          { qr_token: token, ...coords }
        );
        setResult(res);
        setManualToken("");
        onReleased();
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Could not verify restaurant pickup QR."
        );
      } finally {
        setSubmitting(false);
        lockRef.current = false;
      }
    },
    [onReleased, orderId, result]
  );

  const handleBarcode = useCallback(
    (scan: BarcodeScanningResult) => {
      if (scan.data && !submitting && !result) {
        void submitToken(scan.data);
      }
    },
    [result, submitToken, submitting]
  );

  const handleClose = () => {
    setError(null);
    setResult(null);
    setManualToken("");
    lockRef.current = false;
    onClose();
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      onRequestClose={handleClose}
    >
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <QrCode size={18} color={COLORS.accent} />
            <Text style={styles.headerTitle} numberOfLines={1}>
              Scan {restaurantName} QR
            </Text>
          </View>
          <Pressable onPress={handleClose} style={styles.closeBtn}>
            <X size={18} color={COLORS.text} />
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={styles.body}>
          {result ? (
            <View style={styles.successCard}>
              <CheckCircle2 size={36} color={COLORS.accent} />
              <Text style={styles.successTitle}>
                {result.already_released
                  ? "Restaurant Already Paid"
                  : "Restaurant Payment Released"}
              </Text>
              <Text style={styles.successSummary}>
                {formatINR(result.split.restaurant_amount_paise)} released to{" "}
                {result.restaurant_name} · Your{" "}
                {formatINR(
                  result.split.driver_delivery_paise +
                    result.split.driver_tip_paise
                )}
                {result.split.driver_tip_paise > 0
                  ? ` (incl. ${formatINR(result.split.driver_tip_paise)} tip)`
                  : ""}{" "}
                unlocks at Delivery OTP.
              </Text>
              {result.qr_scan_distance_m !== null && (
                <Text style={styles.metaText}>
                  Verified distance: {result.qr_scan_distance_m}m
                  {result.qr_proximity_flagged ? " (flagged for review)" : ""}
                </Text>
              )}
              <Pressable onPress={handleClose} style={styles.primaryBtn}>
                <Text style={styles.primaryBtnText}>Continue Delivery</Text>
              </Pressable>
            </View>
          ) : (
            <>
              <Text style={styles.subtitle}>
                Point your camera at the pickup sticker unique to {restaurantName}.
              </Text>

              {!permission?.granted ? (
                <View style={styles.permCard}>
                  <Text style={styles.permText}>
                    Camera permission is needed to scan the restaurant pickup QR.
                  </Text>
                  <Pressable
                    onPress={() => void requestPermission()}
                    style={styles.primaryBtn}
                  >
                    <Text style={styles.primaryBtnText}>Allow Camera</Text>
                  </Pressable>
                </View>
              ) : (
                <View style={styles.cameraWrap}>
                  <CameraView
                    style={styles.camera}
                    facing="back"
                    barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                    onBarcodeScanned={handleBarcode}
                  />
                  {submitting && (
                    <View style={styles.overlay}>
                      <ActivityIndicator size="large" color={COLORS.accent} />
                      <Text style={styles.overlayText}>Verifying QR &amp; GPS...</Text>
                    </View>
                  )}
                </View>
              )}

              {error && (
                <View style={styles.errorBox}>
                  <Text style={styles.errorText}>{error}</Text>
                </View>
              )}

              <View style={styles.manualCard}>
                <Text style={styles.manualLabel}>
                  Or paste QR token manually
                </Text>
                <TextInput
                  value={manualToken}
                  onChangeText={setManualToken}
                  placeholder="FDQR1:..."
                  placeholderTextColor={COLORS.textMuted}
                  autoCapitalize="none"
                  style={styles.input}
                />
                <Pressable
                  disabled={submitting || !manualToken.trim()}
                  onPress={() => void submitToken(manualToken)}
                  style={[
                    styles.primaryBtn,
                    (!manualToken.trim() || submitting) && styles.btnDisabled,
                  ]}
                >
                  <Text style={styles.primaryBtnText}>
                    {submitting ? "Verifying..." : "Verify Token"}
                  </Text>
                </Pressable>
              </View>
            </>
          )}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: COLORS.white },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  headerLeft: { flexDirection: "row", alignItems: "center", gap: 8, flex: 1 },
  headerTitle: {
    fontSize: 16,
    fontWeight: "800",
    color: COLORS.text,
    includeFontPadding: false,
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: COLORS.surfaceMuted,
    alignItems: "center",
    justifyContent: "center",
  },
  body: { padding: 16, gap: 14 },
  subtitle: { fontSize: 13, color: COLORS.textMuted, lineHeight: 19 },
  permCard: {
    padding: 18,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceMuted,
    gap: 12,
  },
  permText: { fontSize: 13, color: COLORS.text },
  cameraWrap: {
    height: 290,
    borderRadius: 16,
    overflow: "hidden",
    backgroundColor: "#000",
    position: "relative",
  },
  camera: { flex: 1 },
  overlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(0,0,0,0.55)",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  overlayText: { color: "#fff", fontSize: 13, fontWeight: "700" },
  errorBox: {
    backgroundColor: COLORS.dangerSoft,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.danger,
    padding: 10,
  },
  errorText: { color: COLORS.danger, fontSize: 12, fontWeight: "700" },
  manualCard: {
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    gap: 10,
  },
  manualLabel: { fontSize: 12, fontWeight: "700", color: COLORS.text },
  input: {
    height: 42,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    paddingHorizontal: 10,
    fontSize: 12,
    color: COLORS.text,
  },
  primaryBtn: {
    height: 44,
    borderRadius: 12,
    backgroundColor: COLORS.accent,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  primaryBtnText: { color: COLORS.white, fontSize: 14, fontWeight: "800" },
  btnDisabled: { opacity: 0.5 },
  successCard: {
    alignItems: "center",
    padding: 20,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
    gap: 10,
  },
  successTitle: { fontSize: 17, fontWeight: "800", color: COLORS.primary },
  successSummary: {
    fontSize: 13,
    lineHeight: 20,
    color: COLORS.text,
    textAlign: "center",
    fontWeight: "600",
  },
  metaText: { fontSize: 11, color: COLORS.textMuted },
});
