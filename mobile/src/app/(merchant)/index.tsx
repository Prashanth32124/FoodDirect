import { useCallback, useEffect, useRef, useState } from "react";
import {
  BellRing,
  CheckCircle2,
  Clock,
  Maximize2,
  QrCode,
  RefreshCw,
  Store,
  X,
  XCircle,
} from "lucide-react-native";
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  Vibration,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { z } from "zod";

import { apiGet, apiPatch, apiPost } from "@/lib/api";
import { formatINR } from "@/lib/money";
import { getSupabaseClient } from "@/lib/supabase";
import { COLORS } from "@/lib/theme";

const merchantQrSchema = z.object({
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  area: z.string(),
  address: z.string(),
  is_open: z.boolean(),
  avg_prep_mins: z.number(),
  qr_payload: z.string(),
  qr_data_url: z.string(),
  restaurants: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      area: z.string(),
      is_open: z.boolean(),
    })
  ),
});

const merchantOrderSchema = z.object({
  id: z.string(),
  order_code: z.string(),
  restaurant_id: z.string(),
  status: z.string(),
  delivery_address: z.string(),
  distance_meters: z.number(),
  food_subtotal_paise: z.number().int().positive(),
  total_paise: z.number().int().positive(),
  merchant_deadline_at: z.string().nullable(),
  cancel_stage: z.string().nullable(),
  created_at: z.string(),
  restaurant: z
    .object({
      id: z.string(),
      name: z.string(),
      area: z.string(),
    })
    .nullable(),
  items: z.array(
    z.object({
      id: z.string(),
      item_name_snapshot: z.string(),
      qty: z.number().int().positive(),
      unit_price_paise: z.number().int().positive(),
    })
  ),
});

const merchantOrdersResponseSchema = z.object({
  incoming: z.array(merchantOrderSchema),
  active: z.array(merchantOrderSchema),
  history: z.array(merchantOrderSchema),
});

type MerchantQrResponse = z.infer<typeof merchantQrSchema>;
type MerchantOrder = z.infer<typeof merchantOrderSchema>;

const DEADLINE_WINDOW_MS = 3 * 60_000;

function formatCountdown(deadlineIso: string | null, nowMs: number): {
  label: string;
  progress: number;
  expired: boolean;
} {
  if (!deadlineIso) {
    return { label: "—", progress: 0, expired: false };
  }
  const remainingMs = Math.max(0, Date.parse(deadlineIso) - nowMs);
  const totalSeconds = Math.floor(remainingMs / 1000);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return {
    label: `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`,
    progress: Math.min(1, remainingMs / DEADLINE_WINDOW_MS),
    expired: remainingMs <= 0,
  };
}

function isSupabaseConfigured(): boolean {
  return Boolean(
    process.env.EXPO_PUBLIC_SUPABASE_URL &&
      process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY
  );
}

