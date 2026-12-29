import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  FileText,
  PauseCircle,
  XCircle,
} from "lucide-react-native";
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { z } from "zod";

import { apiGet, apiPost } from "@/lib/api";
import { COLORS } from "@/lib/theme";

const applicationsSchema = z.object({
  applications: z.array(
    z.object({
      id: z.string(),
      user_id: z.string(),
      partner_type: z.enum(["DRIVER", "MERCHANT"]),
      status: z.enum([
        "NOT_APPLIED",
        "PENDING",
        "APPROVED",
        "REJECTED",
        "SUSPENDED",
      ]),
      rejection_reason: z.string().nullable().optional(),
      submitted_at: z.string(),
      reviewed_at: z.string().nullable().optional(),
      documents_json: z.array(
        z.object({
          doc_type: z.string(),
          file_name: z.string(),
          uploaded_at: z.string(),
          signed_url: z.string().nullable().optional(),
        })
      ),
      metadata_json: z.record(z.string(), z.unknown()).optional(),
      applicant: z
        .object({
          id: z.string(),
          full_name: z.string().nullable(),
          phone: z.string(),
          email: z.string().nullable().optional(),
        })
        .nullable()
        .optional(),
    })
  ),
  signed_url_ttl_seconds: z.number().optional(),
});

type Application = z.infer<typeof applicationsSchema>["applications"][number];
type StatusFilter = "PENDING" | "APPROVED" | "REJECTED" | "SUSPENDED" | "ALL";
type TypeFilter = "ALL" | "DRIVER" | "MERCHANT";

function statusStyle(status: string): { bg: string; text: string } {
  switch (status) {
    case "APPROVED":
      return { bg: COLORS.accentSoft, text: COLORS.accentDark };
    case "PENDING":
      return { bg: COLORS.warningSoft, text: COLORS.warning };
    case "REJECTED":
      return { bg: COLORS.dangerSoft, text: COLORS.danger };
    case "SUSPENDED":
      return { bg: "#E2E8F0", text: "#334155" };
    default:
      return { bg: COLORS.surfaceSubtle, text: COLORS.textMuted };
  }
}

