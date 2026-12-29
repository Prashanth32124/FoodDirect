import { useCallback, useEffect, useRef, useState } from "react";
import { CameraView, useCameraPermissions } from "expo-camera";
import { useRouter } from "expo-router";
import {
  AlertTriangle,
  Camera,
  Check,
  Clock,
  FileText,
  RefreshCw,
  ShieldAlert,
  ShoppingBag,
  Upload,
  X,
} from "lucide-react-native";
import {
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { z } from "zod";

import { RoleHeaderRight } from "@/components/RoleHeaderRight";
import { useAuth, type PartnerApprovalStatus } from "@/context/AuthContext";
import { apiGet, apiPost } from "@/lib/api";
import { COLORS } from "@/lib/theme";

const applicationsResponseSchema = z.object({
  applications: z.array(
    z.object({
      id: z.string(),
      partner_type: z.enum(["DRIVER", "MERCHANT"]),
      status: z.enum([
        "NOT_APPLIED",
        "PENDING",
        "APPROVED",
        "REJECTED",
        "SUSPENDED",
      ]),
      rejection_reason: z.string().nullable(),
      submitted_at: z.string(),
      documents_json: z.array(
        z.object({
          doc_type: z.string(),
          file_name: z.string(),
          uploaded_at: z.string(),
          signed_url: z.string().nullable().optional(),
        })
      ),
    })
  ),
});

type AppRecord = z.infer<typeof applicationsResponseSchema>["applications"][number];

const DRIVER_DOCS = [
  { key: "driving_license", label: "Driving License" },
  { key: "govt_id", label: "Government ID (Aadhaar / PAN)" },
  { key: "vehicle_rc", label: "Vehicle RC" },
] as const;

const MERCHANT_DOCS = [
  { key: "fssai_license", label: "FSSAI License" },
  { key: "pan_gst", label: "PAN / GST Certificate" },
  { key: "bank_proof", label: "Store / Bank Proof" },
] as const;

const GRIEVANCE_EMAIL =
  process.env.EXPO_PUBLIC_GRIEVANCE_EMAIL || "2200032124cseh@gmail.com";

/**
 * Partner Verification Gate for Driver & Restaurant workspaces.
 * SECURITY: Intentionally ZERO `expo-location` imports or calls so background
 * location disclosure and location permission prompts NEVER fire before
 * `driver_status === 'APPROVED'`.
 */
export function PartnerVerificationGate({
  partnerType,
  status,
  rejectionReason,
}: {
  partnerType: "DRIVER" | "MERCHANT";
  status: PartnerApprovalStatus;
  rejectionReason: string | null;
}) {
  const router = useRouter();
  const { refreshMe } = useAuth();
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView | null>(null);

  const isDriver = partnerType === "DRIVER";
  const docFields = isDriver ? DRIVER_DOCS : MERCHANT_DOCS;

  const [application, setApplication] = useState<AppRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [showForm, setShowForm] = useState(status === "NOT_APPLIED");

  const [vehicleNumber, setVehicleNumber] = useState("");
  const [businessName, setBusinessName] = useState("");
  const [fssaiNumber, setFssaiNumber] = useState("");
  const [capturedDocs, setCapturedDocs] = useState<
    Record<string, { doc_type: string; file_name: string; data_url: string; preview_uri: string }>
  >({});

  const [capturingKey, setCapturingKey] = useState<string | null>(null);
  const [cameraBusy, setCameraBusy] = useState(false);
  const [previewDoc, setPreviewDoc] = useState<{
    uri: string;
    dataUrl: string;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (status === "NOT_APPLIED") {
      setShowForm(true);
    } else if (status === "PENDING" || status === "SUSPENDED") {
      setShowForm(false);
    }
  }, [status]);

  const loadApplication = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiGet("/api/partner/applications", {
        schema: applicationsResponseSchema,
      });
      const match = res.applications.find((a) => a.partner_type === partnerType);
      setApplication(match ?? null);
    } catch {
      // Quiet fallback
    } finally {
      setLoading(false);
    }
  }, [partnerType]);

  useEffect(() => {
    void loadApplication();
  }, [loadApplication]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([refreshMe().catch(() => undefined), loadApplication()]);
    } finally {
      setRefreshing(false);
    }
  };

  const handleOpenCamera = async (docKey: string) => {
    setFormError(null);
    if (!cameraPermission?.granted) {
      const res = await requestCameraPermission();
      if (!res.granted) {
        Alert.alert(
          "Camera Required",
          "Allow camera access to capture your verification documents."
        );
        return;
      }
    }
    setPreviewDoc(null);
    setCapturingKey(docKey);
  };

  const handleTakePhoto = async () => {
    if (!cameraRef.current || cameraBusy) return;
    setCameraBusy(true);
    try {
      const pic = await cameraRef.current.takePictureAsync({
        quality: 0.4,
        base64: true,
        skipProcessing: false,
      });
      if (!pic?.base64) {
        Alert.alert("Capture Failed", "Please try capturing the photo again.");
        return;
      }
      setPreviewDoc({
        uri: pic.uri,
        dataUrl: `data:image/jpeg;base64,${pic.base64}`,
      });
    } catch {
      Alert.alert("Capture Failed", "Could not capture document photo.");
    } finally {
      setCameraBusy(false);
    }
  };

  const handleConfirmPhoto = () => {
    if (!capturingKey || !previewDoc) return;
    setCapturedDocs((prev) => ({
      ...prev,
      [capturingKey]: {
        doc_type: capturingKey,
        file_name: `${capturingKey}.jpg`,
        data_url: previewDoc.dataUrl,
        preview_uri: previewDoc.uri,
      },
    }));
    setPreviewDoc(null);
    setCapturingKey(null);
  };

  const handleSubmit = async () => {
    setFormError(null);
    const docs = Object.values(capturedDocs);
    if (docs.length === 0) {
      setFormError("Please capture at least one verification document.");
      return;
    }
    if (isDriver && !vehicleNumber.trim()) {
      setFormError("Please enter your vehicle registration number.");
      return;
    }
    if (!isDriver && !businessName.trim()) {
      setFormError("Please enter your restaurant / kitchen name.");
      return;
    }

    setSubmitting(true);
    try {
      const metadata = isDriver
        ? { vehicle_number: vehicleNumber.trim().toUpperCase() }
        : {
            restaurant_name: businessName.trim(),
            ...(fssaiNumber.trim() ? { fssai_number: fssaiNumber.trim() } : {}),
          };

      await apiPost("/api/partner/applications", {
        partner_type: partnerType,
        metadata,
        documents: docs.map((d) => ({
          doc_type: d.doc_type,
          file_name: d.file_name,
          content_type: "image/jpeg",
          data_url: d.data_url,
        })),
      });

      setCapturedDocs({});
      setShowForm(false);
      await handleRefresh();
      Alert.alert(
        "Submitted",
        "Your documents are under review. Please wait until a Food Direct admin approves your account."
      );
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : "Could not submit documents."
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={["top", "bottom", "left", "right"]}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>
          {isDriver ? "Driver Partner" : "Restaurant Partner"}
        </Text>
        <RoleHeaderRight />
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.card}>
          {status === "PENDING" ? (
            <View style={styles.centerBlock}>
              <View style={[styles.iconCircle, styles.amberCircle]}>
                <Clock size={30} color="#B45309" />
              </View>
              <Text style={styles.title}>Documents Under Review</Text>
              <Text style={styles.body}>
                Your documents are under review. Please wait until a Food Direct
                admin approves your account.
              </Text>
              {application ? (
                <Text style={styles.metaLine}>
                  Submitted on{" "}
                  {new Date(application.submitted_at).toLocaleString()}
                </Text>
              ) : null}
            </View>
          ) : null}

          {status === "REJECTED" && !showForm ? (
            <View style={styles.centerBlock}>
              <View style={[styles.iconCircle, styles.redCircle]}>
                <AlertTriangle size={30} color={COLORS.danger} />
              </View>
              <Text style={styles.title}>Application Needs Updates</Text>
              <View style={styles.reasonBox}>
                <Text style={styles.reasonTitle}>Rejection Reason</Text>
                <Text style={styles.reasonText}>
                  {rejectionReason ||
                    application?.rejection_reason ||
                    "Please re-upload clear verification documents."}
                </Text>
              </View>
              <Pressable
                onPress={() => setShowForm(true)}
                style={styles.darkBtn}
              >
                <Upload size={16} color={COLORS.white} />
                <Text style={styles.darkBtnText}>Re-upload Documents</Text>
              </Pressable>
            </View>
          ) : null}

          {status === "SUSPENDED" ? (
            <View style={styles.centerBlock}>
              <View style={[styles.iconCircle, styles.redCircle]}>
                <ShieldAlert size={30} color={COLORS.danger} />
              </View>
              <Text style={styles.title}>Partner Account Suspended</Text>
              <Text style={styles.body}>
                Your {isDriver ? "driver" : "restaurant partner"} workspace is
                currently suspended. You can still order food in Customer mode
                anytime.
              </Text>
              {rejectionReason || application?.rejection_reason ? (
                <View style={styles.reasonBox}>
                  <Text style={styles.reasonTitle}>Note</Text>
                  <Text style={styles.reasonText}>
                    {rejectionReason || application?.rejection_reason}
                  </Text>
                </View>
              ) : null}
              <Pressable
                onPress={() => void Linking.openURL(`mailto:${GRIEVANCE_EMAIL}`)}
                style={styles.supportBox}
              >
                <Text style={styles.supportLabel}>Support / Grievance Desk</Text>
                <Text style={styles.supportEmail}>{GRIEVANCE_EMAIL}</Text>
              </Pressable>
            </View>
          ) : null}

          {status === "NOT_APPLIED" ? (
            <View style={styles.centerBlock}>
              <Text style={styles.title}>
                Apply as a Food Direct {isDriver ? "Driver" : "Restaurant"}
              </Text>
              <Text style={styles.body}>
                Upload verification documents below. Partner operational screens
                unlock only after admin approval.
              </Text>
            </View>
          ) : null}

          {!showForm &&
          !loading &&
          application &&
          application.documents_json.length > 0 ? (
            <View style={styles.docsSummary}>
              <Text style={styles.sectionLabel}>
                SUBMITTED DOCUMENTS ({application.documents_json.length})
              </Text>
              {application.documents_json.map((doc) => (
                <View
                  key={`${doc.doc_type}-${doc.uploaded_at}`}
                  style={styles.docSummaryRow}
                >
                  <FileText size={16} color={COLORS.accent} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.docSummaryTitle}>
                      {doc.doc_type.replace(/_/g, " ").toUpperCase()}
                    </Text>
                    <Text style={styles.docSummarySub}>{doc.file_name}</Text>
                  </View>
                  {doc.signed_url ? (
                    <Pressable
                      onPress={() => {
                        void Linking.openURL(doc.signed_url!);
                      }}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 5,
                        borderRadius: 8,
                        backgroundColor: COLORS.accentSoft,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 11,
                          fontWeight: "800",
                          color: COLORS.accentDark,
                        }}
                      >
                        View
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ))}
            </View>
          ) : null}

          {showForm && status !== "PENDING" && status !== "SUSPENDED" ? (
            <View style={styles.formBlock}>
              {formError ? (
                <View style={styles.errorBox}>
                  <Text style={styles.errorText}>{formError}</Text>
                </View>
              ) : null}

              {isDriver ? (
                <View style={styles.inputGroup}>
                  <Text style={styles.label}>VEHICLE NUMBER *</Text>
                  <TextInput
                    value={vehicleNumber}
                    onChangeText={setVehicleNumber}
                    placeholder="e.g. AP16AB1234"
                    placeholderTextColor={COLORS.textMuted}
                    autoCapitalize="characters"
                    style={styles.input}
                  />
                </View>
              ) : (
                <View style={{ gap: 10 }}>
                  <View style={styles.inputGroup}>
                    <Text style={styles.label}>RESTAURANT NAME *</Text>
                    <TextInput
                      value={businessName}
                      onChangeText={setBusinessName}
                      placeholder="e.g. Sri Lakshmi Tiffin Center"
                      placeholderTextColor={COLORS.textMuted}
                      style={styles.input}
                    />
                  </View>
                  <View style={styles.inputGroup}>
                    <Text style={styles.label}>FSSAI NUMBER (OPTIONAL)</Text>
                    <TextInput
                      value={fssaiNumber}
                      onChangeText={setFssaiNumber}
                      placeholder="14-digit FSSAI number"
                      placeholderTextColor={COLORS.textMuted}
                      keyboardType="number-pad"
                      style={styles.input}
                    />
                  </View>
                </View>
              )}

              {docFields.map((field) => {
                const chosen = capturedDocs[field.key];
                return (
                  <Pressable
                    key={field.key}
                    onPress={() => void handleOpenCamera(field.key)}
                    style={styles.docPickerRow}
                  >
                    {chosen ? (
                      <Image
                        source={{ uri: chosen.preview_uri }}
                        style={styles.docThumb}
                      />
                    ) : (
                      <View style={styles.docIconBox}>
                        <Camera size={18} color={COLORS.accent} />
                      </View>
                    )}
                    <View style={{ flex: 1 }}>
                      <Text style={styles.docPickerTitle}>{field.label}</Text>
                      <Text style={styles.docPickerSub}>
                        {chosen ? "Photo captured — tap to retake" : "Tap to capture photo"}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}

              <Pressable
                disabled={submitting}
                onPress={() => void handleSubmit()}
                style={[styles.primaryBtn, submitting && styles.disabled]}
              >
                {submitting ? (
                  <ActivityIndicator size="small" color={COLORS.white} />
                ) : (
                  <>
                    <Upload size={16} color={COLORS.white} />
                    <Text style={styles.primaryBtnText}>
                      Submit for Admin Approval
                    </Text>
                  </>
                )}
              </Pressable>
            </View>
          ) : null}

          <View style={styles.footerActions}>
            <Pressable
              onPress={() => router.replace("/(customer)")}
              style={styles.customerBtn}
            >
              <ShoppingBag size={16} color={COLORS.white} />
              <Text style={styles.customerBtnText}>Continue as Customer</Text>
            </Pressable>

            <Pressable
              disabled={refreshing}
              onPress={() => void handleRefresh()}
              style={styles.refreshBtn}
            >
              <RefreshCw size={15} color={COLORS.primary} />
              <Text style={styles.refreshBtnText}>
                {refreshing ? "Checking..." : "Refresh Status"}
              </Text>
            </Pressable>
          </View>
        </View>
      </ScrollView>

      {/* Document Camera Modal (NO location access) */}
      <Modal
        visible={capturingKey !== null}
        animationType="slide"
        onRequestClose={() => setCapturingKey(null)}
      >
        <SafeAreaView style={styles.cameraModal} edges={["top", "bottom"]}>
          <View style={styles.cameraHeader}>
            <Text style={styles.cameraTitle}>Capture Document</Text>
            <Pressable onPress={() => setCapturingKey(null)}>
              <X size={22} color={COLORS.white} />
            </Pressable>
          </View>

          {previewDoc ? (
            <View style={{ flex: 1 }}>
              <Image
                source={{ uri: previewDoc.uri }}
                style={{ flex: 1 }}
                resizeMode="contain"
              />
              <View style={styles.cameraActions}>
                <Pressable
                  onPress={() => setPreviewDoc(null)}
                  style={styles.retakeBtn}
                >
                  <Text style={styles.retakeText}>Retake</Text>
                </Pressable>
                <Pressable
                  onPress={handleConfirmPhoto}
                  style={styles.usePhotoBtn}
                >
                  <Check size={18} color={COLORS.white} />
                  <Text style={styles.usePhotoText}>Use Photo</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <View style={{ flex: 1 }}>
              <CameraView
                ref={cameraRef}
                style={{ flex: 1 }}
                facing="back"
              />
              <View style={styles.cameraActions}>
                <Pressable
                  disabled={cameraBusy}
                  onPress={() => void handleTakePhoto()}
                  style={styles.shutterBtn}
                >
                  {cameraBusy ? (
                    <ActivityIndicator size="small" color={COLORS.white} />
                  ) : (
                    <>
                      <Camera size={20} color={COLORS.white} />
                      <Text style={styles.usePhotoText}>Take Photo</Text>
                    </>
                  )}
                </Pressable>
              </View>
            </View>
          )}
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.surfaceMuted,
  },
  header: {
    backgroundColor: COLORS.primary,
    minHeight: 54,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  headerTitle: {
    color: COLORS.white,
    fontSize: 16,
    fontWeight: "700",
  },
  content: {
    padding: 16,
    paddingBottom: 32,
  },
  card: {
    backgroundColor: COLORS.white,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 18,
    gap: 16,
  },
  centerBlock: {
    alignItems: "center",
    gap: 10,
  },
  iconCircle: {
    width: 60,
    height: 60,
    borderRadius: 30,
    alignItems: "center",
    justifyContent: "center",
  },
  amberCircle: {
    backgroundColor: "#FEF3C7",
  },
  redCircle: {
    backgroundColor: COLORS.dangerSoft,
  },
  title: {
    color: COLORS.primary,
    fontSize: 19,
    fontWeight: "800",
    textAlign: "center",
  },
  body: {
    color: COLORS.textMuted,
    fontSize: 13,
    lineHeight: 20,
    textAlign: "center",
  },
  metaLine: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: "700",
  },
  reasonBox: {
    width: "100%",
    backgroundColor: COLORS.dangerSoft,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.danger,
    padding: 12,
    gap: 4,
  },
  reasonTitle: {
    color: COLORS.danger,
    fontSize: 12,
    fontWeight: "800",
  },
  reasonText: {
    color: COLORS.primary,
    fontSize: 13,
    lineHeight: 19,
  },
  supportBox: {
    width: "100%",
    backgroundColor: COLORS.surfaceMuted,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
    alignItems: "center",
    gap: 2,
  },
  supportLabel: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: "700",
  },
  supportEmail: {
    color: COLORS.accent,
    fontSize: 13,
    fontWeight: "800",
    textDecorationLine: "underline",
  },
  darkBtn: {
    width: "100%",
    height: 46,
    borderRadius: 12,
    backgroundColor: COLORS.primary,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  darkBtnText: {
    color: COLORS.white,
    fontSize: 14,
    fontWeight: "800",
  },
  docsSummary: {
    backgroundColor: COLORS.surfaceMuted,
    borderRadius: 12,
    padding: 12,
    gap: 8,
  },
  sectionLabel: {
    color: COLORS.textMuted,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  docSummaryRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: COLORS.white,
    padding: 10,
    borderRadius: 10,
  },
  docSummaryTitle: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: "800",
  },
  docSummarySub: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
  formBlock: {
    gap: 12,
  },
  errorBox: {
    backgroundColor: COLORS.dangerSoft,
    borderRadius: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: COLORS.danger,
  },
  errorText: {
    color: COLORS.danger,
    fontSize: 12,
    fontWeight: "700",
  },
  inputGroup: {
    gap: 4,
  },
  label: {
    color: COLORS.textMuted,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  input: {
    height: 46,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    backgroundColor: COLORS.surfaceMuted,
    paddingHorizontal: 12,
    fontSize: 14,
    fontWeight: "600",
    color: COLORS.primary,
  },
  docPickerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: COLORS.inputBorder,
    backgroundColor: COLORS.surfaceMuted,
  },
  docIconBox: {
    width: 44,
    height: 44,
    borderRadius: 10,
    backgroundColor: COLORS.accentSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  docThumb: {
    width: 44,
    height: 44,
    borderRadius: 10,
  },
  docPickerTitle: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "800",
  },
  docPickerSub: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
  primaryBtn: {
    height: 48,
    borderRadius: 12,
    backgroundColor: COLORS.accent,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  primaryBtnText: {
    color: COLORS.white,
    fontSize: 14,
    fontWeight: "800",
  },
  disabled: {
    opacity: 0.55,
  },
  footerActions: {
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingTop: 14,
    gap: 10,
  },
  customerBtn: {
    height: 46,
    borderRadius: 12,
    backgroundColor: COLORS.accent,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  customerBtnText: {
    color: COLORS.white,
    fontSize: 14,
    fontWeight: "800",
  },
  refreshBtn: {
    height: 42,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  refreshBtnText: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "700",
  },
  cameraModal: {
    flex: 1,
    backgroundColor: "#000000",
  },
  cameraHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  cameraTitle: {
    color: COLORS.white,
    fontSize: 16,
    fontWeight: "700",
  },
  cameraActions: {
    flexDirection: "row",
    gap: 12,
    padding: 16,
    backgroundColor: "rgba(0,0,0,0.8)",
  },
  shutterBtn: {
    flex: 1,
    height: 50,
    borderRadius: 12,
    backgroundColor: COLORS.accent,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  retakeBtn: {
    flex: 1,
    height: 48,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.18)",
    alignItems: "center",
    justifyContent: "center",
  },
  retakeText: {
    color: COLORS.white,
    fontSize: 14,
    fontWeight: "700",
  },
  usePhotoBtn: {
    flex: 1,
    height: 48,
    borderRadius: 12,
    backgroundColor: COLORS.accent,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  usePhotoText: {
    color: COLORS.white,
    fontSize: 14,
    fontWeight: "800",
  },
});
