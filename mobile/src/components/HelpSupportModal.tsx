import { useCallback, useEffect, useState } from "react";
import { useRouter } from "expo-router";
import {
  Camera,
  Headphones,
  MessageCircle,
  Phone,
  Ticket,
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

import { LiveCameraModal } from "@/components/LiveCameraModal";
import {
  RefundTrackerCard,
  type MobileRefundTicket,
} from "@/components/RefundTrackerCard";
import { apiGet, apiPost } from "@/lib/api";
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

export interface MobileSupportOrderOption {
  id: string;
  order_code: string;
  status: string;
  restaurant_name?: string | null;
  created_at?: string;
}

const supportTicketSchema = z.object({
  id: z.string(),
  order_id: z.string().nullable().optional(),
  category: z.string(),
  priority: z.number(),
  status: z.string(),
  summary: z.string(),
  created_at: z.string(),
});

const ticketsResponseSchema = z.object({
  support_tickets: z.array(supportTicketSchema).optional(),
  refund_tickets: z
    .array(
      z.object({
        id: z.string(),
        issue_type: z.string(),
        refund_amount_paise: z.number(),
        destination: z.enum(["WALLET", "ORIGINAL_SOURCE"]),
        status: z.enum([
          "ISSUE_LOGGED",
          "APPROVED",
          "INITIATED",
          "CREDITED",
          "REJECTED",
        ]),
        rrn_number: z.string().nullable(),
        fault_party: z.string().nullable(),
        notes: z.string().nullable(),
      })
    )
    .optional(),
});

const recentOrdersResponseSchema = z.object({
  orders: z.array(
    z.object({
      id: z.string(),
      order_code: z.string(),
      status: z.string(),
      created_at: z.string().optional(),
      restaurant: z.object({ name: z.string() }).nullable().optional(),
    })
  ),
});

type MobileSupportTicket = z.infer<typeof supportTicketSchema>;

const ORDER_SPECIFIC_CATEGORIES = new Set<TriageCategory>([
  "LIVE_DELAY",
  "DELIVERED_NOT_RECEIVED",
  "MISSING_WRONG_ITEM",
  "FOOD_QUALITY",
  "CANCEL_ORDER",
]);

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

const CONTACT_WEB_URL = "https://food-direct-rosy.vercel.app/contact";

export function HelpSupportModal({
  visible,
  orderId,
  orderCode,
  driverPhone,
  refundTickets = [],
  recentOrders = [],
  onClose,
  onOrderRefresh,
  onOpenCancel,
}: {
  visible: boolean;
  orderId?: string | null;
  orderCode?: string | null;
  driverPhone?: string | null;
  refundTickets?: MobileRefundTicket[];
  recentOrders?: MobileSupportOrderOption[];
  onClose: () => void;
  onOrderRefresh?: () => void;
  onOpenCancel?: () => void;
}) {
  const router = useRouter();
  const [activeOrderId, setActiveOrderId] = useState<string | null>(
    orderId ?? null
  );
  const [activeOrderCode, setActiveOrderCode] = useState<string | null>(
    orderCode ?? null
  );
  const [selected, setSelected] = useState<TriageCategory | null>(null);
  const [issueSubtype, setIssueSubtype] = useState<
    "MISSING_ITEM" | "WRONG_ITEM" | "SPILLAGE" | "FOOD_QUALITY"
  >("FOOD_QUALITY");
  const [notes, setNotes] = useState("");
  const [claimPhoto, setClaimPhoto] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tickets, setTickets] = useState<MobileRefundTicket[]>(refundTickets);
  const [mySupportTickets, setMySupportTickets] = useState<
    MobileSupportTicket[]
  >([]);
  const [myRefundTickets, setMyRefundTickets] = useState<MobileRefundTicket[]>(
    []
  );
  const [fetchedOrders, setFetchedOrders] = useState<
    MobileSupportOrderOption[]
  >([]);
  const [ticketsLoading, setTicketsLoading] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const effectiveOrderId = orderId ?? activeOrderId;
  const effectiveOrderCode = orderId ? orderCode ?? null : activeOrderCode;
  const availableOrders =
    recentOrders.length > 0 ? recentOrders : fetchedOrders;

  const loadTickets = useCallback(async (filterOrderId?: string | null) => {
    setTicketsLoading(true);
    try {
      const qs = filterOrderId
        ? `?order_id=${encodeURIComponent(filterOrderId)}`
        : "";
      const res = await apiGet(`/api/support/tickets${qs}`, {
        schema: ticketsResponseSchema,
      });
      setMySupportTickets(res.support_tickets ?? []);
      setMyRefundTickets((res.refund_tickets as MobileRefundTicket[]) ?? []);
    } catch {
      // Non-blocking for guests or offline state
    } finally {
      setTicketsLoading(false);
    }
  }, []);

  useEffect(() => {
    setActiveOrderId(orderId ?? null);
    setActiveOrderCode(orderCode ?? null);
    setSelected(null);
    setMsg(null);
    setNotes("");
    setClaimPhoto(null);
    setTickets(refundTickets);

    if (!visible) return;
    void loadTickets(orderId ?? null);

    if (!orderId && recentOrders.length === 0) {
      apiGet("/api/orders", { schema: recentOrdersResponseSchema })
        .then((res) => {
          setFetchedOrders(
            res.orders.slice(0, 10).map((o) => ({
              id: o.id,
              order_code: o.order_code,
              status: o.status,
              restaurant_name: o.restaurant?.name ?? null,
              created_at: o.created_at,
            }))
          );
        })
        .catch(() => {
          // Ignore auth/network errors in general support mode
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, orderId, orderCode]);

  const submit = async (category: TriageCategory) => {
    if (ORDER_SPECIFIC_CATEGORIES.has(category) && !effectiveOrderId) {
      Alert.alert(
        "Select an Order",
        "Pick a recent order above for order-specific help, or tap WhatsApp Support / Call +91 8520834294."
      );
      return;
    }

    setBusy(true);
    setMsg(null);
    try {
      const res = await apiPost<Record<string, unknown>>(
        "/api/support/triage",
        {
          ...(effectiveOrderId ? { order_id: effectiveOrderId } : {}),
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
      } else if (res.auto_reassigned === true) {
        setMsg(
          "Your order has been automatically reassigned to the next available delivery partner."
        );
      } else if (res.auto_reversal_triggered === true) {
        setMsg(
          "An automatic refund reversal has been triggered for this order. Track status below."
        );
      } else {
        const cancelPolicy = res.cancel_policy as
          | { delay_90m_unlocked?: boolean }
          | undefined;
        const eligibility = res.eligibility as
          | { auto_approve_full_refund?: boolean }
          | undefined;
        const elapsedMins =
          typeof res.elapsed_mins === "number" ? res.elapsed_mins : null;

        if (cancelPolicy?.delay_90m_unlocked) {
          setMsg(
            `90-minute delay protection unlocked${elapsedMins !== null ? ` (${elapsedMins} mins elapsed)` : ""}. You can cancel with a full refund now.`
          );
        } else if (eligibility?.auto_approve_full_refund) {
          setMsg(
            "Eligible for auto-approved full refund — our team is finalizing credit to your account."
          );
        } else if (elapsedMins !== null) {
          setMsg(
            `Support request submitted (${elapsedMins} mins elapsed) and linked to order evidence.`
          );
        } else {
          setMsg("Support request submitted and linked to order evidence.");
        }
      }
      void loadTickets(effectiveOrderId);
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

  const displayTickets =
    tickets.length > 0
      ? tickets
      : refundTickets.length > 0
        ? refundTickets
        : myRefundTickets;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <Headphones size={18} color={COLORS.accent} />
            <View style={{ flex: 1 }}>
              <Text style={styles.headerTitle} numberOfLines={1}>
                Help &amp; Support{" "}
                {effectiveOrderCode ? `• ${effectiveOrderCode}` : ""}
              </Text>
              <Text style={styles.headerSubtitle}>
                Live support (7 AM – 11 PM IST) • Policy-backed refund tracking
              </Text>
            </View>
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
                  buildSupportWhatsAppUrl(
                    effectiveOrderCode ?? effectiveOrderId ?? undefined
                  )
                )
              }
              style={[styles.whatsappBtn, styles.flex]}
            >
              <MessageCircle size={16} color={COLORS.white} />
              <Text style={styles.whatsappText}>WhatsApp Support</Text>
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

          {/* General Support Mode: Recent Order Picker */}
          {!orderId ? (
            <View style={styles.orderPickerBox}>
              {availableOrders.length > 0 ? (
                <>
                  <Text style={styles.orderPickerLabel}>
                    Select a Recent Order (optional)
                  </Text>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.orderPillRow}
                  >
                    <Pressable
                      onPress={() => {
                        setActiveOrderId(null);
                        setActiveOrderCode(null);
                        setTickets([]);
                        void loadTickets(null);
                      }}
                      style={[
                        styles.chip,
                        activeOrderId === null && styles.chipActive,
                      ]}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          activeOrderId === null && styles.chipTextActive,
                        ]}
                      >
                        General Query
                      </Text>
                    </Pressable>
                    {availableOrders.map((o) => {
                      const isPicked = activeOrderId === o.id;
                      return (
                        <Pressable
                          key={o.id}
                          onPress={() => {
                            setActiveOrderId(o.id);
                            setActiveOrderCode(o.order_code);
                            setTickets([]);
                            void loadTickets(o.id);
                          }}
                          style={[styles.chip, isPicked && styles.chipActive]}
                        >
                          <Text
                            style={[
                              styles.chipText,
                              isPicked && styles.chipTextActive,
                            ]}
                          >
                            {o.order_code}
                            {o.restaurant_name ? ` • ${o.restaurant_name}` : ""}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                </>
              ) : (
                <Text style={styles.optDesc}>
                  General Support Mode: Call, WhatsApp, or check tickets anytime
                  — even with zero orders.
                </Text>
              )}
            </View>
          ) : null}

          {msg ? (
            <View style={styles.okBox}>
              <Text style={styles.okText}>{msg}</Text>
            </View>
          ) : null}

          {!selected ? (
            <>
              <View style={styles.list}>
                {OPTIONS.map((opt) => {
                  const needsOrder =
                    ORDER_SPECIFIC_CATEGORIES.has(opt.key) && !effectiveOrderId;
                  return (
                    <Pressable
                      key={opt.key}
                      onPress={() => {
                        if (needsOrder) {
                          Alert.alert(
                            "Select an Order",
                            availableOrders.length > 0
                              ? "Select a recent order above for this issue, or tap WhatsApp Support / Call +91 8520834294."
                              : "This option applies to a specific order. Tap WhatsApp Support or Call +91 8520834294 for general queries."
                          );
                          return;
                        }
                        if (opt.key === "CANCEL_ORDER" && onOpenCancel && orderId) {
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
                      style={[styles.optCard, needsOrder && styles.optCardMuted]}
                    >
                      <Text style={styles.optLabel}>{opt.label}</Text>
                      <Text style={styles.optDesc}>
                        {needsOrder
                          ? "Select an order above or call/WhatsApp support"
                          : opt.desc}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {/* My Support & Refund Tickets */}
              <View style={styles.ticketsSection}>
                <View style={styles.between}>
                  <View style={styles.headerLeft}>
                    <Ticket size={15} color={COLORS.accent} />
                    <Text style={styles.sectionTitle}>
                      My Support &amp; Refund Tickets
                    </Text>
                  </View>
                  {ticketsLoading ? (
                    <ActivityIndicator size="small" color={COLORS.accent} />
                  ) : null}
                </View>

                {myRefundTickets.length === 0 &&
                mySupportTickets.length === 0 ? (
                  <View style={styles.emptyTicketsBox}>
                    <Text style={styles.optDesc}>
                      {ticketsLoading
                        ? "Loading your tickets..."
                        : "No support or refund tickets raised yet."}
                    </Text>
                  </View>
                ) : (
                  <View style={styles.list}>
                    {myRefundTickets.slice(0, 5).map((t) => (
                      <RefundTrackerCard
                        key={t.id}
                        ticket={t}
                        onUpdated={() => {
                          void loadTickets(effectiveOrderId);
                          onOrderRefresh?.();
                        }}
                      />
                    ))}
                    {mySupportTickets.slice(0, 5).map((t) => (
                      <View key={t.id} style={styles.ticketCard}>
                        <View style={styles.between}>
                          <Text style={styles.ticketTitle}>
                            P{t.priority} • {t.category.replaceAll("_", " ")}
                          </Text>
                          <Text style={styles.ticketStatus}>{t.status}</Text>
                        </View>
                        <Text style={styles.optDesc}>{t.summary}</Text>
                        <Text style={styles.ticketTime}>
                          {new Date(t.created_at).toLocaleString()}
                        </Text>
                      </View>
                    ))}
                  </View>
                )}
              </View>
            </>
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
                    No refund tickets found yet.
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

          <View style={styles.linksRow}>
            <Pressable
              onPress={() => {
                onClose();
                router.push("/(customer)/refund-policy");
              }}
              style={styles.policyLinkWrap}
            >
              <Text style={styles.policyLink}>
                Refund &amp; Cancellation Policy
              </Text>
            </Pressable>
            <Text style={styles.dotSep}>•</Text>
            <Pressable
              onPress={() => void Linking.openURL(CONTACT_WEB_URL)}
              style={styles.policyLinkWrap}
            >
              <Text style={styles.contactLink}>Contact Us</Text>
            </Pressable>
          </View>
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
  headerLeft: { flexDirection: "row", alignItems: "center", gap: 8, flex: 1 },
  headerTitle: { color: COLORS.primary, fontSize: 15, fontWeight: "800" },
  headerSubtitle: {
    color: COLORS.textMuted,
    fontSize: 10,
    fontWeight: "600",
  },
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
  orderPickerBox: {
    backgroundColor: COLORS.white,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
    gap: 8,
  },
  orderPickerLabel: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: "800",
  },
  orderPillRow: { gap: 8, paddingVertical: 2 },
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
  optCardMuted: { opacity: 0.72 },
  optLabel: { color: COLORS.primary, fontSize: 13, fontWeight: "800" },
  optDesc: { color: COLORS.textMuted, fontSize: 11, marginTop: 2 },
  ticketsSection: {
    marginTop: 6,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    gap: 8,
  },
  sectionTitle: { color: COLORS.primary, fontSize: 13, fontWeight: "800" },
  emptyTicketsBox: {
    backgroundColor: COLORS.white,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
  },
  ticketCard: {
    backgroundColor: COLORS.white,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 10,
    gap: 3,
  },
  ticketTitle: { color: COLORS.primary, fontSize: 12, fontWeight: "800" },
  ticketStatus: {
    color: COLORS.primary,
    fontSize: 10,
    fontWeight: "800",
    backgroundColor: COLORS.surfaceSubtle,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  ticketTime: { color: COLORS.textMuted, fontSize: 10 },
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
    backgroundColor: COLORS.white,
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
  linksRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingVertical: 8,
  },
  policyLinkWrap: { paddingVertical: 4 },
  policyLink: {
    color: COLORS.accent,
    fontSize: 12,
    fontWeight: "700",
    textDecorationLine: "underline",
  },
  dotSep: { color: COLORS.textMuted, fontSize: 12 },
  contactLink: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: "700",
    textDecorationLine: "underline",
  },
});
