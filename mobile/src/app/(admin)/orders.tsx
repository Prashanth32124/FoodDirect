import { useCallback, useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Navigation,
  Search,
  ShieldAlert,
  X,
} from "lucide-react-native";
import {
  ActivityIndicator,
  Alert,
  Linking,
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
import {
  buildGoogleMapsTwoWheelerUrl,
  formatAccuracyBadge,
  isNullIsland,
} from "@/lib/delivery-address";
import { formatINR } from "@/lib/money";
import { COLORS } from "@/lib/theme";

const adminOrdersSchema = z.object({
  orders: z.array(
    z.object({
      id: z.string(),
      order_code: z.string(),
      status: z.string(),
      delivery_address: z.string(),
      delivery_lat: z.number().nullable().optional(),
      delivery_lng: z.number().nullable().optional(),
      house_flat_no: z.string().nullable().optional(),
      building_street: z.string().nullable().optional(),
      landmark: z.string().nullable().optional(),
      area_locality: z.string().nullable().optional(),
      city: z.string().nullable().optional(),
      pincode: z.string().nullable().optional(),
      delivery_accuracy_m: z.number().nullable().optional(),
      location_source: z.enum(["GPS", "MAP_PIN"]).nullable().optional(),
      distance_meters: z.number().optional(),
      food_subtotal_paise: z.number().int().nonnegative(),
      delivery_fee_paise: z.number().int().nonnegative(),
      platform_fee_paise: z.number().int().nonnegative(),
      wallet_used_paise: z.number().int().nonnegative(),
      upi_paid_paise: z.number().int().nonnegative(),
      total_paise: z.number().int().nonnegative(),
      pickup_bill_photo_url: z.string().nullable().optional(),
      handover_photo_url: z.string().nullable().optional(),
      dispute_open_bag_photo_url: z.string().nullable().optional(),
      handover_mode: z.string().nullable().optional(),
      item_count: z.number().optional(),
      created_at: z.string(),
      restaurant: z
        .object({ id: z.string(), name: z.string(), area: z.string() })
        .nullable()
        .optional(),
      customer: z
        .object({ id: z.string(), full_name: z.string().nullable(), phone: z.string() })
        .nullable()
        .optional(),
      driver: z
        .object({ id: z.string(), full_name: z.string().nullable(), phone: z.string() })
        .nullable()
        .optional(),
      payout: z
        .object({
          id: z.string(),
          status: z.string(),
          amount_paise: z.number(),
          pg_transfer_ref: z.string().nullable().optional(),
        })
        .nullable()
        .optional(),
    })
  ),
});

type AdminOrder = z.infer<typeof adminOrdersSchema>["orders"][number];
const FILTERS = [
  "ALL",
  "ACTIVE",
  "PAID_ESCROW",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const;

function orderBadge(status: string): { bg: string; text: string } {
  if (status === "DELIVERED" || status === "PAID_ESCROW" || status === "CONFIRMED") {
    return { bg: COLORS.successSoft, text: COLORS.success };
  }
  if (status.startsWith("CANCELLED")) {
    return { bg: COLORS.dangerSoft, text: COLORS.danger };
  }
  if (status === "CREATED") {
    return { bg: COLORS.surfaceSubtle, text: COLORS.textMuted };
  }
  return { bg: COLORS.accentSoft, text: COLORS.accentDark };
}

export default function AdminOrdersScreen() {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("ALL");
  const [search, setSearch] = useState("");
  const [orders, setOrders] = useState<AdminOrder[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadOrders = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const qs = new URLSearchParams({ status: filter, limit: "50" });
        if (search.trim()) qs.set("search", search.trim());
        const res = await apiGet(`/api/admin/orders?${qs.toString()}`, {
          schema: adminOrdersSchema,
        });
        setOrders(res.orders);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Could not load orders."
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [filter, search]
  );

  useEffect(() => {
    void loadOrders(false);
  }, [loadOrders]);

  const handleForceClose = (order: AdminOrder) => {
    Alert.alert(
      "Force-Close Order?",
      `Mark ${order.order_code} as DELIVERED (ADMIN_FORCE_CLOSED) and settle driver earnings?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Force Close",
          style: "destructive",
          onPress: () => {
            void (async () => {
              setBusyId(order.id);
              try {
                await apiPost(
                  `/api/admin/orders/${encodeURIComponent(order.id)}/force-close`,
                  { note: "Force closed from Admin mobile console" }
                );
                await loadOrders(true);
                Alert.alert("Force-Closed", `${order.order_code} marked delivered.`);
              } catch (err) {
                Alert.alert(
                  "Action Failed",
                  err instanceof Error ? err.message : "Please try again."
                );
              } finally {
                setBusyId(null);
              }
            })();
          },
        },
      ]
    );
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right"]}>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void loadOrders(true)}
            colors={[COLORS.accent]}
            tintColor={COLORS.accent}
          />
        }
      >
        <View style={styles.searchBox}>
          <Search size={15} color={COLORS.textMuted} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search order code (e.g. FD-...)"
            placeholderTextColor={COLORS.textSubtle}
            style={styles.searchInput}
          />
          {search.length > 0 ? (
            <Pressable onPress={() => setSearch("")}>
              <X size={15} color={COLORS.textMuted} />
            </Pressable>
          ) : null}
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.pillRow}
        >
          {FILTERS.map((f) => (
            <Pressable
              key={f}
              onPress={() => setFilter(f)}
              style={[styles.pill, filter === f && styles.pillActive]}
            >
              <Text
                style={[styles.pillText, filter === f && styles.pillTextActive]}
              >
                {f.replace(/_/g, " ")}
              </Text>
            </Pressable>
          ))}
        </ScrollView>

        {error ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : null}

        {loading ? (
          <ActivityIndicator color={COLORS.accent} style={{ marginVertical: 24 }} />
        ) : orders.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.mutedSmall}>No orders match this filter.</Text>
          </View>
        ) : (
          orders.map((order) => {
            const expanded = expandedId === order.id;
            const badge = orderBadge(order.status);
            const hasValidPin =
              typeof order.delivery_lat === "number" &&
              typeof order.delivery_lng === "number" &&
              !isNullIsland(order.delivery_lat, order.delivery_lng);
            const canForceClose =
              order.status !== "DELIVERED" &&
              !order.status.startsWith("CANCELLED");

            return (
              <View key={order.id} style={styles.card}>
                <Pressable
                  onPress={() =>
                    setExpandedId(expanded ? null : order.id)
                  }
                  style={styles.cardHeader}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <View style={styles.row}>
                      <Text style={styles.orderCode} selectable>
                        {order.order_code}
                      </Text>
                      <View
                        style={[styles.badge, { backgroundColor: badge.bg }]}
                      >
                        <Text style={[styles.badgeText, { color: badge.text }]}>
                          {order.status.replace(/_/g, " ")}
                        </Text>
                      </View>
                    </View>
                    <Text style={styles.restName}>
                      {order.restaurant?.name ?? "Restaurant"} •{" "}
                      {formatINR(order.total_paise)}
                    </Text>
                    <Text style={styles.mutedTiny}>
                      {new Date(order.created_at).toLocaleString()}
                    </Text>
                  </View>
                  {expanded ? (
                    <ChevronUp size={18} color={COLORS.textMuted} />
                  ) : (
                    <ChevronDown size={18} color={COLORS.textMuted} />
                  )}
                </Pressable>

                {expanded ? (
                  <View style={styles.details}>
                    {/* Structured Doorstep Address */}
                    <View style={styles.detailBox}>
                      <View style={styles.betweenRow}>
                        <Text style={styles.boxLabel}>DOORSTEP ADDRESS</Text>
                        <Text style={styles.accBadge}>
                          {formatAccuracyBadge(
                            order.delivery_accuracy_m,
                            order.location_source
                          )}
                        </Text>
                      </View>
                      {order.house_flat_no || order.building_street ? (
                        <Text style={styles.detailText} selectable>
                          {[order.house_flat_no, order.building_street]
                            .filter(Boolean)
                            .join(", ")}
                        </Text>
                      ) : null}
                      {order.landmark ? (
                        <Text style={styles.mutedSmall} selectable>
                          Landmark: {order.landmark}
                        </Text>
                      ) : null}
                      <Text style={styles.mutedSmall} selectable>
                        {order.delivery_address}
                      </Text>
                      {hasValidPin ? (
                        <Pressable
                          onPress={() =>
                            void Linking.openURL(
                              buildGoogleMapsTwoWheelerUrl(
                                order.delivery_lat!,
                                order.delivery_lng!
                              )
                            )
                          }
                          style={styles.mapsBtn}
                        >
                          <Navigation size={13} color={COLORS.white} />
                          <Text style={styles.mapsBtnText}>
                            Open Two-Wheeler Google Maps
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>

                    {/* Contacts & Split */}
                    <View style={styles.detailBox}>
                      <Text style={styles.boxLabel}>CONTACTS &amp; SPLIT</Text>
                      <Text style={styles.mutedSmall} selectable>
                        Customer: {order.customer?.full_name || "Guest"} (
                        {order.customer?.phone})
                      </Text>
                      <Text style={styles.mutedSmall} selectable>
                        Driver:{" "}
                        {order.driver
                          ? `${order.driver.full_name || "Rider"} (${order.driver.phone})`
                          : "Unassigned"}
                      </Text>
                      <Text style={styles.mutedSmall}>
                        Food {formatINR(order.food_subtotal_paise)} • Delivery{" "}
                        {formatINR(order.delivery_fee_paise)} • Credits{" "}
                        {formatINR(order.wallet_used_paise)} • UPI{" "}
                        {formatINR(order.upi_paid_paise)}
                      </Text>
                      {order.payout ? (
                        <Text style={styles.mutedSmall} selectable>
                          Payout: {order.payout.status} (
                          {formatINR(order.payout.amount_paise)})
                          {order.payout.pg_transfer_ref
                            ? ` • ${order.payout.pg_transfer_ref}`
                            : ""}
                        </Text>
                      ) : null}
                    </View>

                    {/* Evidence Links */}
                    {(order.pickup_bill_photo_url ||
                      order.handover_photo_url ||
                      order.dispute_open_bag_photo_url) ? (
                      <View style={styles.evidenceRow}>
                        {order.pickup_bill_photo_url ? (
                          <Pressable
                            onPress={() =>
                              void Linking.openURL(order.pickup_bill_photo_url!)
                            }
                            style={styles.evidenceBtn}
                          >
                            <ExternalLink size={12} color={COLORS.accentDark} />
                            <Text style={styles.evidenceText}>Pickup Photo</Text>
                          </Pressable>
                        ) : null}
                        {order.handover_photo_url ? (
                          <Pressable
                            onPress={() =>
                              void Linking.openURL(order.handover_photo_url!)
                            }
                            style={styles.evidenceBtn}
                          >
                            <ExternalLink size={12} color={COLORS.accentDark} />
                            <Text style={styles.evidenceText}>Handover Photo</Text>
                          </Pressable>
                        ) : null}
                        {order.dispute_open_bag_photo_url ? (
                          <Pressable
                            onPress={() =>
                              void Linking.openURL(order.dispute_open_bag_photo_url!)
                            }
                            style={styles.evidenceBtn}
                          >
                            <ExternalLink size={12} color={COLORS.danger} />
                            <Text style={[styles.evidenceText, { color: COLORS.danger }]}>
                              Dispute Photo
                            </Text>
                          </Pressable>
                        ) : null}
                      </View>
                    ) : null}

                    {canForceClose ? (
                      <Pressable
                        disabled={busyId === order.id}
                        onPress={() => handleForceClose(order)}
                        style={styles.forceCloseBtn}
                      >
                        <ShieldAlert size={14} color={COLORS.white} />
                        <Text style={styles.forceCloseText}>
                          {busyId === order.id
                            ? "Closing..."
                            : "Force Close Order as Delivered"}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}
              </View>
            );
          })
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: COLORS.background },
  content: { padding: 16, gap: 12, paddingBottom: 32 },
  row: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  betweenRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: COLORS.surfaceSubtle,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    height: 42,
  },
  searchInput: { flex: 1, fontSize: 13, color: COLORS.text },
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
    padding: 20,
    alignItems: "center",
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
    padding: 14,
    gap: 10,
  },
  cardHeader: { flexDirection: "row", alignItems: "center", gap: 8 },
  orderCode: {
    fontSize: 13,
    fontWeight: "800",
    color: COLORS.primary,
    fontFamily: "monospace",
  },
  badge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 },
  badgeText: { fontSize: 9, fontWeight: "800" },
  restName: { fontSize: 14, fontWeight: "800", color: COLORS.text },
  mutedSmall: { fontSize: 11, color: COLORS.textMuted },
  mutedTiny: { fontSize: 10, color: COLORS.textSubtle },
  details: { gap: 10, borderTopWidth: 1, borderTopColor: COLORS.border, paddingTop: 10 },
  detailBox: {
    backgroundColor: COLORS.surfaceSubtle,
    borderRadius: 12,
    padding: 10,
    gap: 5,
  },
  boxLabel: {
    fontSize: 10,
    fontWeight: "800",
    color: COLORS.textMuted,
    letterSpacing: 0.4,
  },
  accBadge: {
    fontSize: 9,
    fontWeight: "800",
    color: COLORS.primary,
    backgroundColor: COLORS.white,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
  },
  detailText: { fontSize: 12, fontWeight: "700", color: COLORS.text },
  mapsBtn: {
    marginTop: 4,
    height: 36,
    borderRadius: 9,
    backgroundColor: COLORS.accent,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  mapsBtnText: { color: COLORS.white, fontSize: 12, fontWeight: "800" },
  evidenceRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  evidenceBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: COLORS.accentSoft,
  },
  evidenceText: { fontSize: 11, fontWeight: "800", color: COLORS.accentDark },
  forceCloseBtn: {
    height: 38,
    borderRadius: 10,
    backgroundColor: COLORS.danger,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  forceCloseText: { color: COLORS.white, fontSize: 12, fontWeight: "800" },
});