export default function MerchantHomeScreen() {
  const [kitchenOpen, setKitchenOpen] = useState(true);
  const [togglingOpen, setTogglingOpen] = useState(false);

  const [qrData, setQrData] = useState<MerchantQrResponse | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [qrLoading, setQrLoading] = useState(true);
  const [qrError, setQrError] = useState<string | null>(null);
  const [fullScreenVisible, setFullScreenVisible] = useState(false);

  const [incoming, setIncoming] = useState<MerchantOrder[]>([]);
  const [activeOrders, setActiveOrders] = useState<MerchantOrder[]>([]);
  const [historyOrders, setHistoryOrders] = useState<MerchantOrder[]>([]);
  const [ordersError, setOrdersError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [respondingId, setRespondingId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const seenIncomingIdsRef = useRef<Set<string>>(new Set());

  const loadMerchantQr = useCallback(async (restaurantId?: string | null) => {
    setQrLoading(true);
    setQrError(null);
    try {
      const path = restaurantId
        ? `/api/merchant/qr?restaurantId=${encodeURIComponent(restaurantId)}`
        : "/api/merchant/qr";
      const data = await apiGet(path, { schema: merchantQrSchema });
      setQrData(data);
      setSelectedId(data.restaurant_id);
      setKitchenOpen(data.is_open);
    } catch (err) {
      setQrError(
        err instanceof Error
          ? err.message
          : "Unable to load your Counter QR. Ensure backend is running."
      );
    } finally {
      setQrLoading(false);
    }
  }, []);

  const loadMerchantOrders = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setRefreshing(true);
    }
    try {
      const res = await apiGet("/api/merchant/orders", {
        schema: merchantOrdersResponseSchema,
      });

      let hasNewIncoming = false;
      for (const ord of res.incoming) {
        if (!seenIncomingIdsRef.current.has(ord.id)) {
          seenIncomingIdsRef.current.add(ord.id);
          hasNewIncoming = true;
        }
      }
      if (hasNewIncoming) {
        Vibration.vibrate([0, 400, 200, 400]);
      }

      setIncoming(res.incoming);
      setActiveOrders(res.active);
      setHistoryOrders(res.history);
      setOrdersError(null);
    } catch (err) {
      setOrdersError(
        err instanceof Error ? err.message : "Failed to load merchant orders."
      );
    } finally {
      if (isRefresh) {
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadMerchantQr();
    void loadMerchantOrders(false);
  }, [loadMerchantOrders, loadMerchantQr]);

  // 5-second polling fallback + optional Supabase Realtime subscription
  useEffect(() => {
    const interval = setInterval(() => {
      void loadMerchantOrders(false);
    }, 5000);

    let cleanupChannel: (() => void) | undefined;
    if (isSupabaseConfigured()) {
      try {
        const supabase = getSupabaseClient();
        const channel = supabase
          .channel("merchant-orders-live")
          .on(
            "postgres_changes",
            { event: "*", schema: "public", table: "orders" },
            () => {
              void loadMerchantOrders(false);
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
  }, [loadMerchantOrders]);

  // 1-second ticking countdown timer for incoming orders
  useEffect(() => {
    if (incoming.length === 0) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [incoming.length]);

  const handleToggleOpen = async (nextOpen: boolean) => {
    if (!qrData || togglingOpen) return;
    const previous = kitchenOpen;
    setKitchenOpen(nextOpen);
    setTogglingOpen(true);
    try {
      await apiPatch(`/api/merchant/restaurants/${qrData.restaurant_id}/status`, {
        is_open: nextOpen,
      });
    } catch (err) {
      setKitchenOpen(previous);
      Alert.alert(
        "Update Failed",
        err instanceof Error ? err.message : "Could not update kitchen status."
      );
    } finally {
      setTogglingOpen(false);
    }
  };

  const handleRespond = async (
    order: MerchantOrder,
    action: "ACCEPT" | "REJECT"
  ) => {
    if (respondingId !== null) return;
    setRespondingId(order.id);
    try {
      await apiPost(`/api/merchant/orders/${order.id}/respond`, { action });
      await loadMerchantOrders(false);
    } catch (err) {
      Alert.alert(
        "Action Failed",
        err instanceof Error ? err.message : "Order could not be updated."
      );
      await loadMerchantOrders(false);
    } finally {
      setRespondingId(null);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right", "bottom"]}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              void loadMerchantOrders(true);
              void loadMerchantQr(selectedId);
            }}
            colors={[COLORS.accent]}
            tintColor={COLORS.accent}
          />
        }
      >
        {/* Kitchen Online Toggle */}
        <View style={styles.card}>
          <View style={styles.betweenRow}>
            <View style={[styles.row, styles.flex]}>
              <View style={styles.iconBox}>
                <Store size={18} color={COLORS.primary} />
              </View>
              <View style={styles.flex}>
                <Text style={styles.cardTitle} numberOfLines={1}>
                  {qrData ? qrData.restaurant_name : "Kitchen Availability"}
                </Text>
                <Text
                  style={[
                    styles.statusText,
                    { color: kitchenOpen ? COLORS.accent : COLORS.danger },
                  ]}
                >
                  {kitchenOpen ? "Accepting Direct Orders" : "Kitchen Paused"}
                </Text>
              </View>
            </View>
            <Switch
              value={kitchenOpen}
              disabled={!qrData || togglingOpen}
              onValueChange={(val) => {
                void handleToggleOpen(val);
              }}
              trackColor={{ false: COLORS.inputBorder, true: COLORS.accent }}
              thumbColor={COLORS.white}
            />
          </View>
        </View>

        {ordersError && (
          <View style={styles.qrErrorBox}>
            <Text style={styles.errorText}>{ordersError}</Text>
          </View>
        )}

        {/* Live Incoming PAID_ESCROW Orders */}
        {incoming.map((order) => {
          const countdown = formatCountdown(order.merchant_deadline_at, nowMs);
          const isBusy = respondingId === order.id;

          return (
            <View key={order.id} style={[styles.card, styles.alertCard]}>
              <View style={styles.betweenRow}>
                <View style={styles.row}>
                  <BellRing size={18} color={COLORS.accent} />
                  <Text style={styles.alertHeading}>
                    New Order {order.order_code}
                  </Text>
                </View>
                <View style={styles.countdownBadge}>
                  <Clock size={12} color={COLORS.warning} />
                  <Text style={styles.countdownText}>
                    {countdown.expired ? "Expired" : countdown.label}
                  </Text>
                </View>
              </View>

              {/* Countdown Progress Bar */}
              <View style={styles.progressTrack}>
                <View
                  style={[
                    styles.progressFill,
                    {
                      width: `${Math.round(countdown.progress * 100)}%`,
                      backgroundColor:
                        countdown.progress < 0.3 ? COLORS.danger : COLORS.accent,
                    },
                  ]}
                />
              </View>

              <View style={styles.orderDetails}>
                {order.restaurant && (
                  <Text style={styles.restTag}>
                    {order.restaurant.name} ({order.restaurant.area})
                  </Text>
                )}
                {order.items.map((item) => (
                  <Text key={item.id} style={styles.itemLine}>
                    {item.qty} × {item.item_name_snapshot}
                  </Text>
                ))}
                <View style={styles.betweenRow}>
                  <Text style={styles.mutedSmall}>₹0 Commission Payout</Text>
                  <Text style={styles.subtotalValue}>
                    {formatINR(order.food_subtotal_paise)}
                  </Text>
                </View>
              </View>

              <View style={styles.actionRow}>
                <Pressable
                  disabled={respondingId !== null}
                  onPress={() => {
                    void handleRespond(order, "REJECT");
                  }}
                  style={[
                    styles.actionBtn,
                    styles.rejectBtn,
                    respondingId !== null && styles.btnDisabled,
                  ]}
                >
                  <XCircle size={16} color={COLORS.danger} />
                  <Text style={styles.rejectBtnText}>Out of Stock</Text>
                </Pressable>
                <Pressable
                  disabled={respondingId !== null || countdown.expired}
                  onPress={() => {
                    void handleRespond(order, "ACCEPT");
                  }}
                  style={[
                    styles.actionBtn,
                    styles.confirmBtn,
                    (respondingId !== null || countdown.expired) &&
                      styles.btnDisabled,
                  ]}
                >
                  {isBusy ? (
                    <ActivityIndicator size="small" color={COLORS.white} />
                  ) : (
                    <>
                      <CheckCircle2 size={16} color={COLORS.white} />
                      <Text style={styles.confirmBtnText}>
                        Available — Start Preparing
                      </Text>
                    </>
                  )}
                </Pressable>
              </View>
            </View>
          );
        })}

        {/* Active Kitchen Orders */}
        {activeOrders.length > 0 && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>
              Active Orders ({activeOrders.length})
            </Text>
            {activeOrders.map((order) => (
              <View key={order.id} style={styles.compactOrderRow}>
                <View style={styles.flex}>
                  <Text style={styles.compactCode}>{order.order_code}</Text>
                  <Text style={styles.mutedSmall}>
                    {order.items.map((i) => `${i.qty}x ${i.item_name_snapshot}`).join(", ")}
                  </Text>
                </View>
                <View style={styles.compactRight}>
                  <Text style={styles.zeroFeeText}>{order.status}</Text>
                  <Text style={styles.compactPrice}>
                    {formatINR(order.food_subtotal_paise)}
                  </Text>
                </View>
              </View>
            ))}
          </View>
        )}

        {/* My Counter QR Card */}
        <View style={styles.card}>
          <View style={styles.betweenRow}>
            <View style={styles.row}>
              <QrCode size={18} color={COLORS.primary} />
              <Text style={styles.cardTitle}>My Counter QR</Text>
            </View>
            <Pressable
              onPress={() => {
                void loadMerchantQr(selectedId);
              }}
              style={styles.refreshBtn}
            >
              <RefreshCw size={14} color={COLORS.primary} />
              <Text style={styles.refreshText}>Refresh</Text>
            </Pressable>
          </View>

          {qrData && qrData.restaurants.length > 1 && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.outletChips}
            >
              {qrData.restaurants.map((outlet) => {
                const active = outlet.id === qrData.restaurant_id;
                return (
                  <Pressable
                    key={outlet.id}
                    onPress={() => {
                      void loadMerchantQr(outlet.id);
                    }}
                    style={[
                      styles.outletChip,
                      active && styles.outletChipActive,
                    ]}
                  >
                    <Text
                      style={[
                        styles.outletChipText,
                        active && styles.outletChipTextActive,
                      ]}
                      numberOfLines={1}
                    >
                      {outlet.area}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}

          {qrLoading ? (
            <View style={styles.qrStateBox}>
              <ActivityIndicator size="large" color={COLORS.primary} />
              <Text style={styles.mutedText}>Loading signed Counter QR...</Text>
            </View>
          ) : qrError || !qrData ? (
            <View style={styles.qrErrorBox}>
              <Text style={styles.errorText}>
                {qrError ?? "No Counter QR available for this account."}
              </Text>
            </View>
          ) : (
            <View style={styles.qrDisplayBox}>
              <View style={styles.qrFrame}>
                <Image
                  source={{ uri: qrData.qr_data_url }}
                  style={styles.qrImage}
                  resizeMode="contain"
                />
              </View>
              <Text style={styles.qrAreaLabel}>{qrData.area}, Vijayawada</Text>
              <Text style={styles.qrHint}>
                Show this QR to the assigned Food Direct rider for instant 0%
                commission counter settlement.
              </Text>
              <Pressable
                onPress={() => setFullScreenVisible(true)}
                style={styles.fullScreenBtn}
              >
                <Maximize2 size={15} color={COLORS.white} />
                <Text style={styles.fullScreenBtnText}>
                  Show Full-Screen QR
                </Text>
              </Pressable>
            </View>
          )}
        </View>

        {/* Recent History */}
        {historyOrders.length > 0 && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>
              Recent History ({historyOrders.length})
            </Text>
            {historyOrders.slice(0, 5).map((order) => (
              <View key={order.id} style={styles.compactOrderRow}>
                <View style={styles.flex}>
                  <Text style={styles.compactCode}>{order.order_code}</Text>
                  <Text style={styles.mutedSmall}>
                    {order.cancel_stage ?? order.status}
                  </Text>
                </View>
                <Text style={styles.compactPrice}>
                  {formatINR(order.food_subtotal_paise)}
                </Text>
              </View>
            ))}
          </View>
        )}
      </ScrollView>

      {/* Full-Screen Bright Counter QR Modal */}
      <Modal
        visible={fullScreenVisible}
        animationType="slide"
        onRequestClose={() => setFullScreenVisible(false)}
      >
        <SafeAreaView
          style={styles.modalSafeArea}
          edges={["top", "bottom", "left", "right"]}
        >
          <View style={styles.modalHeader}>
            <View style={styles.flex}>
              <Text style={styles.modalBrand}>Food Direct Counter QR</Text>
              <Text style={styles.modalSubtitle}>
                0% Commission • Instant Counter Payout
              </Text>
            </View>
            <Pressable
              onPress={() => setFullScreenVisible(false)}
              style={styles.modalCloseBtn}
            >
              <X size={20} color={COLORS.white} />
            </Pressable>
          </View>

          {qrData && (
            <View style={styles.modalBody}>
              <Text style={styles.modalRestName}>{qrData.restaurant_name}</Text>
              <Text style={styles.modalRestArea}>
                {qrData.area}, Vijayawada
              </Text>

              <View style={styles.modalQrFrame}>
                <Image
                  source={{ uri: qrData.qr_data_url }}
                  style={styles.modalQrImage}
                  resizeMode="contain"
                />
              </View>

              <Text style={styles.modalInstruction}>
                Ask the assigned Food Direct rider to scan this code. Funds
                settle atomically after HMAC &amp; 80m GPS verification.
              </Text>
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
  flex: {
    flex: 1,
  },
  content: {
    padding: 16,
    gap: 14,
    paddingBottom: 28,
  },
  card: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    gap: 12,
  },
  alertCard: {
    borderColor: COLORS.accent,
    borderWidth: 2,
  },
  betweenRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  iconBox: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: COLORS.surfaceSubtle,
    alignItems: "center",
    justifyContent: "center",
  },
  cardTitle: {
    color: COLORS.primary,
    fontSize: 15,
    fontWeight: "700",
  },
  statusText: {
    fontSize: 12,
    fontWeight: "600",
  },
  alertHeading: {
    color: COLORS.primary,
    fontSize: 15,
    fontWeight: "800",
  },
  countdownBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: COLORS.warningSoft,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
  },
  countdownText: {
    color: COLORS.warning,
    fontSize: 12,
    fontWeight: "800",
    fontFamily: "monospace",
  },
  progressTrack: {
    height: 6,
    borderRadius: 999,
    backgroundColor: COLORS.surfaceSubtle,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: 999,
  },
  orderDetails: {
    backgroundColor: COLORS.surfaceMuted,
    borderRadius: 10,
    padding: 12,
    gap: 6,
  },
  restTag: {
    color: COLORS.accent,
    fontSize: 11,
    fontWeight: "700",
  },
  itemLine: {
    color: COLORS.text,
    fontSize: 14,
    fontWeight: "600",
  },
  mutedSmall: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
  subtotalValue: {
    color: COLORS.primary,
    fontSize: 16,
    fontWeight: "800",
  },
  actionRow: {
    flexDirection: "row",
    gap: 10,
  },
  actionBtn: {
    minHeight: 44,
    borderRadius: 10,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  rejectBtn: {
    flex: 0.9,
    borderWidth: 1,
    borderColor: COLORS.danger,
    backgroundColor: COLORS.dangerSoft,
  },
  rejectBtnText: {
    color: COLORS.danger,
    fontSize: 12,
    fontWeight: "700",
  },
  confirmBtn: {
    flex: 1.3,
    backgroundColor: "#15803D",
  },
  confirmBtnText: {
    color: COLORS.white,
    fontSize: 12,
    fontWeight: "700",
    textAlign: "center",
  },
  btnDisabled: {
    opacity: 0.5,
  },
  compactOrderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  compactCode: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "800",
    fontFamily: "monospace",
  },
  compactRight: {
    alignItems: "flex-end",
    gap: 2,
  },
  compactPrice: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "800",
  },
  zeroFeeText: {
    color: COLORS.accent,
    fontSize: 10,
    fontWeight: "700",
  },
  refreshBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceMuted,
  },
  refreshText: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: "600",
  },
  outletChips: {
    gap: 8,
    paddingVertical: 2,
  },
  outletChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceMuted,
  },
  outletChipActive: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  outletChipText: {
    color: COLORS.textMuted,
    fontSize: 12,
    fontWeight: "600",
  },
  outletChipTextActive: {
    color: COLORS.primary,
    fontWeight: "700",
  },
  qrStateBox: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 24,
    gap: 10,
  },
  qrErrorBox: {
    backgroundColor: COLORS.dangerSoft,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.danger,
    padding: 12,
  },
  errorText: {
    color: COLORS.danger,
    fontSize: 12,
    fontWeight: "600",
    lineHeight: 17,
  },
  qrDisplayBox: {
    alignItems: "center",
    gap: 10,
  },
  qrFrame: {
    borderWidth: 3,
    borderColor: COLORS.accent,
    borderRadius: 16,
    padding: 10,
    backgroundColor: COLORS.white,
  },
  qrImage: {
    width: 196,
    height: 196,
  },
  qrAreaLabel: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "700",
  },
  qrHint: {
    color: COLORS.textMuted,
    fontSize: 12,
    textAlign: "center",
    lineHeight: 17,
  },
  fullScreenBtn: {
    width: "100%",
    height: 42,
    borderRadius: 10,
    backgroundColor: COLORS.primary,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginTop: 2,
  },
  fullScreenBtnText: {
    color: COLORS.white,
    fontSize: 13,
    fontWeight: "700",
  },
  mutedText: {
    color: COLORS.textMuted,
    fontSize: 13,
    lineHeight: 19,
  },
  modalSafeArea: {
    flex: 1,
    backgroundColor: COLORS.white,
  },
  modalHeader: {
    backgroundColor: COLORS.primary,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 12,
  },
  modalBrand: {
    color: COLORS.white,
    fontSize: 17,
    fontWeight: "800",
  },
  modalSubtitle: {
    color: COLORS.accentLight,
    fontSize: 11,
    fontWeight: "600",
  },
  modalCloseBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: "rgba(255,255,255,0.18)",
    alignItems: "center",
    justifyContent: "center",
  },
  modalBody: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    gap: 12,
  },
  modalRestName: {
    color: COLORS.primary,
    fontSize: 22,
    fontWeight: "800",
    textAlign: "center",
  },
  modalRestArea: {
    color: COLORS.accent,
    fontSize: 14,
    fontWeight: "700",
  },
  modalQrFrame: {
    marginVertical: 12,
    borderWidth: 5,
    borderColor: COLORS.accent,
    borderRadius: 24,
    padding: 16,
    backgroundColor: COLORS.white,
  },
  modalQrImage: {
    width: 264,
    height: 264,
  },
  modalInstruction: {
    color: COLORS.textMuted,
    fontSize: 13,
    textAlign: "center",
    lineHeight: 20,
    maxWidth: 300,
  },
});