export default function AdminApprovalsScreen() {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("PENDING");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("ALL");
  const [applications, setApplications] = useState<Application[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<Application | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const loadApps = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await apiGet(
          `/api/admin/applications?status=${encodeURIComponent(statusFilter)}&type=${encodeURIComponent(typeFilter)}`,
          { schema: applicationsSchema }
        );
        setApplications(res.applications);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Could not load partner applications."
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [statusFilter, typeFilter]
  );

  useEffect(() => {
    void loadApps(false);
  }, [loadApps]);

  const submitDecision = async (
    app: Application,
    decision: "APPROVE" | "REJECT" | "SUSPEND",
    reason?: string
  ) => {
    setBusyId(app.id);
    try {
      await apiPost(`/api/admin/applications/${encodeURIComponent(app.id)}/decision`, {
        decision,
        ...(reason?.trim() ? { reason: reason.trim() } : {}),
      });
      setRejectTarget(null);
      setRejectReason("");
      await loadApps(true);
      Alert.alert(
        "Decision Saved",
        `${app.applicant?.full_name ?? "Partner"} marked as ${decision === "APPROVE" ? "APPROVED" : decision === "REJECT" ? "REJECTED" : "SUSPENDED"}.`
      );
    } catch (err) {
      Alert.alert(
        "Decision Failed",
        err instanceof Error ? err.message : "Please try again."
      );
    } finally {
      setBusyId(null);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right"]}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void loadApps(true)}
            colors={[COLORS.accent]}
            tintColor={COLORS.accent}
          />
        }
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.pillRow}
        >
          {(["PENDING", "APPROVED", "REJECTED", "SUSPENDED", "ALL"] as const).map(
            (s) => (
              <Pressable
                key={s}
                onPress={() => setStatusFilter(s)}
                style={[styles.pill, statusFilter === s && styles.pillActive]}
              >
                <Text
                  style={[
                    styles.pillText,
                    statusFilter === s && styles.pillTextActive,
                  ]}
                >
                  {s}
                </Text>
              </Pressable>
            )
          )}
        </ScrollView>

        <View style={styles.typeRow}>
          {(["ALL", "DRIVER", "MERCHANT"] as const).map((t) => (
            <Pressable
              key={t}
              onPress={() => setTypeFilter(t)}
              style={[
                styles.typeChip,
                typeFilter === t && styles.typeChipActive,
              ]}
            >
              <Text
                style={[
                  styles.typeChipText,
                  typeFilter === t && styles.typeChipTextActive,
                ]}
              >
                {t}
              </Text>
            </Pressable>
          ))}
        </View>

        {error ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : null}

        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator size="large" color={COLORS.accent} />
          </View>
        ) : applications.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyTitle}>No applications found</Text>
            <Text style={styles.mutedSmall}>
              Try changing the status or partner type filters above.
            </Text>
          </View>
        ) : (
          applications.map((app) => {
            const st = statusStyle(app.status);
            const busy = busyId === app.id;
            return (
              <View key={app.id} style={styles.card}>
                <View style={styles.betweenRow}>
                  <View style={styles.typePill}>
                    <Text style={styles.typePillText}>{app.partner_type}</Text>
                  </View>
                  <View style={[styles.statusBadge, { backgroundColor: st.bg }]}>
                    <Text style={[styles.statusBadgeText, { color: st.text }]}>
                      {app.status}
                    </Text>
                  </View>
                </View>

                <View style={{ gap: 2 }}>
                  <Text style={styles.name}>
                    {app.applicant?.full_name || "Unnamed Applicant"}
                  </Text>
                  <Text style={styles.mutedSmall} selectable>
                    {app.applicant?.phone}
                    {app.applicant?.email ? ` • ${app.applicant.email}` : ""}
                  </Text>
                  <Text style={styles.mutedTiny}>
                    Submitted: {new Date(app.submitted_at).toLocaleString()}
                  </Text>
                </View>

                {app.rejection_reason ? (
                  <View style={styles.reasonBox}>
                    <Text style={styles.reasonText}>
                      Reason: {app.rejection_reason}
                    </Text>
                  </View>
                ) : null}

                {/* Signed Partner Documents */}
                {app.documents_json.length > 0 ? (
                  <View style={styles.docsBox}>
                    <Text style={styles.docsLabel}>
                      DOCUMENTS ({app.documents_json.length}) • 10m signed URLs
                    </Text>
                    {app.documents_json.map((doc) => (
                      <View
                        key={`${doc.doc_type}-${doc.uploaded_at}`}
                        style={styles.docRow}
                      >
                        <FileText size={14} color={COLORS.accent} />
                        <View style={{ flex: 1 }}>
                          <Text style={styles.docTitle}>
                            {doc.doc_type.replace(/_/g, " ").toUpperCase()}
                          </Text>
                          <Text style={styles.mutedTiny} numberOfLines={1}>
                            {doc.file_name}
                          </Text>
                        </View>
                        {doc.signed_url ? (
                          <Pressable
                            onPress={() => void Linking.openURL(doc.signed_url!)}
                            style={styles.viewDocBtn}
                          >
                            <ExternalLink size={12} color={COLORS.accentDark} />
                            <Text style={styles.viewDocText}>View</Text>
                          </Pressable>
                        ) : null}
                      </View>
                    ))}
                  </View>
                ) : null}

                <View style={styles.actionRow}>
                  <Pressable
                    disabled={busy || app.status === "APPROVED"}
                    onPress={() => void submitDecision(app, "APPROVE")}
                    style={[
                      styles.approveBtn,
                      (busy || app.status === "APPROVED") && styles.btnDisabled,
                    ]}
                  >
                    <CheckCircle2 size={14} color={COLORS.white} />
                    <Text style={styles.approveText}>Approve</Text>
                  </Pressable>
                  <Pressable
                    disabled={busy}
                    onPress={() => {
                      setRejectTarget(app);
                      setRejectReason(app.rejection_reason ?? "");
                    }}
                    style={[styles.rejectBtn, busy && styles.btnDisabled]}
                  >
                    <XCircle size={14} color={COLORS.danger} />
                    <Text style={styles.rejectText}>Reject</Text>
                  </Pressable>
                  <Pressable
                    disabled={busy || app.status === "SUSPENDED"}
                    onPress={() =>
                      Alert.alert(
                        "Suspend Partner?",
                        `Suspend ${app.applicant?.full_name ?? "this partner"}? They will lose access immediately.`,
                        [
                          { text: "Cancel", style: "cancel" },
                          {
                            text: "Suspend",
                            style: "destructive",
                            onPress: () => void submitDecision(app, "SUSPEND"),
                          },
                        ]
                      )
                    }
                    style={[
                      styles.suspendBtn,
                      (busy || app.status === "SUSPENDED") && styles.btnDisabled,
                    ]}
                  >
                    <PauseCircle size={14} color="#334155" />
                    <Text style={styles.suspendText}>Suspend</Text>
                  </Pressable>
                </View>
              </View>
            );
          })
        )}
      </ScrollView>

      {/* Reject Reason Modal */}
      <Modal
        visible={Boolean(rejectTarget)}
        transparent
        animationType="fade"
        onRequestClose={() => setRejectTarget(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Reject Application</Text>
            <Text style={styles.mutedSmall}>
              Provide a clear reason (minimum 3 characters) for{" "}
              {rejectTarget?.applicant?.full_name ?? "the applicant"}.
            </Text>
            <TextInput
              value={rejectReason}
              onChangeText={setRejectReason}
              placeholder="e.g. Driving license photo is blurry — please re-upload."
              placeholderTextColor={COLORS.textSubtle}
              multiline
              style={styles.reasonInput}
            />
            <View style={styles.actionRow}>
              <Pressable
                onPress={() => setRejectTarget(null)}
                style={styles.cancelBtn}
              >
                <Text style={styles.cancelBtnText}>Cancel</Text>
              </Pressable>
              <Pressable
                disabled={rejectReason.trim().length < 3 || busyId !== null}
                onPress={() => {
                  if (rejectTarget) {
                    void submitDecision(rejectTarget, "REJECT", rejectReason);
                  }
                }}
                style={[
                  styles.confirmRejectBtn,
                  rejectReason.trim().length < 3 && styles.btnDisabled,
                ]}
              >
                <Text style={styles.confirmRejectText}>Confirm Reject</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: COLORS.background },
  content: { padding: 16, gap: 12, paddingBottom: 32 },
  center: { paddingVertical: 40, alignItems: "center" },
  pillRow: { gap: 8 },
  pill: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
  },
  pillActive: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  pillText: { fontSize: 11, fontWeight: "800", color: COLORS.textMuted },
  pillTextActive: { color: COLORS.white },
  typeRow: { flexDirection: "row", gap: 8 },
  typeChip: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: COLORS.surfaceSubtle,
  },
  typeChipActive: { backgroundColor: COLORS.accentSoft, borderWidth: 1, borderColor: COLORS.accent },
  typeChipText: { fontSize: 11, fontWeight: "800", color: COLORS.textMuted },
  typeChipTextActive: { color: COLORS.accentDark },
  errorBox: {
    backgroundColor: COLORS.dangerSoft,
    borderRadius: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: COLORS.danger,
  },
  errorText: { fontSize: 12, color: COLORS.danger, fontWeight: "600" },
  emptyCard: {
    borderRadius: 14,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceSubtle,
    padding: 24,
    alignItems: "center",
    gap: 6,
  },
  emptyTitle: { fontSize: 14, fontWeight: "800", color: COLORS.text },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
    padding: 14,
    gap: 10,
  },
  betweenRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  typePill: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
  },
  typePillText: { color: COLORS.white, fontSize: 10, fontWeight: "800" },
  statusBadge: { paddingHorizontal: 9, paddingVertical: 3, borderRadius: 999 },
  statusBadgeText: { fontSize: 10, fontWeight: "800" },
  name: { fontSize: 16, fontWeight: "800", color: COLORS.text },
  mutedSmall: { fontSize: 12, color: COLORS.textMuted },
  mutedTiny: { fontSize: 10, color: COLORS.textSubtle },
  reasonBox: {
    borderRadius: 8,
    backgroundColor: COLORS.dangerSoft,
    padding: 8,
  },
  reasonText: { fontSize: 11, color: COLORS.danger, fontWeight: "700" },
  docsBox: {
    borderRadius: 12,
    backgroundColor: COLORS.surfaceSubtle,
    padding: 10,
    gap: 8,
  },
  docsLabel: {
    fontSize: 10,
    fontWeight: "800",
    color: COLORS.textMuted,
    letterSpacing: 0.4,
  },
  docRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  docTitle: { fontSize: 11, fontWeight: "800", color: COLORS.text },
  viewDocBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: COLORS.accentSoft,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  viewDocText: { fontSize: 11, fontWeight: "800", color: COLORS.accentDark },
  actionRow: { flexDirection: "row", gap: 8 },
  approveBtn: {
    flex: 1,
    height: 38,
    borderRadius: 10,
    backgroundColor: COLORS.accent,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  approveText: { color: COLORS.white, fontSize: 12, fontWeight: "800" },
  rejectBtn: {
    flex: 1,
    height: 38,
    borderRadius: 10,
    backgroundColor: COLORS.dangerSoft,
    borderWidth: 1,
    borderColor: "rgba(211,47,47,0.3)",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  rejectText: { color: COLORS.danger, fontSize: 12, fontWeight: "800" },
  suspendBtn: {
    flex: 1,
    height: 38,
    borderRadius: 10,
    backgroundColor: "#E2E8F0",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  suspendText: { color: "#334155", fontSize: 12, fontWeight: "800" },
  btnDisabled: { opacity: 0.45 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(17,24,39,0.5)",
    justifyContent: "center",
    padding: 20,
  },
  modalCard: {
    backgroundColor: COLORS.white,
    borderRadius: 18,
    padding: 18,
    gap: 12,
  },
  modalTitle: { fontSize: 17, fontWeight: "800", color: COLORS.text },
  reasonInput: {
    minHeight: 84,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    backgroundColor: COLORS.surfaceMuted,
    padding: 12,
    textAlignVertical: "top",
    color: COLORS.text,
    fontSize: 13,
  },
  cancelBtn: {
    flex: 1,
    height: 42,
    borderRadius: 10,
    backgroundColor: COLORS.surfaceSubtle,
    alignItems: "center",
    justifyContent: "center",
  },
  cancelBtnText: { fontSize: 13, fontWeight: "700", color: COLORS.text },
  confirmRejectBtn: {
    flex: 1.2,
    height: 42,
    borderRadius: 10,
    backgroundColor: COLORS.danger,
    alignItems: "center",
    justifyContent: "center",
  },
  confirmRejectText: { fontSize: 13, fontWeight: "800", color: COLORS.white },
});
