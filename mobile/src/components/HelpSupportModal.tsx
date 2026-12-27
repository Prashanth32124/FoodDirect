import { useState } from "react";
import { useRouter } from "expo-router";
import {
  Camera,
  Headphones,
  MessageCircle,
  Phone,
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

import { LiveCameraModal } from "@/components/LiveCameraModal";
import {
  RefundTrackerCard,
  type MobileRefundTicket,
} from "@/components/RefundTrackerCard";
import { apiPost } from "@/lib/api";
import {
  buildSupportWhatsAppUrl,
  ESCALATION_DESK_PHONE,
  ESCALATION_DESK_TEL,
  PRIMARY_SUPPORT_PHONE,
  PRIMARY_SUPPORT_TEL,
} from "@/lib/support";
import { COLORS } from "@/lib/theme";

type TriageCategory =
  | "LIVE_DELAY"
  | "DELIVERED_NOT_RECEIVED"
  | "MISSING_WRONG_ITEM"
  | "FOOD_QUALITY"
  | "PAYMENT_REFUND"
  | "CANCEL_ORDER";

const OPTIONS: Array<{ key: TriageCategory; label: string; desc: string }> = [
  {
    key: "LIVE_DELAY",
    label: "Live Order Delay / Rider Not Moving",
    desc: "Auto-reassigns rider if >15 mins delayed",
  },
  {
    key: "DELIVERED_NOT_RECEIVED",
    label: "Order Marked Delivered, Not Received",
    desc: "Checks OTP log → Priority 1 callback",
  },
  {
    key: "MISSING_WRONG_ITEM",
    label: "Missing / Wrong Item",
    desc: "Enforces Single-Tick handover verification",
  },
  {
    key: "FOOD_QUALITY",
    label: "Food Quality / Spillage",
    desc: "2-hour window + mandatory live photo",
  },
  {
    key: "PAYMENT_REFUND",
    label: "Payment Deducted / Refund Status",
    desc: "Live 4-step RRN tracker",
  },
  {
    key: "CANCEL_ORDER",
    label: "Cancel Order",
    desc: "Shows exact fee & refund before confirming",
  },
];

export function HelpSupportModal({
  visible,
  orderId,
  orderCode,
  driverPhone,
  refundTickets = [],
  onClose,
  onOrderRefresh,
  onOpenCancel,
}: {
  visible: boolean;
  orderId?: string | null;
  orderCode?: string | null;
  driverPhone?: string | null;
  refundTickets?: MobileRefundTicket[];
  onClose: () => void;
  onOrderRefresh?: () => void;
  onOpenCancel?: () => void;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<TriageCategory | null>(null);
  const [issueSubtype, setIssueSubtype] = useState<
    "MISSING_ITEM" | "WRONG_ITEM" | "SPILLAGE" | "FOOD_QUALITY"
  >("FOOD_QUALITY");
  const [notes, setNotes] = useState("");
  const [claimPhoto, setClaimPhoto] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tickets, setTickets] = useState<MobileRefundTicket[]>(refundTickets);
  const [msg, setMsg] = useState<string | null>(null);

  const submit = async (category: TriageCategory) => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await apiPost<Record<string, unknown>>(
        "/api/support/triage",
        {
          ...(orderId ? { order_id: orderId } : {}),
          category,
          ...(category === "MISSING_WRONG_ITEM" || category === "FOOD_QUALITY"
            ? { issue_subtype: issueSubtype }
            : {}),
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          ...(claimPhoto ? { claim_photo_data_url: claimPhoto } : {}),
        }
      );

      if (category === "PAYMENT_REFUND") {
        setTickets((res.refund_tickets as MobileRefundTicket[]) ?? []);
        setMsg("Showing live refund tracker below.");
      } else {
        setMsg("Support request submitted and linked to order evidence.");
      }
      onOrderRefresh?.();
    } catch (err) {
      Alert.alert(
        "Support Policy",
        err instanceof Error ? err.message : "Could not submit request."
      );
    } finally {
      setBusy(false);
    }
  };

  const displayTickets = tickets.length > 0 ? tickets : refundTickets;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <Headphones size={18} color={COLORS.accent} />
            <Text style={styles.headerTitle}>
              Help &amp; Support {orderCode ? `• ${orderCode}` : ""}
            </Text>
          </View>
          <Pressable onPress={onClose} style={styles.closeBtn}>
            <X size={20} color={COLORS.primary} />
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={styles.content}>
          {/* Dual-Line Support Buttons */}
          <View style={styles.contactRow}>
            <Pressable
              onPress={() =>
                void Linking.openURL(
                  buildSupportWhatsAppUrl(orderCode ?? orderId ?? undefined)
                )
              }
              style={[styles.whatsappBtn, styles.flex]}
            >
              <MessageCircle size={16} color={COLORS.white} />
              <Text style={styles.whatsappText}>WhatsApp Care</Text>
            </Pressable>
            <Pressable
              onPress={() => void Linking.openURL(PRIMARY_SUPPORT_TEL)}
              style={[styles.callBtn, styles.flex]}
            >
              <Phone size={15} color={COLORS.primary} />
              <Text style={styles.callText}>{PRIMARY_SUPPORT_PHONE}</Text>
            </Pressable>
          </View>

          <Pressable
            onPress={() => void Linking.openURL(ESCALATION_DESK_TEL)}
            style={styles.escalationBox}
          >
            <Text style={styles.escalationLabel}>
              Priority Escalation &amp; Partner Desk:
            </Text>
            <Text style={styles.escalationNum}>{ESCALATION_DESK_PHONE}</Text>
          </Pressable>

          {msg ? (
            <View style={styles.okBox}>
              <Text style={styles.okText}>{msg}</Text>
            </View>
          ) : null}

          {!selected ? (
            <View style={styles.list}>
              {OPTIONS.map((opt) => (
                <Pressable
                  key={opt.key}
                  onPress={() => {
                    if (opt.key === "CANCEL_ORDER" && onOpenCancel) {
                      onClose();
                      onOpenCancel();
                      return;
                    }
                    setSelected(opt.key);
                    if (opt.key === "MISSING_WRONG_ITEM") {
                      setIssueSubtype("MISSING_ITEM");
                    } else if (opt.key === "FOOD_QUALITY") {
                      setIssueSubtype("FOOD_QUALITY");
                    }
                    if (opt.key === "PAYMENT_REFUND") {
                      void submit("PAYMENT_REFUND");
                    }
                  }}
                  style={styles.optCard}
                >
                  <Text style={styles.optLabel}>{opt.label}</Text>
                  <Text style={styles.optDesc}>{opt.desc}</Text>
                </Pressable>
              ))}
            </View>
          ) : (
            <View style={styles.detailCard}>
              <View style={styles.between}>
                <Text style={styles.detailTitle}>
                  {OPTIONS.find((o) => o.key === selected)?.label}
                </Text>
                <Pressable onPress={() => setSelected(null)}>
                  <Text style={styles.backLink}>All Options</Text>
                </Pressable>
              </View>

              {selected === "LIVE_DELAY" && driverPhone ? (
                <Pressable
                  onPress={() =>
                    void Linking.openURL(
                      `tel:${driverPhone.replace(/[^\d+]/g, "")}`
                    )
                  }
                  style={styles.navyBtn}
                >
                  <Phone size={15} color={COLORS.white} />
                  <Text style={styles.navyBtnText}>Call Rider Now</Text>
                </Pressable>
              ) : null}

              {selected === "MISSING_WRONG_ITEM" ||
              selected === "FOOD_QUALITY" ? (
                <>
                  <View style={styles.chipRow}>
                    {(selected === "MISSING_WRONG_ITEM"
                      ? (["MISSING_ITEM", "WRONG_ITEM"] as const)
                      : (["FOOD_QUALITY", "SPILLAGE"] as const)
                    ).map((sub) => (
                      <Pressable
                        key={sub}
                        onPress={() => setIssueSubtype(sub)}
                        style={[
                          styles.chip,
                          issueSubtype === sub && styles.chipActive,
                        ]}
                      >
                        <Text
                          style={[
                            styles.chipText,
                            issueSubtype === sub && styles.chipTextActive,
                          ]}
                        >
                          {sub.replaceAll("_", " ")}
                        </Text>
                      </Pressable>
                    ))}
                  </View>

                  <Pressable
                    onPress={() => setCameraOpen(true)}
                    style={styles.photoBtn}
                  >
                    <Camera size={16} color={COLORS.accent} />
                    <Text style={styles.photoBtnText}>
                      {claimPhoto
                        ? "Photo Attached — Retake"
                        : "Take Mandatory Live Photo"}
                    </Text>
                  </Pressable>
                  {claimPhoto ? (
                    <Image
                      source={{ uri: claimPhoto }}
                      style={styles.claimThumb}
                    />
                  ) : null}
                </>
              ) : null}

              {selected === "PAYMENT_REFUND" ? (
                displayTickets.length === 0 ? (
                  <Text style={styles.optDesc}>
                    No refund tickets found for this order.
                  </Text>
                ) : (
                  displayTickets.map((t) => (
                    <RefundTrackerCard
                      key={t.id}
                      ticket={t}
                      onUpdated={() => {
                        void submit("PAYMENT_REFUND");
                        onOrderRefresh?.();
                      }}
                    />
                  ))
                )
              ) : (
                <>
                  <TextInput
                    value={notes}
                    onChangeText={setNotes}
                    placeholder="Briefly describe your issue..."
                    placeholderTextColor={COLORS.textMuted}
                    multiline
                    style={styles.input}
                  />
                  <Pressable
                    disabled={busy}
                    onPress={() => void submit(selected)}
                    style={styles.whatsappBtn}
                  >
                    {busy ? (
                      <ActivityIndicator color={COLORS.white} />
                    ) : (
                      <Text style={styles.whatsappText}>Submit Request</Text>
                    )}
                  </Pressable>
                </>
              )}
            </View>
          )}

          <Pressable
            onPress={() => {
              onClose();
              router.push("/(customer)/refund-policy");
            }}
            style={styles.policyLinkWrap}
          >
            <Text style={styles.policyLink}>
              View Refund &amp; Cancellation Policy
            </Text>
          </Pressable>
        </ScrollView>

        <LiveCameraModal
          visible={cameraOpen}
          title="Capture Claim Evidence"
          overlayPrompt="Take a clear photo of the food item / spillage"
          onClose={() => setCameraOpen(false)}
          onConfirm={(p) => {
            setClaimPhoto(p.photo_data_url);
            setCameraOpen(false);
          }}
        />
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: COLORS.surfaceMuted },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: COLORS.white,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  headerLeft: { flexDirection: "row", alignItems: "center", gap: 8 },
  headerTitle: { color: COLORS.primary, fontSize: 15, fontWeight: "800" },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: COLORS.surfaceSubtle,
    alignItems: "center",
    justifyContent: "center",
  },
  content: { padding: 16, gap: 12, paddingBottom: 32 },
  contactRow: { flexDirection: "row", gap: 8 },
  flex: { flex: 1 },
  whatsappBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 44,
    borderRadius: 12,
    backgroundColor: COLORS.accent,
  },
  whatsappText: { color: COLORS.white, fontSize: 13, fontWeight: "800" },
  callBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 44,
    borderRadius: 12,
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  callText: { color: COLORS.primary, fontSize: 12, fontWeight: "700" },
  escalationBox: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    backgroundColor: COLORS.white,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  escalationLabel: { color: COLORS.textMuted, fontSize: 11, fontWeight: "600" },
  escalationNum: { color: COLORS.primary, fontSize: 12, fontWeight: "800" },
  okBox: {
    backgroundColor: COLORS.accentSoft,
    borderRadius: 10,
    padding: 10,
  },
  okText: { color: COLORS.primary, fontSize: 12, fontWeight: "700" },
  list: { gap: 8 },
  optCard: {
    backgroundColor: COLORS.white,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
  },
  optLabel: { color: COLORS.primary, fontSize: 13, fontWeight: "800" },
  optDesc: { color: COLORS.textMuted, fontSize: 11, marginTop: 2 },
  detailCard: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    gap: 10,
  },
  between: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  detailTitle: {
    flex: 1,
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "800",
  },
  backLink: { color: COLORS.accent, fontSize: 12, fontWeight: "700" },
  navyBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 40,
    borderRadius: 10,
    backgroundColor: COLORS.primary,
  },
  navyBtnText: { color: COLORS.white, fontSize: 12, fontWeight: "700" },
  chipRow: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  chip: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  chipActive: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  chipText: { color: COLORS.primary, fontSize: 11, fontWeight: "700" },
  chipTextActive: { color: COLORS.white },
  photoBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 42,
    borderRadius: 10,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  photoBtnText: { color: COLORS.accent, fontSize: 12, fontWeight: "800" },
  claimThumb: { width: "100%", height: 120, borderRadius: 10 },
  input: {
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 10,
    fontSize: 12,
    minHeight: 60,
    color: COLORS.primary,
    textAlignVertical: "top",
  },
  policyLinkWrap: { alignItems: "center", paddingVertical: 8 },
  policyLink: {
    color: COLORS.accent,
    fontSize: 12,
    fontWeight: "700",
    textDecorationLine: "underline",
  },
});
