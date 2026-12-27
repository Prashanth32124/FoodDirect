import { useRef, useState } from "react";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Location from "expo-location";
import { Camera, Check, RefreshCw, X } from "lucide-react-native";
import {
  ActivityIndicator,
  Image,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { COLORS } from "@/lib/theme";

export interface MobileCapturedPhoto {
  photo_data_url: string;
  lat: number;
  lng: number;
  accuracy_meters?: number;
  capture_source: "LIVE_CAMERA";
}

/**
 * Live-camera-only capture modal using `expo-camera` (zero gallery upload option).
 * Compresses JPEG capture (`quality: 0.35`) to stay around ~150-200 KB and attaches GPS fix.
 */
export function LiveCameraModal({
  visible,
  title,
  overlayPrompt,
  subPrompt,
  submitting = false,
  onClose,
  onConfirm,
}: {
  visible: boolean;
  title: string;
  overlayPrompt: string;
  subPrompt?: string;
  submitting?: boolean;
  onClose: () => void;
  onConfirm: (payload: MobileCapturedPhoto) => Promise<void> | void;
}) {
  const cameraRef = useRef<CameraView | null>(null);
  const [permission, requestPermission] = useCameraPermissions();
  const [previewUri, setPreviewUri] = useState<string | null>(null);
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleClose = () => {
    setPreviewUri(null);
    setPreviewDataUrl(null);
    setError(null);
    onClose();
  };

  const handleCapture = async () => {
    if (!cameraRef.current || busy) return;
    setBusy(true);
    setError(null);
    try {
      const pic = await cameraRef.current.takePictureAsync({
        quality: 0.35,
        base64: true,
        skipProcessing: false,
      });
      if (!pic?.base64) {
        throw new Error("Could not encode captured photo. Please retake.");
      }
      setPreviewUri(pic.uri);
      setPreviewDataUrl(`data:image/jpeg;base64,${pic.base64}`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to capture live photo."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleUpload = async () => {
    if (!previewDataUrl || busy || submitting) return;
    setBusy(true);
    setError(null);
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== "granted") {
        throw new Error(
          "Location permission is required to stamp GPS coordinates on this verification photo."
        );
      }
      const pos = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.High,
      });
      await onConfirm({
        photo_data_url: previewDataUrl,
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        ...(typeof pos.coords.accuracy === "number" &&
        Number.isFinite(pos.coords.accuracy)
          ? { accuracy_meters: Math.round(pos.coords.accuracy) }
          : {}),
        capture_source: "LIVE_CAMERA",
      });
      setPreviewUri(null);
      setPreviewDataUrl(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Photo upload failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={handleClose}>
      <SafeAreaView style={styles.container}>
        <View style={styles.header}>
          <View style={styles.headerText}>
            <Text style={styles.title}>{title}</Text>
            <Text style={styles.subtitle}>
              Live camera only • Gallery disabled
            </Text>
          </View>
          <Pressable onPress={handleClose} style={styles.closeBtn}>
            <X size={20} color={COLORS.white} />
          </Pressable>
        </View>

        {!permission?.granted ? (
          <View style={styles.permissionBox}>
            <Camera size={36} color={COLORS.accentLight} />
            <Text style={styles.permTitle}>Camera Permission Needed</Text>
            <Text style={styles.permDesc}>
              Allow camera access to capture live verification photos.
            </Text>
            <Pressable
              onPress={() => {
                void requestPermission();
              }}
              style={styles.primaryBtn}
            >
              <Text style={styles.primaryBtnText}>Allow Camera</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.previewWrap}>
            {previewUri ? (
              <Image source={{ uri: previewUri }} style={styles.camera} />
            ) : (
              <CameraView
                ref={cameraRef}
                style={styles.camera}
                facing="back"
              />
            )}
            <View style={styles.overlayBanner}>
              <Text style={styles.overlayTitle}>{overlayPrompt}</Text>
              {subPrompt ? (
                <Text style={styles.overlaySub}>{subPrompt}</Text>
              ) : null}
            </View>
          </View>
        )}

        {error ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : null}

        <View style={styles.footer}>
          {!previewDataUrl ? (
            <Pressable
              disabled={!permission?.granted || busy}
              onPress={() => {
                void handleCapture();
              }}
              style={[
                styles.primaryBtn,
                (!permission?.granted || busy) && styles.disabledBtn,
              ]}
            >
              {busy ? (
                <ActivityIndicator color={COLORS.white} />
              ) : (
                <>
                  <Camera size={18} color={COLORS.white} />
                  <Text style={styles.primaryBtnText}>Capture Live Photo</Text>
                </>
              )}
            </Pressable>
          ) : (
            <View style={styles.actionRow}>
              <Pressable
                disabled={busy || submitting}
                onPress={() => {
                  setPreviewUri(null);
                  setPreviewDataUrl(null);
                }}
                style={[styles.secondaryBtn, styles.flex]}
              >
                <RefreshCw size={16} color={COLORS.white} />
                <Text style={styles.secondaryBtnText}>Retake</Text>
              </Pressable>
              <Pressable
                disabled={busy || submitting}
                onPress={() => {
                  void handleUpload();
                }}
                style={[styles.primaryBtn, styles.flex]}
              >
                {busy || submitting ? (
                  <ActivityIndicator color={COLORS.white} />
                ) : (
                  <>
                    <Check size={18} color={COLORS.white} />
                    <Text style={styles.primaryBtnText}>
                      {error ? "Retry Upload" : "Use Photo"}
                    </Text>
                  </>
                )}
              </Pressable>
            </View>
          )}
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#0F172A" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  headerText: { flex: 1 },
  title: { color: COLORS.white, fontSize: 15, fontWeight: "800" },
  subtitle: { color: "#94A3B8", fontSize: 11, marginTop: 2 },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "rgba(255,255,255,0.12)",
    alignItems: "center",
    justifyContent: "center",
  },
  permissionBox: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    gap: 12,
  },
  permTitle: { color: COLORS.white, fontSize: 17, fontWeight: "800" },
  permDesc: { color: "#CBD5E1", fontSize: 13, textAlign: "center" },
  previewWrap: { flex: 1, position: "relative", backgroundColor: "#000" },
  camera: { flex: 1 },
  overlayBanner: {
    position: "absolute",
    top: 14,
    left: 14,
    right: 14,
    backgroundColor: "rgba(0,0,0,0.72)",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "rgba(74,222,128,0.6)",
    padding: 10,
    alignItems: "center",
  },
  overlayTitle: {
    color: "#4ADE80",
    fontSize: 13,
    fontWeight: "800",
    textAlign: "center",
  },
  overlaySub: {
    color: "#E2E8F0",
    fontSize: 11,
    marginTop: 2,
    textAlign: "center",
  },
  errorBox: {
    backgroundColor: "rgba(211,47,47,0.22)",
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  errorText: { color: "#FCA5A5", fontSize: 12, fontWeight: "600" },
  footer: { padding: 14 },
  actionRow: { flexDirection: "row", gap: 10 },
  flex: { flex: 1 },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    height: 48,
    borderRadius: 12,
    backgroundColor: COLORS.accent,
    paddingHorizontal: 16,
  },
  primaryBtnText: { color: COLORS.white, fontSize: 14, fontWeight: "800" },
  secondaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 48,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.14)",
  },
  secondaryBtnText: { color: COLORS.white, fontSize: 13, fontWeight: "700" },
  disabledBtn: { opacity: 0.5 },
});
