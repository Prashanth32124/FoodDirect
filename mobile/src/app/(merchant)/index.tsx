import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Clock,
  IndianRupee,
  Maximize2,
  QrCode,
  ReceiptText,
  Share2,
  Store,
  UtensilsCrossed,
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
  Share,
  StyleSheet,
  Switch,
  Text,
  View,
  Vibration,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { z } from "zod";

import { VegNonVegIcon } from "@/components/VegNonVegIcon";
import { apiGet, apiPatch, apiPost } from "@/lib/api";
import { getDishVisualMeta } from "@/lib/food-catalog";
import { formatINR } from "@/lib/money";
import { COLORS } from "@/lib/theme";

const merchantOrderItemSchema = z.object({
  id: z.string(),
  item_name_snapshot: z.string(),
  qty: z.number().int().positive(),
  unit_price_paise: z.number().int().nonnegative(),
  unit_base_price_paise: z.number().int().nonnegative().optional(),
  is_veg: z.boolean().optional(),
});

const merchantOrderSchema = z.object({
  id: z.string(),
  order_code: z.string(),
  restaurant_id: z.string(),
  status: z.string(),
  food_subtotal_paise: z.number().int().nonnegative(),
  food_base_paise: z.number().int().nonnegative().optional(),
  merchant_deadline_at: z.string().nullable().optional(),
  merchant_ready_at: z.string().nullable().optional(),
  cancel_stage: z.string().nullable().optional(),
  created_at: z.string(),
  items: z.array(merchantOrderItemSchema).optional(),
  customer_name: z.string().nullable().optional(),
});

const merchantRestaurantSchema = z.object({
  id: z.string(),
  name: z.string(),
  area: z.string(),
  is_open: z.boolean(),
});

const merchantPayoutSchema = z.object({
  id: z.string(),
  order_id: z.string(),
  recipient_id: z.string().optional(),
  amount_paise: z.number().int().nonnegative(),
  pg_transfer_ref: z.string().nullable().optional(),
  status: z.string(),
  created_at: z.string(),
});

const merchantOrdersResponseSchema = z.object({
  restaurants: z.array(merchantRestaurantSchema).optional(),
  incoming: z.array(merchantOrderSchema),
  active: z.array(merchantOrderSchema),
  history: z.array(merchantOrderSchema),
  payouts: z.array(merchantPayoutSchema).optional(),
});

const merchantQrSchema = z.object({
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  area: z.string(),
  is_open: z.boolean(),
  avg_prep_mins: z.number().optional(),
  qr_payload: z.string(),
  qr_data_url: z.string(),
});

const menuResponseSchema = z.object({
  restaurant: z.object({
    id: z.string(),
    name: z.string(),
    is_open: z.boolean(),
  }),
  menu_items: z.array(
    z.object({
      id: z.string(),
      restaurant_id: z.string(),
      name: z.string(),
      category: z.string(),
      is_veg: z.boolean(),
      dine_in_price_paise: z.number().int().positive(),
      base_price_paise: z.number().int().positive().optional(),
      is_available: z.boolean(),
      menu_proof_photo_url: z.string().nullable().optional(),
    })
  ),
});

type MerchantOrder = z.infer<typeof merchantOrderSchema>;
type MerchantRestaurant = z.infer<typeof merchantRestaurantSchema>;
type MerchantPayout = z.infer<typeof merchantPayoutSchema>;
type MerchantQrData = z.infer<typeof merchantQrSchema>;
type MenuItem = z.infer<typeof menuResponseSchema>["menu_items"][number];

type MainTab = "orders" | "qr" | "menu" | "payouts";
type OrderFilter = "new" | "preparing" | "ready" | "completed";

function formatCountdown(deadlineIso: string | null | undefined, nowMs: number): string {
  if (!deadlineIso) return "—";
  const diffSec = Math.max(0, Math.floor((new Date(deadlineIso).getTime() - nowMs) / 1000));
  if (diffSec === 0) return "EXPIRED";
  const mm = Math.floor(diffSec / 60);
  const ss = diffSec % 60;
  return `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

function formatElapsed(createdIso: string, nowMs: number): string {
  const mins = Math.max(0, Math.floor((nowMs - new Date(createdIso).getTime()) / 60_000));
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m ago`;
}

function getReadySubLabel(order: MerchantOrder): string {
  if (order.status === "DRIVER_AT_RESTAURANT") return "Rider at Counter";
  if (order.status === "QR_SCANNED_PAID" || order.status === "OUT_FOR_DELIVERY") {
    return "Picked Up";
  }
  return "Ready for Pickup";
}

function getPayoutBadgeStyle(status: string): { bg: string; text: string } {
  if (status === "SUCCESS" || status === "MANUAL_PAID") {
    return { bg: COLORS.successSoft, text: COLORS.success };
  }
  if (status === "FAILED") {
    return { bg: COLORS.dangerSoft, text: COLORS.danger };
  }
  if (status === "RETRY") {
    return { bg: COLORS.pinkSoft, text: COLORS.pink };
  }
  return { bg: COLORS.surfaceSubtle, text: COLORS.textMuted };
}

