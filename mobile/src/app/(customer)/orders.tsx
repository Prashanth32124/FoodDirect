import { useCallback, useEffect, useState } from "react";
import { useRouter } from "expo-router";
import { Headphones, MessageCircle, Phone, ReceiptText } from "lucide-react-native";
import { HelpSupportModal } from "@/components/HelpSupportModal";
import {
  ActivityIndicator,
  Linking,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { z } from "zod";

import { CustomerFooter } from "@/components/CustomerFooter";
import { apiGet } from "@/lib/api";
import { formatINR } from "@/lib/money";
import {
  buildSupportWhatsAppUrl,
  formatTime12h,
  PRIMARY_SUPPORT_PHONE,
  PRIMARY_SUPPORT_TEL,
} from "@/lib/support";
import { COLORS } from "@/lib/theme";

const ordersResponseSchema = z.object({
  orders: z.array(
    z.object({
      id: z.string(),
      order_code: z.string(),
      status: z.string(),
      wallet_used_paise: z.number().int().nonnegative(),
      upi_paid_paise: z.number().int().nonnegative(),
      tip_paise: z.number().int().nonnegative().optional(),
      total_paise: z.number().int().positive(),
      delivery_otp: z.string().nullable().optional(),
      otp_unlocked_at: z.string().nullable().optional(),
      driver_phone: z.string().nullable().optional(),
      item_count: z.number().int().nonnegative(),
      created_at: z.string(),
      restaurant: z
        .object({
          id: z.string(),
          name: z.string(),
          area: z.string(),
        })
        .nullable(),
    })
  ),
});

type CustomerOrder = z.infer<typeof ordersResponseSchema>["orders"][number];

function formatOrderStatusLabel(status: string): string {
  return status === "PAID_ESCROW" ? "PAYMENT CONFIRMED" : status;
}

function getStatusColors(status: string): { bg: string; text: string } {
  if (
    status === "PAID_ESCROW" ||
    status === "CONFIRMED" ||
    status === "QR_SCANNED_PAID" ||
    status === "DELIVERED"
  ) {
    return { bg: COLORS.accentSoft, text: COLORS.accent };
  }
  if (status === "CANCELLED_FREE" || status === "CANCELLED_POST_ACCEPT") {
    return { bg: COLORS.dangerSoft, text: COLORS.danger };
  }
  if (status === "CREATED") {
    return { bg: COLORS.warningSoft, text: COLORS.warning };
  }
  return { bg: COLORS.surfaceSubtle, text: COLORS.primary };
}

export default function CustomerOrdersScreen() {
  const router = useRouter();
  const [orders, setOrders] = useState<CustomerOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [helpOrder, setHelpOrder] = useState<CustomerOrder | null>(null);
  const [helpModalOpen, setHelpModalOpen] = useState(false);
  const [supportHours, setSupportHours] = useState("7 AM – 11 PM IST");

  useEffect(() => {
    let active = true;
    apiGet<{ support_open_time?: string; support_close_time?: string }>(
      "/api/settings/ordering-hours"
    )
      .then((res) => {
        if (!active) return;
        if (res.support_open_time && res.support_close_time) {
          setSupportHours(
            `${formatTime12h(res.support_open_time)} – ${formatTime12h(
              res.support_close_time
            )} IST`
          );
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const loadOrders = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const res = await apiGet("/api/orders", { schema: ordersResponseSchema });
      setOrders(res.orders);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load orders.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadOrders(false);
  }, [loadOrders]);

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right"]}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              void loadOrders(true);
            }}
            colors={[COLORS.accent]}
            tintColor={COLORS.accent}
          />
        }
      >
        {error && (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        {loading ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color={COLORS.primary} />
            <Text style={styles.subtitle}>Loading your orders...</Text>
          </View>
        ) : orders.length === 0 ? (
          <View style={styles.emptyWrap}>
            <View style={styles.emptyCard}>
              <View style={styles.iconCircle}>
                <ReceiptText size={24} color={COLORS.primary} />
              </View>
              <Text style={styles.title}>No Orders Yet</Text>
              <Text style={styles.subtitle}>
                Your live orders and exact dine-in receipts will appear here.
              </Text>
            </View>

            <View style={styles.supportCard}>
              <View style={styles.supportCardHeader}>
                <Headphones size={18} color={COLORS.accent} />
                <Text style={styles.supportCardTitle}>
                  Need Help? Contact Support
                </Text>
              </View>
              <Text style={styles.supportCardSub}>
                Have a question before ordering, about payments, or refunds?
                Live support ({supportHours}) is ready to help.
              </Text>
              <Pressable
                onPress={() => {
                  setHelpOrder(null);
                  setHelpModalOpen(true);
                }}
                style={styles.supportPrimaryBtn}
              >
                <Headphones size={15} color={COLORS.white} />
                <Text style={styles.supportPrimaryBtnText}>
                  Open Help &amp; Support
                </Text>
              </Pressable>
              <View style={styles.supportQuickRow}>
                <Pressable
                  onPress={() => void Linking.openURL(buildSupportWhatsAppUrl())}
                  style={[styles.supportQuickBtn, styles.supportQuickWa]}
                >
                  <MessageCircle size={14} color={COLORS.white} />
                  <Text style={styles.supportQuickWaText}>WhatsApp</Text>
                </Pressable>
                <Pressable
                  onPress={() => void Linking.openURL(PRIMARY_SUPPORT_TEL)}
                  style={[styles.supportQuickBtn, styles.supportQuickCall]}
                >
                  <Phone size={14} color={COLORS.primary} />
                  <Text style={styles.supportQuickCallText}>
                    {PRIMARY_SUPPORT_PHONE}
                  </Text>
                </Pressable>
              </View>
            </View>
          </View>
        ) : (
          orders.map((order) => {
            const colors = getStatusColors(order.status);
            return (
              <Pressable
                key={order.id}
                onPress={() =>
                  router.push({
                    pathname: "/(customer)/order/[id]",
                    params: { id: order.id },
                  })
                }
                style={({ pressed }) => [
                  styles.orderCard,
                  pressed && styles.orderCardPressed,
                ]}
              >
                <View style={styles.betweenRow}>
                  <Text style={styles.orderCode}>{order.order_code}</Text>
                  <View style={[styles.badge, { backgroundColor: colors.bg }]}>
                    <Text style={[styles.badgeText, { color: colors.text }]}>
                      {formatOrderStatusLabel(order.status)}
                    </Text>
                  </View>
                </View>

                <Text style={styles.restName}>
                  {order.restaurant?.name ?? "Restaurant"}
                </Text>
                <Text style={styles.meta}>
                  {order.restaurant?.area ? `${order.restaurant.area} • ` : ""}
                  {order.item_count}{" "}
                  {order.item_count === 1 ? "item" : "items"}
                </Text>

                {order.status === "OUT_FOR_DELIVERY" &&
                  order.otp_unlocked_at &&
                  order.delivery_otp && (
                    <View style={styles.otpPill}>
                      <Text style={styles.otpPillText}>
                        Delivery OTP: {order.delivery_otp}
                      </Text>
                    </View>
                  )}

                <View style={styles.divider} />

                <View style={styles.betweenRow}>
                  <Text style={styles.splitText}>
                    Credits {formatINR(order.wallet_used_paise)} • UPI{" "}
                    {formatINR(order.upi_paid_paise)}
                    {(order.tip_paise ?? 0) > 0
                      ? ` • Tip ${formatINR(order.tip_paise ?? 0)}`
                      : ""}
                  </Text>
                  <Text style={styles.totalText}>
                    {formatINR(order.total_paise)}
                  </Text>
                </View>

                <View style={styles.betweenRow}>
                  <Text style={styles.timestamp}>
                    {new Date(order.created_at).toLocaleString()}
                  </Text>
                  <View style={styles.trackCue}>
                    <Pressable
                      onPress={(e) => {
                        e.stopPropagation();
                        setHelpOrder(order);
                        setHelpModalOpen(true);
                      }}
                      style={styles.helpBtnMini}
                    >
                      <Headphones size={12} color={COLORS.accent} />
                      <Text style={styles.helpBtnMiniText}>Help</Text>
                    </Pressable>
                    <Text style={styles.trackCueText}>Track Order ›</Text>
                  </View>
                </View>
              </Pressable>
            );
          })
        )}

        <CustomerFooter
          onOpenHelp={() => {
            setHelpOrder(null);
            setHelpModalOpen(true);
          }}
        />
      </ScrollView>

      <Pressable
        onPress={() => router.push("/(customer)/refund-policy")}
        style={styles.policyFooter}
      >
        <Text style={styles.policyFooterText}>
          Refund &amp; Cancellation Policy
        </Text>
      </Pressable>

      <HelpSupportModal
        visible={helpModalOpen}
        orderId={helpOrder?.id ?? null}
        orderCode={helpOrder?.order_code ?? null}
        driverPhone={helpOrder?.driver_phone ?? null}
        recentOrders={orders.slice(0, 10).map((o) => ({
          id: o.id,
          order_code: o.order_code,
          status: o.status,
          restaurant_name: o.restaurant?.name ?? null,
          created_at: o.created_at,
        }))}
        onClose={() => {
          setHelpModalOpen(false);
          setHelpOrder(null);
        }}
        onOrderRefresh={() => void loadOrders(true)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.surfaceMuted,
  },
  content: {
    padding: 16,
    gap: 12,
    paddingBottom: 28,
  },
  centerBox: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 40,
    gap: 10,
  },
  errorBox: {
    backgroundColor: COLORS.dangerSoft,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.danger,
    padding: 10,
  },
  errorText: {
    color: COLORS.danger,
    fontSize: 12,
    fontWeight: "600",
  },
  emptyCard: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 24,
    alignItems: "center",
    gap: 8,
  },
  emptyWrap: {
    gap: 12,
  },
  supportCard: {
    backgroundColor: COLORS.accentSoft,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.accent,
    padding: 16,
    gap: 10,
  },
  supportCardHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  supportCardTitle: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: "800",
  },
  supportCardSub: {
    color: COLORS.textMuted,
    fontSize: 12,
    lineHeight: 17,
  },
  supportPrimaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 40,
    borderRadius: 10,
    backgroundColor: COLORS.primary,
  },
  supportPrimaryBtnText: {
    color: COLORS.white,
    fontSize: 12,
    fontWeight: "800",
  },
  supportQuickRow: {
    flexDirection: "row",
    gap: 8,
  },
  supportQuickBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    height: 36,
    borderRadius: 10,
  },
  supportQuickWa: {
    backgroundColor: COLORS.accent,
  },
  supportQuickWaText: {
    color: COLORS.white,
    fontSize: 12,
    fontWeight: "700",
  },
  supportQuickCall: {
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  supportQuickCallText: {
    color: COLORS.primary,
    fontSize: 11,
    fontWeight: "700",
  },
  iconCircle: {
    width: 48,
    height: 48,
    borderRadius: 12,
    backgroundColor: COLORS.surfaceSubtle,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  title: {
    color: COLORS.primary,
    fontSize: 16,
    fontWeight: "700",
  },
  subtitle: {
    color: COLORS.textMuted,
    fontSize: 13,
    textAlign: "center",
    lineHeight: 19,
  },
  orderCard: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    gap: 6,
  },
  orderCardPressed: {
    opacity: 0.85,
  },
  trackCue: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  trackCueText: {
    color: COLORS.accent,
    fontSize: 11,
    fontWeight: "700",
  },
  betweenRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  orderCode: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "800",
    fontFamily: "monospace",
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  badgeText: {
    fontSize: 10,
    fontWeight: "800",
  },
  restName: {
    color: COLORS.primary,
    fontSize: 15,
    fontWeight: "700",
  },
  meta: {
    color: COLORS.textMuted,
    fontSize: 12,
  },
  divider: {
    height: 1,
    backgroundColor: COLORS.border,
    marginVertical: 4,
  },
  splitText: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
  totalText: {
    color: COLORS.primary,
    fontSize: 15,
    fontWeight: "800",
  },
  timestamp: {
    color: COLORS.textMuted,
    fontSize: 10,
  },
  otpPill: {
    alignSelf: "flex-start",
    backgroundColor: COLORS.accentSoft,
    borderWidth: 1,
    borderColor: COLORS.accent,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
    marginTop: 2,
  },
  otpPillText: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "800",
    fontFamily: "monospace",
  },
  helpBtnMini: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
    marginRight: 6,
  },
  helpBtnMiniText: {
    color: COLORS.accent,
    fontSize: 11,
    fontWeight: "800",
  },
  policyFooter: {
    alignItems: "center",
    paddingVertical: 8,
    backgroundColor: COLORS.white,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  policyFooterText: {
    color: COLORS.accent,
    fontSize: 12,
    fontWeight: "700",
  },
});