export default function MerchantScreen() {
  const [activeTab, setActiveTab] = useState<MainTab>("orders");
  const [orderFilter, setOrderFilter] = useState<OrderFilter>("new");

  const [restaurants, setRestaurants] = useState<MerchantRestaurant[]>([]);
  const [selectedRestaurantId, setSelectedRestaurantId] = useState<string | null>(null);
  const [incoming, setIncoming] = useState<MerchantOrder[]>([]);
  const [active, setActive] = useState<MerchantOrder[]>([]);
  const [history, setHistory] = useState<MerchantOrder[]>([]);
  const [payouts, setPayouts] = useState<MerchantPayout[]>([]);
  const [qrData, setQrData] = useState<MerchantQrData | null>(null);
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);

  const [loading, setLoading] = useState(true);
  const [menuLoading, setMenuLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [busyMenuId, setBusyMenuId] = useState<string | null>(null);
  const [togglingOpen, setTogglingOpen] = useState(false);
  const [fullScreenQr, setFullScreenQr] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const seenIncomingIdsRef = useRef<Set<string>>(new Set());

  const loadQr = useCallback(async (restId?: string | null) => {
    try {
      const qs = restId
        ? `?restaurant_id=${encodeURIComponent(restId)}`
        : "";
      const res = await apiGet(`/api/merchant/qr${qs}`, {
        schema: merchantQrSchema,
      });
      setQrData(res);
    } catch {
      // Quietly ignore if outlet has no QR yet
    }
  }, []);

  const loadMenu = useCallback(async (restId: string | null) => {
    if (!restId) return;
    setMenuLoading(true);
    try {
      const res = await apiGet(`/api/restaurants/${encodeURIComponent(restId)}`, {
        schema: menuResponseSchema,
      });
      setMenuItems(res.menu_items);
    } catch {
      // Keep prior menu items on transient error
    } finally {
      setMenuLoading(false);
    }
  }, []);

  const loadOrders = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      setError(null);
      try {
        const res = await apiGet("/api/merchant/orders", {
          schema: merchantOrdersResponseSchema,
        });

        const restList = res.restaurants ?? [];
        setRestaurants(restList);
        const effectiveRestId =
          selectedRestaurantId && restList.some((r) => r.id === selectedRestaurantId)
            ? selectedRestaurantId
            : restList[0]?.id ?? null;
        if (effectiveRestId && effectiveRestId !== selectedRestaurantId) {
          setSelectedRestaurantId(effectiveRestId);
        }

        // Vibrate once for newly arrived incoming orders
        let hasNew = false;
        for (const o of res.incoming) {
          if (!seenIncomingIdsRef.current.has(o.id)) {
            hasNew = true;
            seenIncomingIdsRef.current.add(o.id);
          }
        }
        if (hasNew && !loading) {
          Vibration.vibrate([0, 350, 180, 350]);
        }

        setIncoming(res.incoming);
        setActive(res.active);
        setHistory(res.history);
        setPayouts(res.payouts ?? []);
        void loadQr(effectiveRestId);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Failed to load merchant workspace."
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [loading, loadQr, selectedRestaurantId]
  );

  useEffect(() => {
    void loadOrders(false);
    const pollTimer = setInterval(() => {
      void loadOrders(false);
    }, 10_000);
    const tickTimer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => {
      clearInterval(pollTimer);
      clearInterval(tickTimer);
    };
  }, [loadOrders]);

  useEffect(() => {
    if (activeTab === "menu" && selectedRestaurantId) {
      void loadMenu(selectedRestaurantId);
    }
  }, [activeTab, selectedRestaurantId, loadMenu]);

  const currentRestaurant = useMemo(
    () =>
      restaurants.find((r) => r.id === selectedRestaurantId) ??
      restaurants[0] ??
      null,
    [restaurants, selectedRestaurantId]
  );

  const outletIncoming = useMemo(
    () =>
      currentRestaurant
        ? incoming.filter((o) => o.restaurant_id === currentRestaurant.id)
        : incoming,
    [incoming, currentRestaurant]
  );

  const outletActive = useMemo(
    () =>
      currentRestaurant
        ? active.filter((o) => o.restaurant_id === currentRestaurant.id)
        : active,
    [active, currentRestaurant]
  );

  const outletPreparing = useMemo(
    () =>
      outletActive.filter(
        (o) =>
          !o.merchant_ready_at &&
          o.status !== "QR_SCANNED_PAID" &&
          o.status !== "OUT_FOR_DELIVERY"
      ),
    [outletActive]
  );

  const outletReady = useMemo(
    () =>
      outletActive.filter(
        (o) =>
          Boolean(o.merchant_ready_at) ||
          o.status === "QR_SCANNED_PAID" ||
          o.status === "OUT_FOR_DELIVERY"
      ),
    [outletActive]
  );

  const outletHistory = useMemo(
    () =>
      currentRestaurant
        ? history.filter((o) => o.restaurant_id === currentRestaurant.id)
        : history,
    [history, currentRestaurant]
  );

  const todayIst = new Date(Date.now() + 5.5 * 3600 * 1000)
    .toISOString()
    .slice(0, 10);

  const todaySettledPaise = useMemo(
    () =>
      payouts
        .filter((p) => {
          if (p.status !== "SUCCESS" && p.status !== "MANUAL_PAID") return false;
          const pIst = new Date(new Date(p.created_at).getTime() + 5.5 * 3600 * 1000)
            .toISOString()
            .slice(0, 10);
          return pIst === todayIst;
        })
        .reduce((sum, p) => sum + p.amount_paise, 0),
    [payouts, todayIst]
  );

  const fulfilledCount = useMemo(
    () => outletHistory.filter((o) => o.status === "DELIVERED").length,
    [outletHistory]
  );

  const handleToggleOutletOpen = async (nextOpen: boolean) => {
    const restId = currentRestaurant?.id ?? qrData?.restaurant_id;
    if (!restId || togglingOpen) return;
    setTogglingOpen(true);
    try {
      await apiPatch(`/api/merchant/restaurants/${encodeURIComponent(restId)}/status`, {
        is_open: nextOpen,
      });
      setRestaurants((prev) =>
        prev.map((r) => (r.id === restId ? { ...r, is_open: nextOpen } : r))
      );
      setQrData((prev) => (prev ? { ...prev, is_open: nextOpen } : prev));
    } catch (err) {
      Alert.alert(
        "Update Failed",
        err instanceof Error ? err.message : "Could not update outlet status."
      );
    } finally {
      setTogglingOpen(false);
    }
  };

  const handleRespond = async (orderId: string, action: "ACCEPT" | "REJECT") => {
    setBusyOrderId(orderId);
    try {
      await apiPost(`/api/merchant/orders/${encodeURIComponent(orderId)}/respond`, {
        action,
        ...(action === "REJECT"
          ? { reject_reason: "Out of stock confirmed by kitchen" }
          : {}),
      });
      await loadOrders(false);
      if (action === "ACCEPT") setOrderFilter("preparing");
    } catch (err) {
      Alert.alert(
        "Action Failed",
        err instanceof Error ? err.message : "Could not respond to order."
      );
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleMarkReady = async (orderId: string) => {
    setBusyOrderId(orderId);
    try {
      await apiPost(`/api/merchant/orders/${encodeURIComponent(orderId)}/ready`);
      await loadOrders(false);
      setOrderFilter("ready");
    } catch (err) {
      Alert.alert(
        "Could not mark ready",
        err instanceof Error ? err.message : "Please try again."
      );
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleToggleMenuItem = async (item: MenuItem, nextAvailable: boolean) => {
    setBusyMenuId(item.id);
    setMenuItems((prev) =>
      prev.map((m) => (m.id === item.id ? { ...m, is_available: nextAvailable } : m))
    );
    try {
      await apiPatch(`/api/merchant/menu/${encodeURIComponent(item.id)}`, {
        is_available: nextAvailable,
      });
    } catch (err) {
      // Revert on failure
      setMenuItems((prev) =>
        prev.map((m) => (m.id === item.id ? { ...m, is_available: !nextAvailable } : m))
      );
      Alert.alert(
        "Update Failed",
        err instanceof Error ? err.message : "Could not update item availability."
      );
    } finally {
      setBusyMenuId(null);
    }
  };

  const handleShareQrPayload = async () => {
    if (!qrData) return;
    await Share.share({
      title: `${qrData.restaurant_name} Counter QR`,
      message: `${qrData.restaurant_name} (${qrData.area}) Counter QR Payload:\n${qrData.qr_payload}`,
    });
  };

  const isOpen = currentRestaurant?.is_open ?? qrData?.is_open ?? true;

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={COLORS.accent} />
        <Text style={styles.muted}>Loading restaurant workspace...</Text>
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right", "bottom"]}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              void loadOrders(true);
              if (activeTab === "menu" && selectedRestaurantId) {
                void loadMenu(selectedRestaurantId);
              }
            }}
            colors={[COLORS.accent]}
            tintColor={COLORS.accent}
          />
        }
      >
        {/* Top Outlet Status & Multi-Branch Switcher */}
        <View style={styles.topCard}>
          <View style={styles.betweenRow}>
            <View style={styles.row}>
              <Store size={18} color={COLORS.primary} />
              <View>
                <Text style={styles.outletName}>
                  {currentRestaurant?.name ?? qrData?.restaurant_name ?? "My Kitchen"}
                </Text>
                <Text style={styles.mutedSmall}>
                  {currentRestaurant?.area ?? qrData?.area ?? "Vijayawada"}
                  {qrData?.avg_prep_mins ? ` • ~${qrData.avg_prep_mins} min prep` : ""}
                </Text>
              </View>
            </View>
            <View style={styles.openToggleWrap}>
              <View
                style={[
                  styles.statusDotPill,
                  isOpen ? styles.pillOpen : styles.pillClosed,
                ]}
              >
                <Text style={styles.statusDotText}>
                  {isOpen ? "Open" : "Closed"}
                </Text>
              </View>
              <Switch
                value={isOpen}
                disabled={togglingOpen}
                onValueChange={(v) => void handleToggleOutletOpen(v)}
                trackColor={{ false: COLORS.inputBorder, true: COLORS.accent }}
                thumbColor={COLORS.white}
              />
            </View>
          </View>

          {restaurants.length > 1 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.branchRow}
            >
              {restaurants.map((r) => {
                const selected = r.id === currentRestaurant?.id;
                return (
                  <Pressable
                    key={r.id}
                    onPress={() => {
                      setSelectedRestaurantId(r.id);
                      void loadQr(r.id);
                      if (activeTab === "menu") void loadMenu(r.id);
                    }}
                    style={[
                      styles.branchChip,
                      selected && styles.branchChipActive,
                    ]}
                  >
                    <Text
                      style={[
                        styles.branchChipText,
                        selected && styles.branchChipTextActive,
                      ]}
                    >
                      {r.name}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          ) : null}
        </View>

        {/* 4-Tab Bar (Matches Web merchant-web-app.tsx) */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.tabBar}
        >
          {(
            [
              {
                key: "orders",
                label: "Live Orders",
                Icon: ReceiptText,
                badge: outletIncoming.length,
              },
              { key: "qr", label: "Counter QR", Icon: QrCode, badge: 0 },
              { key: "menu", label: "Menu", Icon: UtensilsCrossed, badge: 0 },
              { key: "payouts", label: "Payouts", Icon: IndianRupee, badge: 0 },
            ] as const
          ).map(({ key, label, Icon, badge }) => {
            const activeTabFlag = activeTab === key;
            return (
              <Pressable
                key={key}
                onPress={() => setActiveTab(key)}
                style={[styles.tabBtn, activeTabFlag && styles.tabBtnActive]}
              >
                <Icon
                  size={14}
                  color={activeTabFlag ? COLORS.white : COLORS.textMuted}
                />
                <Text
                  style={[
                    styles.tabBtnText,
                    activeTabFlag && styles.tabBtnTextActive,
                  ]}
                >
                  {label}
                </Text>
                {badge > 0 ? (
                  <View style={styles.urgentBadge}>
                    <Text style={styles.urgentBadgeText}>{badge}</Text>
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </ScrollView>

        {error ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : null}

        {/* TAB 1: LIVE ORDERS */}
        {activeTab === "orders" ? (
          <View style={styles.section}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.filterRow}
            >
              {(
                [
                  { key: "new", label: `New (${outletIncoming.length})` },
                  { key: "preparing", label: `Preparing (${outletPreparing.length})` },
                  { key: "ready", label: `Ready (${outletReady.length})` },
                  { key: "completed", label: `Completed (${outletHistory.length})` },
                ] as const
              ).map(({ key, label }) => {
                const selected = orderFilter === key;
                return (
                  <Pressable
                    key={key}
                    onPress={() => setOrderFilter(key)}
                    style={[
                      styles.filterPill,
                      selected && styles.filterPillActive,
                    ]}
                  >
                    <Text
                      style={[
                        styles.filterPillText,
                        selected && styles.filterPillTextActive,
                      ]}
                    >
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            {orderFilter === "new" ? (
              outletIncoming.length === 0 ? (
                <View style={styles.emptyCard}>
                  <Clock size={22} color={COLORS.textMuted} />
                  <Text style={styles.emptyTitle}>No new orders waiting</Text>
                  <Text style={styles.mutedSmall}>
                    Incoming orders vibrate automatically and appear here for confirmation.
                  </Text>
                </View>
              ) : (
                outletIncoming.map((order) => {
                  const countdown = formatCountdown(order.merchant_deadline_at, nowMs);
                  const payoutPaise = order.food_base_paise ?? order.food_subtotal_paise;
                  return (
                    <View key={order.id} style={styles.incomingCard}>
                      <View style={styles.betweenRow}>
                        <Text style={styles.orderCode}>{order.order_code}</Text>
                        <View style={styles.countdownPill}>
                          <Text style={styles.countdownText}>{countdown}</Text>
                        </View>
                      </View>
                      <Text style={styles.payoutHeadline}>
                        Settlement: {formatINR(payoutPaise)}
                      </Text>
                      <View style={styles.itemsBox}>
                        {(order.items ?? []).map((item) => (
                          <View key={item.id} style={styles.itemRow}>
                            <VegNonVegIcon isVeg={item.is_veg ?? true} size={13} />
                            <Text style={styles.itemText}>
                              {item.qty}× {item.item_name_snapshot}
                            </Text>
                            <Text style={styles.itemPriceText}>
                              {formatINR(
                                (item.unit_base_price_paise ?? item.unit_price_paise) *
                                  item.qty
                              )}
                            </Text>
                          </View>
                        ))}
                      </View>
                      <View style={styles.actionRow}>
                        <Pressable
                          disabled={busyOrderId === order.id}
                          onPress={() => void handleRespond(order.id, "REJECT")}
                          style={styles.rejectBtn}
                        >
                          <XCircle size={15} color={COLORS.danger} />
                          <Text style={styles.rejectBtnText}>Out of Stock</Text>
                        </Pressable>
                        <Pressable
                          disabled={busyOrderId === order.id}
                          onPress={() => void handleRespond(order.id, "ACCEPT")}
                          style={styles.acceptBtn}
                        >
                          {busyOrderId === order.id ? (
                            <ActivityIndicator size="small" color={COLORS.white} />
                          ) : (
                            <>
                              <CheckCircle2 size={15} color={COLORS.white} />
                              <Text style={styles.acceptBtnText}>Accept Order</Text>
                            </>
                          )}
                        </Pressable>
                      </View>
                    </View>
                  );
                })
              )
            ) : null}

            {orderFilter === "preparing" ? (
              outletPreparing.length === 0 ? (
                <View style={styles.emptyCard}>
                  <Text style={styles.emptyTitle}>No orders being prepared</Text>
                </View>
              ) : (
                outletPreparing.map((order) => (
                  <View key={order.id} style={styles.card}>
                    <View style={styles.betweenRow}>
                      <Text style={styles.orderCode}>{order.order_code}</Text>
                      <Text style={styles.elapsedPill}>
                        {formatElapsed(order.created_at, nowMs)}
                      </Text>
                    </View>
                    <Text style={styles.payoutHeadline}>
                      {formatINR(order.food_base_paise ?? order.food_subtotal_paise)}
                    </Text>
                    <View style={styles.itemsBox}>
                      {(order.items ?? []).map((item) => (
                        <View key={item.id} style={styles.itemRow}>
                          <VegNonVegIcon isVeg={item.is_veg ?? true} size={13} />
                          <Text style={styles.itemText}>
                            {item.qty}× {item.item_name_snapshot}
                          </Text>
                        </View>
                      ))}
                    </View>
                    <View style={styles.actionRow}>
                      <Pressable
                        onPress={() => setActiveTab("qr")}
                        style={styles.outlineBtn}
                      >
                        <QrCode size={14} color={COLORS.primary} />
                        <Text style={styles.outlineBtnText}>Show QR</Text>
                      </Pressable>
                      <Pressable
                        disabled={busyOrderId === order.id}
                        onPress={() => void handleMarkReady(order.id)}
                        style={styles.darkBtn}
                      >
                        <Text style={styles.darkBtnText}>
                          {busyOrderId === order.id
                            ? "Updating..."
                            : "Mark Ready for Pickup"}
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                ))
              )
            ) : null}

            {orderFilter === "ready" ? (
              outletReady.length === 0 ? (
                <View style={styles.emptyCard}>
                  <Text style={styles.emptyTitle}>No orders waiting for pickup</Text>
                </View>
              ) : (
                outletReady.map((order) => (
                  <View key={order.id} style={styles.card}>
                    <View style={styles.betweenRow}>
                      <Text style={styles.orderCode}>{order.order_code}</Text>
                      <View style={styles.readyPill}>
                        <Text style={styles.readyPillText}>
                          {getReadySubLabel(order)}
                        </Text>
                      </View>
                    </View>
                    <Text style={styles.payoutHeadline}>
                      {formatINR(order.food_base_paise ?? order.food_subtotal_paise)}
                    </Text>
                    <Pressable
                      onPress={() => setActiveTab("qr")}
                      style={styles.outlineBtn}
                    >
                      <QrCode size={14} color={COLORS.accentDark} />
                      <Text style={[styles.outlineBtnText, { color: COLORS.accentDark }]}>
                        Show Counter QR to Rider
                      </Text>
                    </Pressable>
                  </View>
                ))
              )
            ) : null}

            {orderFilter === "completed" ? (
              outletHistory.length === 0 ? (
                <View style={styles.emptyCard}>
                  <Text style={styles.emptyTitle}>No completed orders yet</Text>
                </View>
              ) : (
                outletHistory.map((order) => {
                  const isDelivered = order.status === "DELIVERED";
                  return (
                    <View key={order.id} style={styles.card}>
                      <View style={styles.betweenRow}>
                        <Text style={styles.orderCode}>{order.order_code}</Text>
                        <View
                          style={[
                            styles.historyBadge,
                            isDelivered
                              ? styles.historyDelivered
                              : styles.historyCancelled,
                          ]}
                        >
                          <Text
                            style={[
                              styles.historyBadgeText,
                              {
                                color: isDelivered
                                  ? COLORS.success
                                  : COLORS.danger,
                              },
                            ]}
                          >
                            {isDelivered
                              ? "DELIVERED"
                              : (order.cancel_stage ?? order.status).replace(/_/g, " ")}
                          </Text>
                        </View>
                      </View>
                      <View style={styles.betweenRow}>
                        <Text style={styles.mutedSmall}>
                          {new Date(order.created_at).toLocaleString()}
                        </Text>
                        <Text style={styles.itemPriceText}>
                          {formatINR(order.food_base_paise ?? order.food_subtotal_paise)}
                        </Text>
                      </View>
                    </View>
                  );
                })
              )
            ) : null}
          </View>
        ) : null}

        {/* TAB 2: COUNTER QR */}
        {activeTab === "qr" ? (
          <View style={styles.section}>
            <View style={styles.qrCard}>
              <View style={styles.qrBadge}>
                <Text style={styles.qrBadgeText}>
                  HMAC-SIGNED COUNTER QR • 0% COMMISSION
                </Text>
              </View>
              <Text style={styles.qrTitle}>
                {qrData?.restaurant_name ?? currentRestaurant?.name}
              </Text>
              <Text style={styles.mutedSmall}>
                Ask delivery partners to scan this standee to settle the exact
                counter bill instantly into your account.
              </Text>
              {qrData?.qr_data_url ? (
                <Image
                  source={{ uri: qrData.qr_data_url }}
                  style={styles.qrImage}
                  resizeMode="contain"
                />
              ) : (
                <ActivityIndicator color={COLORS.accent} />
              )}
              <View style={styles.actionRow}>
                <Pressable
                  onPress={() => void handleShareQrPayload()}
                  style={styles.outlineBtn}
                >
                  <Share2 size={14} color={COLORS.primary} />
                  <Text style={styles.outlineBtnText}>Share Payload</Text>
                </Pressable>
                <Pressable
                  onPress={() => setFullScreenQr(true)}
                  style={styles.darkBtn}
                >
                  <Maximize2 size={14} color={COLORS.white} />
                  <Text style={styles.darkBtnText}>Full-Screen QR</Text>
                </Pressable>
              </View>
            </View>

            <Text style={styles.sectionHeading}>
              Recent QR-Verified Pickup Payouts
            </Text>
            {payouts.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.mutedSmall}>No QR payouts recorded yet.</Text>
              </View>
            ) : (
              payouts.slice(0, 8).map((p) => {
                const badge = getPayoutBadgeStyle(p.status);
                return (
                  <View key={p.id} style={styles.card}>
                    <View style={styles.betweenRow}>
                      <Text style={styles.orderCode} selectable>
                        {p.pg_transfer_ref ?? p.id.slice(0, 10)}
                      </Text>
                      <View style={[styles.historyBadge, { backgroundColor: badge.bg }]}>
                        <Text style={[styles.historyBadgeText, { color: badge.text }]}>
                          {p.status}
                        </Text>
                      </View>
                    </View>
                    <View style={styles.betweenRow}>
                      <Text style={styles.mutedSmall}>
                        {new Date(p.created_at).toLocaleString()}
                      </Text>
                      <Text style={styles.payoutHeadline}>
                        {formatINR(p.amount_paise)}
                      </Text>
                    </View>
                  </View>
                );
              })
            )}
          </View>
        ) : null}

        {/* TAB 3: MENU STOCK TOGGLES */}
        {activeTab === "menu" ? (
          <View style={styles.section}>
            {menuLoading ? (
              <View style={styles.centerPad}>
                <ActivityIndicator color={COLORS.accent} />
                <Text style={styles.mutedSmall}>Loading menu items...</Text>
              </View>
            ) : menuItems.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyTitle}>No menu items found</Text>
              </View>
            ) : (
              menuItems.map((item) => {
                const visual = getDishVisualMeta(item);
                const pricePaise = item.base_price_paise ?? item.dine_in_price_paise;
                return (
                  <View key={item.id} style={styles.menuRow}>
                    <Image
                      source={visual.source}
                      style={[
                        styles.menuThumb,
                        !item.is_available && { opacity: 0.45 },
                      ]}
                      resizeMode="cover"
                    />
                    <View style={{ flex: 1, gap: 2 }}>
                      <View style={styles.row}>
                        <VegNonVegIcon isVeg={item.is_veg} size={13} />
                        <Text style={styles.menuName} numberOfLines={1}>
                          {item.name}
                        </Text>
                      </View>
                      <Text style={styles.mutedSmall}>{item.category}</Text>
                      <Text style={styles.itemPriceText}>
                        {formatINR(pricePaise)}
                      </Text>
                    </View>
                    <View style={{ alignItems: "flex-end", gap: 4 }}>
                      <Switch
                        value={item.is_available}
                        disabled={busyMenuId === item.id}
                        onValueChange={(v) => void handleToggleMenuItem(item, v)}
                        trackColor={{ false: COLORS.inputBorder, true: COLORS.accent }}
                        thumbColor={COLORS.white}
                      />
                      <Text
                        style={{
                          fontSize: 10,
                          fontWeight: "800",
                          color: item.is_available
                            ? COLORS.success
                            : COLORS.danger,
                        }}
                      >
                        {item.is_available ? "In Stock" : "Out of Stock"}
                      </Text>
                    </View>
                  </View>
                );
              })
            )}
          </View>
        ) : null}

        {/* TAB 4: PAYOUTS & SETTLEMENT */}
        {activeTab === "payouts" ? (
          <View style={styles.section}>
            <View style={styles.kpiRow}>
              <View style={styles.kpiCard}>
                <Text style={styles.kpiLabel}>Today&apos;s Settled</Text>
                <Text style={[styles.kpiValue, { color: COLORS.success }]}>
                  {formatINR(todaySettledPaise)}
                </Text>
              </View>
              <View style={styles.kpiCard}>
                <Text style={styles.kpiLabel}>Fulfilled</Text>
                <Text style={styles.kpiValue}>{fulfilledCount}</Text>
              </View>
              <View style={styles.kpiCard}>
                <Text style={styles.kpiLabel}>Commission</Text>
                <Text style={[styles.kpiValue, { color: COLORS.accent }]}>
                  0%
                </Text>
              </View>
            </View>

            <Text style={styles.sectionHeading}>Settlement Transfers</Text>
            {payouts.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyTitle}>No payouts yet</Text>
                <Text style={styles.mutedSmall}>
                  Each QR-verified pickup triggers an instant settlement transfer here.
                </Text>
              </View>
            ) : (
              payouts.map((p) => {
                const badge = getPayoutBadgeStyle(p.status);
                return (
                  <View key={p.id} style={styles.card}>
                    <View style={styles.betweenRow}>
                      <Text style={styles.orderCode} selectable>
                        {p.pg_transfer_ref ?? p.id.slice(0, 12)}
                      </Text>
                      <View style={[styles.historyBadge, { backgroundColor: badge.bg }]}>
                        <Text style={[styles.historyBadgeText, { color: badge.text }]}>
                          {p.status}
                        </Text>
                      </View>
                    </View>
                    <View style={styles.betweenRow}>
                      <Text style={styles.mutedSmall}>
                        {new Date(p.created_at).toLocaleString()}
                      </Text>
                      <Text style={styles.payoutHeadline}>
                        {formatINR(p.amount_paise)}
                      </Text>
                    </View>
                  </View>
                );
              })
            )}
          </View>
        ) : null}
      </ScrollView>

      {/* Full-Screen Counter QR Modal */}
      <Modal
        visible={fullScreenQr}
        animationType="fade"
        onRequestClose={() => setFullScreenQr(false)}
      >
        <SafeAreaView style={styles.fullQrSafe}>
          <Pressable
            onPress={() => setFullScreenQr(false)}
            style={styles.fullQrClose}
          >
            <X size={24} color={COLORS.primary} />
          </Pressable>
          <Text style={styles.fullQrName}>{qrData?.restaurant_name}</Text>
          <Text style={styles.mutedSmall}>{qrData?.area} • Food Direct Counter QR</Text>
          {qrData?.qr_data_url ? (
            <Image
              source={{ uri: qrData.qr_data_url }}
              style={styles.fullQrImg}
              resizeMode="contain"
            />
          ) : null}
          <Text style={styles.fullQrHint}>
            Rider scans this QR at pickup for instant counter settlement.
          </Text>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: COLORS.background },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    backgroundColor: COLORS.background,
  },
  centerPad: { alignItems: "center", paddingVertical: 28, gap: 8 },
  content: { padding: 16, gap: 14, paddingBottom: 32 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  betweenRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  topCard: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
    padding: 14,
    gap: 10,
  },
  outletName: { fontSize: 16, fontWeight: "800", color: COLORS.text },
  muted: { fontSize: 13, color: COLORS.textMuted },
  mutedSmall: { fontSize: 11, color: COLORS.textMuted },
  openToggleWrap: { flexDirection: "row", alignItems: "center", gap: 6 },
  statusDotPill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  pillOpen: { backgroundColor: COLORS.accent },
  pillClosed: { backgroundColor: COLORS.danger },
  statusDotText: { color: COLORS.white, fontSize: 10, fontWeight: "800" },
  branchRow: { gap: 8 },
  branchChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceSubtle,
  },
  branchChipActive: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  branchChipText: { fontSize: 12, fontWeight: "700", color: COLORS.text },
  branchChipTextActive: { color: COLORS.white },
  tabBar: { gap: 8 },
  tabBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
  },
  tabBtnActive: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  tabBtnText: { fontSize: 12, fontWeight: "800", color: COLORS.textMuted },
  tabBtnTextActive: { color: COLORS.white },
  urgentBadge: {
    backgroundColor: COLORS.pink,
    borderRadius: 999,
    minWidth: 18,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 5,
  },
  urgentBadgeText: { color: COLORS.white, fontSize: 10, fontWeight: "900" },
  errorBox: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.danger,
    backgroundColor: COLORS.dangerSoft,
    padding: 10,
  },
  errorText: { color: COLORS.danger, fontSize: 12, fontWeight: "600" },
  section: { gap: 12 },
  sectionHeading: { fontSize: 14, fontWeight: "800", color: COLORS.text },
  filterRow: { gap: 8 },
  filterPill: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
  },
  filterPillActive: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  filterPillText: { fontSize: 11, fontWeight: "800", color: COLORS.textMuted },
  filterPillTextActive: { color: COLORS.white },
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
  incomingCard: {
    borderRadius: 16,
    borderWidth: 2,
    borderColor: "rgba(255,46,126,0.5)",
    backgroundColor: COLORS.white,
    padding: 14,
    gap: 10,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
    padding: 14,
    gap: 10,
  },
  orderCode: {
    fontSize: 13,
    fontWeight: "800",
    color: COLORS.primary,
    fontFamily: "monospace",
  },
  countdownPill: {
    backgroundColor: COLORS.pinkSoft,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  countdownText: {
    fontSize: 11,
    fontWeight: "900",
    color: COLORS.pink,
    fontVariant: ["tabular-nums"],
  },
  elapsedPill: {
    fontSize: 11,
    fontWeight: "700",
    color: COLORS.textMuted,
    backgroundColor: COLORS.surfaceSubtle,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  payoutHeadline: {
    fontSize: 16,
    fontWeight: "900",
    color: COLORS.text,
    fontVariant: ["tabular-nums"],
  },
  itemsBox: {
    backgroundColor: COLORS.surfaceSubtle,
    borderRadius: 10,
    padding: 10,
    gap: 6,
  },
  itemRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  itemText: { flex: 1, fontSize: 13, fontWeight: "700", color: COLORS.text },
  itemPriceText: {
    fontSize: 12,
    fontWeight: "800",
    color: COLORS.text,
    fontVariant: ["tabular-nums"],
  },
  actionRow: { flexDirection: "row", gap: 8 },
  rejectBtn: {
    flex: 1,
    height: 42,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "rgba(211,47,47,0.3)",
    backgroundColor: COLORS.dangerSoft,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  rejectBtnText: { fontSize: 12, fontWeight: "800", color: COLORS.danger },
  acceptBtn: {
    flex: 1.4,
    height: 42,
    borderRadius: 10,
    backgroundColor: COLORS.accent,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  acceptBtnText: { fontSize: 13, fontWeight: "800", color: COLORS.white },
  outlineBtn: {
    flex: 1,
    height: 40,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  outlineBtnText: { fontSize: 12, fontWeight: "800", color: COLORS.primary },
  darkBtn: {
    flex: 1.4,
    height: 40,
    borderRadius: 10,
    backgroundColor: COLORS.primary,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  darkBtnText: { fontSize: 12, fontWeight: "800", color: COLORS.white },
  readyPill: {
    backgroundColor: COLORS.successSoft,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
  },
  readyPillText: { fontSize: 11, fontWeight: "800", color: COLORS.success },
  historyBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  historyDelivered: { backgroundColor: COLORS.successSoft },
  historyCancelled: { backgroundColor: COLORS.dangerSoft },
  historyBadgeText: { fontSize: 10, fontWeight: "800" },
  qrCard: {
    borderRadius: 18,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
    padding: 18,
    alignItems: "center",
    gap: 10,
  },
  qrBadge: {
    backgroundColor: COLORS.accentSoft,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  qrBadgeText: { fontSize: 10, fontWeight: "800", color: COLORS.accentDark },
  qrTitle: { fontSize: 18, fontWeight: "900", color: COLORS.text },
  qrImage: { width: 230, height: 230, borderRadius: 12 },
  menuRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
  },
  menuThumb: {
    width: 60,
    height: 60,
    borderRadius: 12,
    backgroundColor: COLORS.surfaceSubtle,
  },
  menuName: { flex: 1, fontSize: 14, fontWeight: "800", color: COLORS.text },
  kpiRow: { flexDirection: "row", gap: 8 },
  kpiCard: {
    flex: 1,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
    padding: 12,
    gap: 4,
  },
  kpiLabel: { fontSize: 10, fontWeight: "700", color: COLORS.textMuted },
  kpiValue: {
    fontSize: 16,
    fontWeight: "900",
    color: COLORS.text,
    fontVariant: ["tabular-nums"],
  },
  fullQrSafe: {
    flex: 1,
    backgroundColor: COLORS.white,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    gap: 14,
  },
  fullQrClose: {
    position: "absolute",
    top: 48,
    right: 20,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: COLORS.surfaceSubtle,
    alignItems: "center",
    justifyContent: "center",
  },
  fullQrName: { fontSize: 22, fontWeight: "900", color: COLORS.text },
  fullQrImg: { width: 300, height: 300 },
  fullQrHint: {
    fontSize: 13,
    color: COLORS.textMuted,
    textAlign: "center",
    maxWidth: 280,
  },
});
