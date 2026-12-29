import { useCallback, useEffect, useRef, useState } from "react";
import { useLocalSearchParams } from "expo-router";
import {
  AlertTriangle,
  BellRing,
  Bike,
  CheckCircle2,
  Clock,
  Headphones,
  KeyRound,
  MapPin,
  Phone,
  ReceiptText,
  ShieldCheck,
  Store,
  XCircle,
} from "lucide-react-native";
import {
  ActivityIndicator,
  Image,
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

import { CustomerLiveMap } from "@/components/CustomerLiveMap";
import { HelpSupportModal } from "@/components/HelpSupportModal";
import { RefundTrackerCard } from "@/components/RefundTrackerCard";
import { useAuth } from "@/context/AuthContext";
import { apiGet, apiPost } from "@/lib/api";
import { formatINR } from "@/lib/money";
import { getSupabaseClient } from "@/lib/supabase";
import { COLORS } from "@/lib/theme";

const orderDetailResponseSchema = z.object({
  order: z.object({
    id: z.string(),
    order_code: z.string(),
    customer_id: z.string(),
    restaurant_id: z.string(),
    driver_id: z.string().nullable(),
    status: z.string(),
    delivery_address: z.string(),
    delivery_lat: z.number().optional(),
    delivery_lng: z.number().optional(),
    distance_meters: z.number(),
    food_subtotal_paise: z.number().int().nonnegative(),
    delivery_fee_paise: z.number().int().nonnegative(),
    platform_fee_paise: z.number().int().nonnegative(),
    wallet_used_paise: z.number().int().nonnegative(),
    upi_paid_paise: z.number().int().nonnegative(),
    total_paise: z.number().int().nonnegative(),
    delivery_otp: z.string().nullable().optional(),
    otp_type: z.string().nullable().optional(),
    driver_arrived_at: z.string().nullable().optional(),
    pickup_bill_photo_url: z.string().nullable().optional(),
    handover_photo_url: z.string().nullable().optional(),
    dispute_open_bag_photo_url: z.string().nullable().optional(),
    all_items_confirmed: z.boolean().optional(),
    handover_mode: z.string().nullable().optional(),
    otp_unlocked_at: z.string().nullable().optional(),
    otp_verified_at: z.string().nullable().optional(),
    doorstep_dispute_json: z
      .object({
        action: z.enum(["PARTIAL_REFUND", "FULL_REJECT"]),
        affected_items: z.array(
          z.object({ item_name: z.string(), qty: z.number() })
        ),
      })
      .nullable()
      .optional(),
    driver_name: z.string().nullable().optional(),
    driver_phone: z.string().nullable().optional(),
    qr_scanned_at: z.string().nullable().optional(),
    merchant_ready_at: z.string().nullable().optional(),
    merchant_deadline_at: z.string().nullable().optional(),
    cancel_stage: z.string().nullable().optional(),
    created_at: z.string(),
    updated_at: z.string(),
  }),
  items: z.array(
    z.object({
      id: z.string(),
      item_name_snapshot: z.string(),
      qty: z.number().int().positive(),
      unit_price_paise: z.number().int().positive(),
    })
  ),
  restaurant: z
    .object({
      id: z.string(),
      name: z.string(),
      area: z.string(),
      address: z.string().optional(),
      lat: z.number().optional(),
      lng: z.number().optional(),
    })
    .nullable(),
  driver_location: z
    .object({
      lat: z.number(),
      lng: z.number(),
      heading: z.number().nullable(),
      updated_at: z.string().nullable(),
      is_stale: z.boolean(),
    })
    .nullable()
    .optional(),
  cancel_policy: z.object({
    can_cancel: z.boolean(),
    stage: z.enum(["STAGE_1_FREE", "STAGE_2_PENALTY", "LOCKED"]),
    estimated_refund_paise: z.number().int().nonnegative(),
    cancellation_fee_paise: z.number().int().nonnegative().optional(),
    driver_travel_comp_paise: z.number().int().nonnegative(),
    restaurant_food_retained_paise: z.number().int().nonnegative(),
    delay_90m_unlocked: z.boolean().optional(),
    summary: z.string(),
  }),
  refund_tickets: z
    .array(
      z.object({
        id: z.string(),
        issue_type: z.string(),
        refund_amount_paise: z.number().int().nonnegative(),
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
  tax_invoice: z
    .object({
      invoice_number: z.string(),
      order_code: z.string(),
      issued_at: z.string(),
      restaurant_name: z.string(),
      restaurant_area: z.string(),
      delivery_address: z.string(),
      items: z.array(
        z.object({
          name: z.string(),
          qty: z.number().int().positive(),
          taxable_paise: z.number().int().nonnegative(),
          gst_paise: z.number().int().nonnegative(),
          total_paise: z.number().int().nonnegative(),
        })
      ),
      delivery: z.object({
        taxable_paise: z.number().int().nonnegative(),
        gst_paise: z.number().int().nonnegative(),
        total_paise: z.number().int().nonnegative(),
      }),
      platform_fee_paise: z.number().int().nonnegative(),
      total_taxable_paise: z.number().int().nonnegative(),
      cgst_paise: z.number().int().nonnegative(),
      sgst_paise: z.number().int().nonnegative(),
      total_gst_paise: z.number().int().nonnegative(),
      grand_total_paise: z.number().int().nonnegative(),
      section_9_5_note: z.string(),
    })
    .optional(),
});

const cancelResponseSchema = z.object({
  cancelled: z.boolean(),
  already_cancelled: z.boolean().optional(),
  status: z.string(),
  cancel_stage: z.string().nullable().optional(),
  customer_refund_paise: z.number().int().nonnegative(),
  driver_travel_comp_paise: z.number().int().nonnegative(),
  restaurant_food_retained_paise: z.number().int().nonnegative(),
});

type OrderDetailResponse = z.infer<typeof orderDetailResponseSchema>;
type CancelResult = z.infer<typeof cancelResponseSchema>;

const TERMINAL_STATUSES = new Set([
  "DELIVERED",
  "CANCELLED_FREE",
  "CANCELLED_POST_ACCEPT",
]);

interface StepDef {
  key: string;
  label: string;
  desc: string;
}

const PROGRESS_STEPS: StepDef[] = [
  {
    key: "paid",
    label: "Payment Confirmed",
    desc: "Order payment confirmed",
  },
  {
    key: "check",
    label: "Restaurant Availability Check",
    desc: "Outlet verifying kitchen stock & prep time",
  },
  {
    key: "preparing",
    label: "Preparing",
    desc: "Confirmed at exact dine-in menu prices",
  },
  {
    key: "driver",
    label: "Driver Assigned",
    desc: "Rider heading to pick up your order",
  },
  {
    key: "counter",
    label: "At Restaurant / Paid at Counter",
    desc: "Rider settles exact food total via Counter QR",
  },
  {
    key: "out",
    label: "Out for Delivery",
    desc: "On the way with your 4-digit OTP",
  },
  {
    key: "delivered",
    label: "Delivered",
    desc: "Handed over securely via OTP",
  },
];

function getStepIndex(status: string): {
  completedCount: number;
  activeIndex: number;
} {
  switch (status) {
    case "CREATED":
      return { completedCount: 0, activeIndex: 0 };
    case "PAID_ESCROW":
      return { completedCount: 1, activeIndex: 1 };
    case "CONFIRMED":
      return { completedCount: 2, activeIndex: 2 };
    case "DRIVER_ASSIGNED":
      return { completedCount: 3, activeIndex: 3 };
    case "DRIVER_AT_RESTAURANT":
    case "QR_SCANNED_PAID":
      return { completedCount: 4, activeIndex: 4 };
    case "OUT_FOR_DELIVERY":
      return { completedCount: 5, activeIndex: 5 };
    case "DELIVERED":
      return { completedCount: 7, activeIndex: -1 };
    default:
      return { completedCount: 0, activeIndex: -1 };
  }
}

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

function isSupabaseConfigured(): boolean {
  return Boolean(
    process.env.EXPO_PUBLIC_SUPABASE_URL &&
      process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY
  );
}

function getCancelledTitle(cancelStage: string | null | undefined): string {
  switch (cancelStage) {
    case "CUSTOMER_STAGE_1_PRE_PAY":
      return "Order Cancelled (Pre-Payment)";
    case "CUSTOMER_STAGE_1_FREE":
      return "Order Cancelled — 100% Free Refund";
    case "MERCHANT_OUT_OF_STOCK":
      return "Cancelled — Restaurant Out of Stock";
    case "MERCHANT_TIMEOUT":
      return "Cancelled — Restaurant Timeout Refund";
    case "PAYMENT_FAILED":
      return "Payment Failed — Order Cancelled";
    case "CUSTOMER_STAGE_2_TRAVEL_COMP":
      return "Order Cancelled (After Confirmation)";
    default:
      return "Order Cancelled";
  }
}

export default function CustomerOrderDetailScreen() {
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const orderId = Array.isArray(params.id) ? params.id[0] : params.id;
  const { refreshMe } = useAuth();

  const [data, setData] = useState<OrderDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [lastCancelResult, setLastCancelResult] = useState<CancelResult | null>(
    null
  );
  const [invoiceModalOpen, setInvoiceModalOpen] = useState(false);
  const [helpModalOpen, setHelpModalOpen] = useState(false);
  const [packedPhotoOpen, setPackedPhotoOpen] = useState(false);
  const [issueModalOpen, setIssueModalOpen] = useState(false);
  const [issueAction, setIssueAction] = useState<"PARTIAL_REFUND" | "FULL_REJECT">(
    "PARTIAL_REFUND"
  );
  const [issueSelectedIds, setIssueSelectedIds] = useState<string[]>([]);
  const [issueNotes, setIssueNotes] = useState("");
  const [gateDropModalOpen, setGateDropModalOpen] = useState(false);
  const [handoverBusy, setHandoverBusy] = useState(false);
  const [handoverError, setHandoverError] = useState<string | null>(null);

  const isCancellingRef = useRef(false);

  const loadOrder = useCallback(
    async (mode: "initial" | "refresh" | "silent" = "initial") => {
      if (!orderId) {
        setError("Missing order ID.");
        setLoading(false);
        return;
      }

      if (mode === "initial") setLoading(true);
      if (mode === "refresh") setRefreshing(true);
      if (mode !== "silent") setError(null);

      try {
        const res = await apiGet(`/api/orders/${orderId}`, {
          schema: orderDetailResponseSchema,
        });
        setData(res);
      } catch (err) {
        if (mode !== "silent") {
          setError(
            err instanceof Error ? err.message : "Failed to load order details."
          );
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [orderId]
  );

  useEffect(() => {
    void loadOrder("initial");
  }, [loadOrder]);

  const currentStatus = data?.order.status ?? null;
  const isTerminal = currentStatus ? TERMINAL_STATUSES.has(currentStatus) : false;

  // Live updates: Private Realtime Broadcast (GPS) + orders postgres_changes + 12s lightweight fallback poll
  useEffect(() => {
    if (!orderId || isTerminal) return;

    let cancelled = false;
    let pollInFlight = false;

    const pollLocation = async () => {
      if (cancelled || pollInFlight) return;
      pollInFlight = true;
      try {
        const res = await apiGet<{
          status: string;
          driver_id: string | null;
          driver_arrived_at?: string | null;
          pickup_bill_photo_url?: string | null;
          handover_photo_url?: string | null;
          dispute_open_bag_photo_url?: string | null;
          handover_mode?: string | null;
          otp_unlocked_at?: string | null;
          driver_location: OrderDetailResponse["driver_location"];
        }>(`/api/orders/${encodeURIComponent(orderId)}/location`);
        if (cancelled) return;

        let needsFullReload = false;
        setData((prev) => {
          if (!prev || prev.order.id !== orderId) return prev;
          if (
            prev.order.status !== res.status ||
            (prev.order.driver_id ?? null) !== (res.driver_id ?? null) ||
            (res.pickup_bill_photo_url !== undefined &&
              (prev.order.pickup_bill_photo_url ?? null) !==
                (res.pickup_bill_photo_url ?? null)) ||
            (res.handover_photo_url !== undefined &&
              (prev.order.handover_photo_url ?? null) !==
                (res.handover_photo_url ?? null)) ||
            (res.dispute_open_bag_photo_url !== undefined &&
              (prev.order.dispute_open_bag_photo_url ?? null) !==
                (res.dispute_open_bag_photo_url ?? null)) ||
            (res.handover_mode !== undefined &&
              (prev.order.handover_mode ?? null) !==
                (res.handover_mode ?? null)) ||
            (res.otp_unlocked_at !== undefined &&
              (prev.order.otp_unlocked_at ?? null) !==
                (res.otp_unlocked_at ?? null))
          ) {
            needsFullReload = true;
            return prev;
          }
          return {
            ...prev,
            order: {
              ...prev.order,
              driver_arrived_at:
                res.driver_arrived_at ?? prev.order.driver_arrived_at ?? null,
            },
            driver_location: res.driver_location ?? null,
          };
        });

        if (needsFullReload) {
          void loadOrder("silent");
        }
      } catch {
        // Quiet retry on next poll
      } finally {
        pollInFlight = false;
      }
    };

    const pollInterval = setInterval(() => {
      void pollLocation();
    }, 12_000);

    let cleanupRealtime: (() => void) | undefined;
    if (isSupabaseConfigured()) {
      try {
        const supabase = getSupabaseClient();
        const orderChannel = supabase
          .channel(`order-track-${orderId}`)
          .on(
            "postgres_changes",
            {
              event: "UPDATE",
              schema: "public",
              table: "orders",
              filter: `id=eq.${orderId}`,
            },
            () => {
              void loadOrder("silent");
            }
          )
          .subscribe();

        let gpsChannel: ReturnType<typeof supabase.channel> | null = null;
        void (async () => {
          try {
            const { data: sessData } = await supabase.auth.getSession();
            if (cancelled) return;
            if (sessData.session?.access_token) {
              await supabase.realtime.setAuth(sessData.session.access_token);
            }
            if (cancelled) return;
            gpsChannel = supabase
              .channel(`order-gps:${orderId}`, {
                config: { private: true },
              })
              .on(
                "broadcast",
                { event: "driver_location" },
                (msg: { payload?: Record<string, unknown> }) => {
                  const p = msg.payload;
                  if (
                    !p ||
                    typeof p.lat !== "number" ||
                    typeof p.lng !== "number"
                  ) {
                    return;
                  }
                  const nextLoc = {
                    lat: p.lat,
                    lng: p.lng,
                    heading: typeof p.heading === "number" ? p.heading : null,
                    updated_at:
                      typeof p.updated_at === "string"
                        ? p.updated_at
                        : new Date().toISOString(),
                    is_stale: false,
                  };
                  const broadcastStatus =
                    typeof p.status === "string" ? p.status : null;
                  let statusChanged = false;
                  setData((prev) => {
                    if (!prev || prev.order.id !== orderId) return prev;
                    if (
                      broadcastStatus &&
                      prev.order.status !== broadcastStatus
                    ) {
                      statusChanged = true;
                    }
                    return {
                      ...prev,
                      driver_location: nextLoc,
                    };
                  });
                  if (statusChanged) {
                    void loadOrder("silent");
                  }
                }
              )
              .on(
                "broadcast",
                { event: "driver_arrived" },
                (msg: { payload?: Record<string, unknown> }) => {
                  const p = msg.payload;
                  const arrivedAt =
                    typeof p?.driver_arrived_at === "string"
                      ? p.driver_arrived_at
                      : new Date().toISOString();
                  setData((prev) =>
                    prev && prev.order.id === orderId
                      ? {
                          ...prev,
                          order: {
                            ...prev.order,
                            driver_arrived_at:
                              prev.order.driver_arrived_at ?? arrivedAt,
                          },
                        }
                      : prev
                  );
                }
              )
              .on("broadcast", { event: "pickup_photo_uploaded" }, () => {
                void loadOrder("silent");
              })
              .on("broadcast", { event: "handover_photo_uploaded" }, () => {
                void loadOrder("silent");
              })
              .on("broadcast", { event: "dispute_photo_uploaded" }, () => {
                void loadOrder("silent");
              })
              .on("broadcast", { event: "admin_force_closed" }, () => {
                void loadOrder("silent");
              })
              .subscribe();
          } catch {
            // Lightweight fallback poll covers local dev bypass or offline auth
          }
        })();

        cleanupRealtime = () => {
          void supabase.removeChannel(orderChannel);
          if (gpsChannel) {
            void supabase.removeChannel(gpsChannel);
          }
        };
      } catch {
        // Polling fallback handles updates cleanly in local dev bypass mode
      }
    }

    return () => {
      cancelled = true;
      clearInterval(pollInterval);
      if (cleanupRealtime) cleanupRealtime();
    };
  }, [orderId, isTerminal, loadOrder]);

  const handleConfirmAllItems = async () => {
    if (!data || handoverBusy) return;
    setHandoverBusy(true);
    setHandoverError(null);
    try {
      await apiPost(`/api/orders/${data.order.id}/confirm-items`, {});
      await loadOrder("silent");
    } catch (err) {
      setHandoverError(
        err instanceof Error ? err.message : "Could not unlock OTP."
      );
    } finally {
      setHandoverBusy(false);
    }
  };

  const handleReportDoorstepIssue = async () => {
    if (!data || handoverBusy) return;
    setHandoverBusy(true);
    setHandoverError(null);
    try {
      await apiPost(`/api/orders/${data.order.id}/doorstep-issue`, {
        action: issueAction,
        affected_item_ids:
          issueAction === "FULL_REJECT" ? [] : issueSelectedIds,
        ...(issueNotes.trim() ? { notes: issueNotes.trim() } : {}),
      });
      setIssueModalOpen(false);
      setIssueNotes("");
      await loadOrder("silent");
    } catch (err) {
      setHandoverError(
        err instanceof Error ? err.message : "Could not report issue."
      );
    } finally {
      setHandoverBusy(false);
    }
  };

  const handleConfirmGateDrop = async () => {
    if (!data || handoverBusy) return;
    setHandoverBusy(true);
    setHandoverError(null);
    try {
      await apiPost(`/api/orders/${data.order.id}/waive-gate-drop`, {
        accepted_waiver: true,
      });
      setGateDropModalOpen(false);
      await loadOrder("silent");
    } catch (err) {
      setHandoverError(
        err instanceof Error ? err.message : "Could not waive gate drop."
      );
    } finally {
      setHandoverBusy(false);
    }
  };

  const handleConfirmCancel = async () => {
    if (!data || isCancellingRef.current) return;
    isCancellingRef.current = true;
    setCancelling(true);
    setCancelError(null);

    try {
      const res = await apiPost(
        `/api/orders/${data.order.id}/cancel`,
        {},
        { schema: cancelResponseSchema }
      );
      setLastCancelResult(res);
      setCancelModalOpen(false);
      await Promise.all([
        refreshMe().catch(() => undefined),
        loadOrder("silent"),
      ]);
    } catch (err) {
      setCancelError(
        err instanceof Error ? err.message : "Could not cancel order."
      );
      await loadOrder("silent");
    } finally {
      setCancelling(false);
      isCancellingRef.current = false;
    }
  };

  if (loading) {
    return (
      <SafeAreaView
        style={styles.safeArea}
        edges={["left", "right", "bottom"]}
      >
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={COLORS.primary} />
          <Text style={styles.mutedText}>Loading live order status...</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (error || !data) {
    return (
      <SafeAreaView
        style={styles.safeArea}
        edges={["left", "right", "bottom"]}
      >
        <View style={styles.content}>
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>
              {error ?? "Order could not be loaded."}
            </Text>
          </View>
          <Pressable
            style={styles.retryBtn}
            onPress={() => {
              void loadOrder("initial");
            }}
          >
            <Text style={styles.retryBtnText}>Retry</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  const { order, items, restaurant, cancel_policy } = data;
  const statusColors = getStatusColors(order.status);
  const isCancelled =
    order.status === "CANCELLED_FREE" ||
    order.status === "CANCELLED_POST_ACCEPT";
  const stepProgress = getStepIndex(order.status);

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right", "bottom"]}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              void loadOrder("refresh");
            }}
            colors={[COLORS.accent]}
            tintColor={COLORS.accent}
          />
        }
      >
        {/* Header Summary */}
        <View style={styles.card}>
          <View style={styles.betweenRow}>
            <Text style={styles.orderCode}>{order.order_code}</Text>
            <View style={[styles.badge, { backgroundColor: statusColors.bg }]}>
              <Text style={[styles.badgeText, { color: statusColors.text }]}>
                {formatOrderStatusLabel(order.status)}
              </Text>
            </View>
          </View>
          <View style={styles.row}>
            <Store size={16} color={COLORS.primary} />
            <Text style={styles.restName}>
              {restaurant?.name ?? "Restaurant"}
            </Text>
          </View>
          {restaurant?.area && (
            <Text style={styles.mutedText}>{restaurant.area}</Text>
          )}
          <Text style={styles.timestamp}>
            Placed {new Date(order.created_at).toLocaleString()}
          </Text>
        </View>

        {/* Live Driver Tracking Map (Leaflet + CartoDB inside WebView, ₹0 cost) */}
        {!isTerminal &&
          typeof restaurant?.lat === "number" &&
          typeof restaurant?.lng === "number" &&
          typeof order.delivery_lat === "number" &&
          typeof order.delivery_lng === "number" && (
            <CustomerLiveMap
              orderStatus={order.status}
              driverAssigned={Boolean(order.driver_id)}
              driverArrivedAt={order.driver_arrived_at ?? null}
              restaurant={{
                name: restaurant.name,
                lat: restaurant.lat,
                lng: restaurant.lng,
              }}
              customer={{
                address: order.delivery_address,
                lat: order.delivery_lat,
                lng: order.delivery_lng,
              }}
              driverLocation={data.driver_location ?? null}
            />
          )}

        {/* Food Ready for Pickup Badge */}
        {order.merchant_ready_at &&
        (order.status === "CONFIRMED" ||
          order.status === "DRIVER_ASSIGNED" ||
          order.status === "DRIVER_AT_RESTAURANT") ? (
          <View style={styles.foodReadyBadge}>
            <Text style={styles.foodReadyBadgeText}>
              Food Ready for Pickup
            </Text>
          </View>
        ) : null}

        {/* Driver Arrival Alert Card */}
        {order.driver_arrived_at && order.status === "OUT_FOR_DELIVERY" ? (
          <View style={styles.arrivedAlertCard}>
            <View style={styles.arrivedAlertIcon}>
              <BellRing size={18} color={COLORS.white} />
            </View>
            <View style={styles.arrivedAlertBody}>
              <Text style={styles.arrivedAlertTitle}>Rider has arrived!</Text>
              <Text style={styles.arrivedAlertText}>
                {order.otp_unlocked_at && order.delivery_otp
                  ? `Share ${order.otp_type ?? "Delivery"} OTP: ${order.delivery_otp} at your doorstep.`
                  : "Inspect your order below to unlock your 4-digit OTP."}
              </Text>
            </View>
          </View>
        ) : null}

        {/* Photo 1: Order Picked Up — View Packed Order */}
        {order.pickup_bill_photo_url ? (
          <Pressable
            onPress={() => setPackedPhotoOpen(true)}
            style={styles.packedPhotoCard}
          >
            <Image
              source={{ uri: order.pickup_bill_photo_url }}
              style={styles.packedPhotoThumb}
            />
            <View style={styles.arrivedAlertBody}>
              <Text style={styles.packedPhotoTitle}>
                Order Picked Up — View Packed Order
              </Text>
              <Text style={styles.packedPhotoSub}>
                Tap to inspect closed containers &amp; printed bill
              </Text>
            </View>
          </Pressable>
        ) : null}

        {/* Privacy-Gated Call Rider Card */}
        {order.driver_phone ? (
          <View style={styles.riderContactCard}>
            <View style={styles.arrivedAlertBody}>
              <Text style={styles.riderLabel}>DELIVERY PARTNER</Text>
              <Text style={styles.riderName}>
                {order.driver_name ?? "Food Direct Rider"}
              </Text>
            </View>
            <Pressable
              onPress={() => {
                const cleaned = order.driver_phone!.replace(/[^\d+]/g, "");
                if (cleaned.replace(/\D/g, "").length >= 7) {
                  void Linking.openURL(`tel:${cleaned}`);
                }
              }}
              style={styles.callRiderBtn}
            >
              <Phone size={14} color={COLORS.white} />
              <Text style={styles.callRiderBtnText}>Call Rider</Text>
            </Pressable>
          </View>
        ) : null}

        {/* Doorstep Verification Gate (Single-Tick OTP Unlock + 4 Paths) */}
        {order.status === "OUT_FOR_DELIVERY" &&
          (() => {
            const totalItems = items.reduce((s, it) => s + it.qty, 0);
            const hasHandoverPhoto = Boolean(order.handover_photo_url);
            const isUnlocked =
              Boolean(order.otp_unlocked_at) && Boolean(order.delivery_otp);
            const isDisputePending =
              order.handover_mode === "DOORSTEP_ISSUE_OTP" &&
              !order.otp_unlocked_at;
            const isGateDrop = order.handover_mode === "GATE_DROP_WAIVED";

            if (isUnlocked) {
              return (
                <View style={styles.otpCard}>
                  <View style={styles.row}>
                    <KeyRound size={18} color={COLORS.accentLight} />
                    <Text style={styles.otpTitle}>
                      4-Digit{" "}
                      {order.otp_type === "RETURN"
                        ? "Return"
                        : order.otp_type === "ISSUE"
                          ? "Issue"
                          : "Delivery"}{" "}
                      OTP
                    </Text>
                  </View>
                  <Text style={styles.otpDigits}>{order.delivery_otp}</Text>
                  <Text style={styles.otpSubtitle}>
                    Share this OTP with your Food Direct rider at your doorstep
                    to complete delivery.
                  </Text>
                </View>
              );
            }

            if (isGateDrop) {
              return (
                <View style={styles.gateInfoCard}>
                  <Text style={styles.gateInfoText}>
                    Gate drop confirmed (OTP waived). Rider will leave your
                    sealed order with the GPS-locked photo.
                  </Text>
                </View>
              );
            }

            if (isDisputePending) {
              return (
                <View style={styles.disputeWaitCard}>
                  <Text style={styles.disputeWaitTitle}>
                    Issue Reported — Waiting for Driver Photo
                  </Text>
                  <Text style={styles.disputeWaitSub}>
                    Your rider will take 1 photo of the opened bag &amp; bill to
                    unlock your Issue/Return OTP.
                  </Text>
                  <Text style={styles.maskedOtpDots}>● ● ● ●</Text>
                </View>
              );
            }

            return (
              <View style={styles.gateCard}>
                <View style={styles.betweenRow}>
                  <Text style={styles.sectionTitle}>
                    Doorstep Verification Gate
                  </Text>
                  <Text style={styles.gateCount}>{totalItems} items</Text>
                </View>

                {order.handover_photo_url ? (
                  <Image
                    source={{ uri: order.handover_photo_url }}
                    style={styles.handoverPreview}
                  />
                ) : null}

                <View style={styles.gateItemList}>
                  {items.map((it) => (
                    <View key={it.id} style={styles.betweenRow}>
                      <Text style={styles.itemText}>
                        {it.item_name_snapshot}
                      </Text>
                      <Text style={styles.itemPrice}>× {it.qty}</Text>
                    </View>
                  ))}
                </View>

                <Pressable
                  disabled={!hasHandoverPhoto || handoverBusy}
                  onPress={() => {
                    void handleConfirmAllItems();
                  }}
                  style={[
                    styles.checkboxRow,
                    (!hasHandoverPhoto || handoverBusy) && styles.btnDisabled,
                  ]}
                >
                  <View style={styles.checkboxBox} />
                  <Text style={styles.checkboxLabel}>
                    I have checked and received all {totalItems} items in good
                    condition.
                  </Text>
                </Pressable>

                <View style={styles.maskedOtpWrap}>
                  <Text style={styles.maskedOtpLabel}>Delivery OTP</Text>
                  <Text style={styles.maskedOtpDots}>● ● ● ●</Text>
                  <Text style={styles.maskedOtpHint}>
                    {hasHandoverPhoto
                      ? "Tick the box above to reveal"
                      : "Unlocks after rider uploads handover photo"}
                  </Text>
                </View>

                {handoverError ? (
                  <Text style={styles.errorText}>{handoverError}</Text>
                ) : null}

                {hasHandoverPhoto ? (
                  <View style={styles.gateActions}>
                    <Pressable
                      disabled={handoverBusy}
                      onPress={() => {
                        setIssueSelectedIds(items.map((it) => it.id));
                        setIssueModalOpen(true);
                      }}
                      style={styles.issueBtn}
                    >
                      <Text style={styles.issueBtnText}>
                        Item Missing / Damaged
                      </Text>
                    </Pressable>
                    <Pressable
                      disabled={handoverBusy}
                      onPress={() => setGateDropModalOpen(true)}
                      style={styles.gateDropBtn}
                    >
                      <Text style={styles.gateDropBtnText}>
                        Skip Check &amp; Leave at Gate
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            );
          })()}

        {/* Cancelled Banner */}
        {isCancelled && (
          <View style={styles.cancelledCard}>
            <View style={styles.row}>
              <XCircle size={20} color={COLORS.danger} />
              <Text style={styles.cancelledTitle}>
                {getCancelledTitle(order.cancel_stage)}
              </Text>
            </View>

            {order.status === "CANCELLED_FREE" ? (
              <Text style={styles.cancelledDesc}>
                {order.cancel_stage === "CUSTOMER_STAGE_1_PRE_PAY" ||
                order.cancel_stage === "PAYMENT_FAILED"
                  ? order.wallet_used_paise > 0
                    ? `Held refund credits of ${formatINR(order.wallet_used_paise)} have been released back to your available credits.`
                    : "No funds were deducted for this order."
                  : `100% refund of ${formatINR(order.total_paise)} has been credited instantly to your Food Direct Refund Credits. ₹0 charged to you and ₹0 driver travel penalty.`}
              </Text>
            ) : (
              <View style={styles.breakdownBox}>
                <Text style={styles.cancelledDesc}>
                  Cancelled after the restaurant accepted and began preparing
                  your order.
                </Text>
                <View style={styles.betweenRow}>
                  <Text style={styles.breakdownLabel}>
                    Restaurant food-prep protection
                  </Text>
                  <Text style={styles.breakdownValue}>
                    {formatINR(
                      lastCancelResult?.restaurant_food_retained_paise ??
                        order.food_subtotal_paise
                    )}
                  </Text>
                </View>
                {order.driver_id ? (
                  <View style={styles.betweenRow}>
                    <Text style={styles.breakdownLabel}>
                      Driver travel compensation
                    </Text>
                    <Text style={[styles.breakdownValue, { color: COLORS.warning }]}>
                      {formatINR(
                        lastCancelResult?.driver_travel_comp_paise ??
                          order.delivery_fee_paise
                      )}
                    </Text>
                  </View>
                ) : (
                  <View style={styles.betweenRow}>
                    <Text style={styles.breakdownLabel}>
                      Unused delivery fee refunded to credits
                    </Text>
                    <Text style={[styles.breakdownValue, { color: COLORS.accent }]}>
                      {formatINR(
                        lastCancelResult?.customer_refund_paise ??
                          order.delivery_fee_paise
                      )}
                    </Text>
                  </View>
                )}
              </View>
            )}
          </View>
        )}

        {/* 7-Step Live Progress Stepper */}
        {!isCancelled && (
          <View style={styles.card}>
            <View style={styles.betweenRow}>
              <Text style={styles.sectionTitle}>Live Order Progress</Text>
              {!isTerminal && (
                <View style={styles.livePill}>
                  <View style={styles.liveDot} />
                  <Text style={styles.livePillText}>LIVE</Text>
                </View>
              )}
            </View>

            <View style={styles.stepper}>
              {PROGRESS_STEPS.map((step, index) => {
                const isDone = index < stepProgress.completedCount;
                const isActive = index === stepProgress.activeIndex;
                const isLast = index === PROGRESS_STEPS.length - 1;

                return (
                  <View key={step.key} style={styles.stepRow}>
                    <View style={styles.stepRail}>
                      <View
                        style={[
                          styles.stepCircle,
                          isDone && styles.stepCircleDone,
                          isActive && styles.stepCircleActive,
                        ]}
                      >
                        {isDone ? (
                          <CheckCircle2 size={14} color={COLORS.white} />
                        ) : isActive ? (
                          <Clock size={12} color={COLORS.white} />
                        ) : (
                          <View style={styles.stepInnerDot} />
                        )}
                      </View>
                      {!isLast && (
                        <View
                          style={[
                            styles.stepLine,
                            isDone && styles.stepLineDone,
                          ]}
                        />
                      )}
                    </View>

                    <View style={styles.stepContent}>
                      <Text
                        style={[
                          styles.stepLabel,
                          (isDone || isActive) && styles.stepLabelActive,
                        ]}
                      >
                        {step.label}
                      </Text>
                      <Text style={styles.stepDesc}>{step.desc}</Text>
                    </View>
                  </View>
                );
              })}
            </View>
          </View>
        )}

        {/* Delivery Address */}
        <View style={styles.card}>
          <View style={styles.row}>
            <MapPin size={16} color={COLORS.accent} />
            <Text style={styles.sectionTitle}>Delivery Address</Text>
          </View>
          <Text style={styles.addressText}>{order.delivery_address}</Text>
        </View>

        {/* Items & Transparent Bill */}
        <View style={styles.card}>
          <View style={styles.row}>
            <ReceiptText size={16} color={COLORS.primary} />
            <Text style={styles.sectionTitle}>Order Summary</Text>
          </View>

          {items.map((item) => (
            <View key={item.id} style={styles.betweenRow}>
              <Text style={styles.itemText}>
                {item.qty} × {item.item_name_snapshot}
              </Text>
              <Text style={styles.itemPrice}>
                {formatINR(item.unit_price_paise * item.qty)}
              </Text>
            </View>
          ))}

          <View style={styles.divider} />

          <View style={styles.betweenRow}>
            <Text style={styles.billLabel}>Items Total</Text>
            <Text style={styles.billValue}>
              {formatINR(order.food_subtotal_paise)}
            </Text>
          </View>
          <View style={styles.betweenRow}>
            <Text style={styles.billLabel}>Delivery Fee</Text>
            <Text style={styles.billValue}>
              {formatINR(order.delivery_fee_paise)}
            </Text>
          </View>
          <View style={styles.betweenRow}>
            <Text style={styles.billLabel}>Platform Fee</Text>
            <Text style={styles.billValue}>
              {formatINR(order.platform_fee_paise)}
            </Text>
          </View>

          <View style={styles.divider} />

          <View style={styles.betweenRow}>
            <Text style={styles.totalLabel}>Grand Total</Text>
            <Text style={styles.totalValue}>{formatINR(order.total_paise)}</Text>
          </View>
          <Text style={styles.splitMeta}>
            All prices inclusive of applicable taxes.
          </Text>
          <Text style={styles.splitMeta}>
            Paid via Credits {formatINR(order.wallet_used_paise)} • UPI{" "}
            {formatINR(order.upi_paid_paise)}
          </Text>

          {order.status === "DELIVERED" && data.tax_invoice && (
            <Pressable
              style={({ pressed }) => [
                styles.invoiceBtn,
                pressed && styles.btnPressed,
              ]}
              onPress={() => setInvoiceModalOpen(true)}
            >
              <ReceiptText size={15} color={COLORS.accent} />
              <Text style={styles.invoiceBtnText}>View Tax Invoice</Text>
            </Pressable>
          )}
        </View>

        {/* Live 4-Step Refund Trackers */}
        {(data.refund_tickets ?? []).length > 0 ? (
          <View style={{ gap: 8 }}>
            {(data.refund_tickets ?? []).map((ticket) => (
              <RefundTrackerCard
                key={ticket.id}
                ticket={ticket}
                onUpdated={() => void loadOrder("silent")}
              />
            ))}
          </View>
        ) : null}

        {/* Prominent Help & Support Button */}
        <Pressable
          onPress={() => setHelpModalOpen(true)}
          style={styles.helpCta}
        >
          <Headphones size={16} color={COLORS.accent} />
          <Text style={styles.helpCtaText}>Help &amp; Support</Text>
        </Pressable>

        {/* Cancel Order CTA (visible ONLY when cancel_policy.can_cancel is true) */}
        {cancel_policy.can_cancel && (
          <View style={styles.cancelSection}>
            <Pressable
              style={({ pressed }) => [
                styles.cancelBtn,
                pressed && styles.btnPressed,
              ]}
              onPress={() => {
                setCancelError(null);
                setCancelModalOpen(true);
              }}
            >
              <XCircle size={16} color={COLORS.danger} />
              <Text style={styles.cancelBtnText}>Cancel Order</Text>
            </Pressable>
            <Text style={styles.cancelHint}>{cancel_policy.summary}</Text>
          </View>
        )}
      </ScrollView>

      {/* Transparent 2-Stage Cancellation Confirmation Modal */}
      <Modal
        visible={cancelModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!cancelling) setCancelModalOpen(false);
        }}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <View style={styles.betweenRow}>
              <Text style={styles.modalTitle}>Cancel Order?</Text>
              <View
                style={[
                  styles.badge,
                  cancel_policy.stage === "STAGE_1_FREE"
                    ? { backgroundColor: COLORS.accentSoft }
                    : { backgroundColor: COLORS.warningSoft },
                ]}
              >
                <Text
                  style={[
                    styles.badgeText,
                    cancel_policy.stage === "STAGE_1_FREE"
                      ? { color: COLORS.accent }
                      : { color: COLORS.warning },
                  ]}
                >
                  {cancel_policy.stage === "STAGE_1_FREE"
                    ? "FREE CANCELLATION"
                    : "POST-ACCEPT STAGE 2"}
                </Text>
              </View>
            </View>

            <Text style={styles.modalSummary}>{cancel_policy.summary}</Text>

            <View style={styles.policyBox}>
              {typeof cancel_policy.cancellation_fee_paise === "number" ? (
                <View style={styles.betweenRow}>
                  <Text style={styles.policyLabel}>Cancellation Fee</Text>
                  <Text style={[styles.policyValue, { color: COLORS.danger }]}>
                    {formatINR(cancel_policy.cancellation_fee_paise)}
                  </Text>
                </View>
              ) : null}
              <View style={styles.betweenRow}>
                <View style={styles.row}>
                  <ShieldCheck size={15} color={COLORS.accent} />
                  <Text style={styles.policyLabel}>Estimated Refund Credits</Text>
                </View>
                <Text style={[styles.policyValue, { color: COLORS.accent }]}>
                  {formatINR(cancel_policy.estimated_refund_paise)}
                </Text>
              </View>

              {cancel_policy.restaurant_food_retained_paise > 0 && (
                <View style={styles.betweenRow}>
                  <View style={styles.row}>
                    <Store size={15} color={COLORS.primary} />
                    <Text style={styles.policyLabel}>
                      Restaurant Food-Prep Protection
                    </Text>
                  </View>
                  <Text style={styles.policyValue}>
                    {formatINR(cancel_policy.restaurant_food_retained_paise)}
                  </Text>
                </View>
              )}

              {cancel_policy.driver_travel_comp_paise > 0 && (
                <View style={styles.betweenRow}>
                  <View style={styles.row}>
                    <Bike size={15} color={COLORS.warning} />
                    <Text style={styles.policyLabel}>
                      Driver Travel Compensation
                    </Text>
                  </View>
                  <Text style={[styles.policyValue, { color: COLORS.warning }]}>
                    {formatINR(cancel_policy.driver_travel_comp_paise)}
                  </Text>
                </View>
              )}
            </View>

            {cancel_policy.stage === "STAGE_2_PENALTY" && (
              <View style={styles.warningNote}>
                <AlertTriangle size={14} color={COLORS.warning} />
                <Text style={styles.warningNoteText}>
                  Food Direct protects small restaurants and riders from losses
                  after preparation begins.
                </Text>
              </View>
            )}

            {cancelError && (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>{cancelError}</Text>
              </View>
            )}

            <View style={styles.modalActions}>
              <Pressable
                style={[styles.keepBtn, cancelling && styles.btnDisabled]}
                disabled={cancelling}
                onPress={() => setCancelModalOpen(false)}
              >
                <Text style={styles.keepBtnText}>Keep Order</Text>
              </Pressable>
              <Pressable
                style={[styles.confirmCancelBtn, cancelling && styles.btnDisabled]}
                disabled={cancelling}
                onPress={() => {
                  void handleConfirmCancel();
                }}
              >
                {cancelling ? (
                  <ActivityIndicator size="small" color={COLORS.white} />
                ) : (
                  <Text style={styles.confirmCancelText}>Confirm Cancel</Text>
                )}
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Legal Section 9(5) Tax Invoice Modal (Full Scrollable) */}
      <Modal
        visible={invoiceModalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setInvoiceModalOpen(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, { maxHeight: "88%" }]}>
            <View style={styles.betweenRow}>
              <Text style={styles.modalTitle}>Tax Invoice (Sec 9(5) ECO)</Text>
              <Text style={styles.orderCode}>
                {data.tax_invoice?.invoice_number}
              </Text>
            </View>

            {data.tax_invoice && (
              <ScrollView
                showsVerticalScrollIndicator={false}
                contentContainerStyle={{ gap: 8 }}
              >
                <View style={styles.policyBox}>
                  <Text style={styles.restName}>
                    {data.tax_invoice.restaurant_name}
                  </Text>
                  <Text style={styles.mutedText}>
                    {data.tax_invoice.restaurant_area}
                  </Text>
                  <Text style={styles.mutedText}>
                    Issued:{" "}
                    {new Date(data.tax_invoice.issued_at).toLocaleString()}
                  </Text>
                  <Text style={styles.mutedText}>
                    Ship to: {data.tax_invoice.delivery_address}
                  </Text>
                  <View style={styles.divider} />
                  <Text style={styles.policyLabel}>
                    ECO: MUDUNURI PRASHANTH (Food Direct)
                  </Text>
                  <Text style={styles.mutedText}>
                    Udyam: UDYAM-AP-20-0125704 • POS: Andhra Pradesh (37)
                  </Text>
                  <Text style={styles.mutedText}>
                    GST Registration In Progress (Sec 9(5) ECO)
                  </Text>
                  <View style={styles.divider} />
                  {data.tax_invoice.items.map((item, idx) => (
                    <View
                      key={`${item.name}-${idx}`}
                      style={{ gap: 2, paddingVertical: 2 }}
                    >
                      <View style={styles.betweenRow}>
                        <Text style={[styles.billLabel, { flex: 1 }]}>
                          {item.qty}× {item.name}
                        </Text>
                        <Text style={styles.billValue}>
                          {formatINR(item.total_paise)}
                        </Text>
                      </View>
                      <Text style={styles.mutedText}>
                        SAC 996331 • Taxable {formatINR(item.taxable_paise)} •
                        GST 5% {formatINR(item.gst_paise)}
                      </Text>
                    </View>
                  ))}
                  <View style={{ gap: 2, paddingVertical: 2 }}>
                    <View style={styles.betweenRow}>
                      <Text style={styles.billLabel}>Delivery Service</Text>
                      <Text style={styles.billValue}>
                        {formatINR(data.tax_invoice.delivery.total_paise)}
                      </Text>
                    </View>
                    <Text style={styles.mutedText}>
                      SAC 996812 • Taxable{" "}
                      {formatINR(data.tax_invoice.delivery.taxable_paise)} • GST{" "}
                      {formatINR(data.tax_invoice.delivery.gst_paise)}
                    </Text>
                  </View>
                  {data.tax_invoice.platform_fee_paise > 0 ? (
                    <View style={{ gap: 2, paddingVertical: 2 }}>
                      <View style={styles.betweenRow}>
                        <Text style={styles.billLabel}>
                          Platform Convenience Fee
                        </Text>
                        <Text style={styles.billValue}>
                          {formatINR(data.tax_invoice.platform_fee_paise)}
                        </Text>
                      </View>
                      <Text style={styles.mutedText}>SAC 998599</Text>
                    </View>
                  ) : null}
                  <View style={styles.divider} />
                  <View style={styles.betweenRow}>
                    <Text style={styles.policyLabel}>Taxable Value</Text>
                    <Text style={styles.billValue}>
                      {formatINR(data.tax_invoice.total_taxable_paise)}
                    </Text>
                  </View>
                  <View style={styles.betweenRow}>
                    <Text style={styles.policyLabel}>CGST (2.5%)</Text>
                    <Text style={styles.billValue}>
                      {formatINR(data.tax_invoice.cgst_paise)}
                    </Text>
                  </View>
                  <View style={styles.betweenRow}>
                    <Text style={styles.policyLabel}>SGST (2.5%)</Text>
                    <Text style={styles.billValue}>
                      {formatINR(data.tax_invoice.sgst_paise)}
                    </Text>
                  </View>
                  <View style={styles.divider} />
                  <View style={styles.betweenRow}>
                    <Text style={styles.totalLabel}>Grand Total</Text>
                    <Text style={styles.totalValue}>
                      {formatINR(data.tax_invoice.grand_total_paise)}
                    </Text>
                  </View>
                  <Text style={styles.mutedText}>
                    {data.tax_invoice.section_9_5_note}
                  </Text>
                </View>
              </ScrollView>
            )}

            <Pressable
              style={styles.retryBtn}
              onPress={() => setInvoiceModalOpen(false)}
            >
              <Text style={styles.retryBtnText}>Close Invoice</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
      {/* Photo 1 Lightbox */}
      <Modal
        visible={packedPhotoOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setPackedPhotoOpen(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Packed Order + Printed Bill</Text>
            {order.pickup_bill_photo_url ? (
              <Image
                source={{ uri: order.pickup_bill_photo_url }}
                style={styles.lightboxImg}
                resizeMode="contain"
              />
            ) : null}
            <Text style={styles.mutedText}>
              Captured live by your delivery partner before sealing the order at{" "}
              {restaurant?.name ?? "the restaurant"}.
            </Text>
            <Pressable
              onPress={() => setPackedPhotoOpen(false)}
              style={styles.retryBtn}
            >
              <Text style={styles.retryBtnText}>Close</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* Path 2 Modal: Item Missing / Damaged */}
      <Modal
        visible={issueModalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setIssueModalOpen(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Item Missing / Damaged</Text>
            <Pressable
              onPress={() => setIssueAction("PARTIAL_REFUND")}
              style={[
                styles.choiceOption,
                issueAction === "PARTIAL_REFUND" && styles.choiceOptionActive,
              ]}
            >
              <Text style={styles.choiceOptionText}>
                (a) Keep available items &amp; refund missing/damaged item(s)
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setIssueAction("FULL_REJECT")}
              style={[
                styles.choiceOption,
                issueAction === "FULL_REJECT" && styles.choiceOptionDanger,
              ]}
            >
              <Text style={styles.choiceOptionText}>
                (b) Reject full order &amp; get Return OTP
              </Text>
            </Pressable>

            {issueAction === "PARTIAL_REFUND" ? (
              <View style={styles.gateItemList}>
                {items.map((it) => {
                  const selected = issueSelectedIds.includes(it.id);
                  return (
                    <Pressable
                      key={it.id}
                      onPress={() =>
                        setIssueSelectedIds((prev) =>
                          prev.includes(it.id)
                            ? prev.filter((x) => x !== it.id)
                            : [...prev, it.id]
                        )
                      }
                      style={styles.checkboxRow}
                    >
                      <View
                        style={[
                          styles.checkboxBox,
                          selected && styles.checkboxBoxChecked,
                        ]}
                      />
                      <Text style={styles.itemText}>
                        {it.qty} × {it.item_name_snapshot}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}

            <TextInput
              value={issueNotes}
              onChangeText={setIssueNotes}
              placeholder="Optional note..."
              placeholderTextColor={COLORS.textMuted}
              style={styles.issueNoteInput}
            />

            <View style={styles.modalActions}>
              <Pressable
                onPress={() => setIssueModalOpen(false)}
                style={styles.keepBtn}
              >
                <Text style={styles.keepBtnText}>Cancel</Text>
              </Pressable>
              <Pressable
                disabled={
                  handoverBusy ||
                  (issueAction === "PARTIAL_REFUND" &&
                    issueSelectedIds.length === 0)
                }
                onPress={() => {
                  void handleReportDoorstepIssue();
                }}
                style={[styles.confirmCancelBtn, handoverBusy && styles.btnDisabled]}
              >
                <Text style={styles.confirmCancelText}>
                  {handoverBusy ? "Sending..." : "Notify Rider"}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Path 3 Modal: Skip Check & Leave at Gate */}
      <Modal
        visible={gateDropModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setGateDropModalOpen(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Skip Check &amp; Leave at Gate?</Text>
            <Text style={styles.waiverWarn}>
              Missing-item and spillage refund claims will not apply after a
              gate drop.
            </Text>
            <Text style={styles.mutedText}>
              By confirming, the delivery OTP is waived and your rider may leave
              the sealed bag at your gate with a doorstep photo. You can still
              report verified food quality issues within 2 hours of delivery.
            </Text>
            <View style={styles.modalActions}>
              <Pressable
                onPress={() => setGateDropModalOpen(false)}
                style={styles.keepBtn}
              >
                <Text style={styles.keepBtnText}>Go Back</Text>
              </Pressable>
              <Pressable
                disabled={handoverBusy}
                onPress={() => {
                  void handleConfirmGateDrop();
                }}
                style={styles.confirmCancelBtn}
              >
                <Text style={styles.confirmCancelText}>
                  {handoverBusy ? "Saving..." : "Confirm Gate Drop"}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Help & Support Triage Modal */}
      <HelpSupportModal
        visible={helpModalOpen}
        orderId={order.id}
        orderCode={order.order_code}
        driverPhone={order.driver_phone ?? null}
        refundTickets={data.refund_tickets ?? []}
        onClose={() => setHelpModalOpen(false)}
        onOrderRefresh={() => void loadOrder("silent")}
        onOpenCancel={
          cancel_policy.can_cancel ? () => setCancelModalOpen(true) : undefined
        }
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
    paddingBottom: 32,
  },
  centerBox: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    padding: 24,
  },
  card: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    gap: 8,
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
    gap: 6,
    flexShrink: 1,
  },
  orderCode: {
    color: COLORS.primary,
    fontSize: 14,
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
    fontSize: 16,
    fontWeight: "700",
  },
  mutedText: {
    color: COLORS.textMuted,
    fontSize: 12,
  },
  timestamp: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
  arrivedAlertCard: {
    backgroundColor: COLORS.accentSoft,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: COLORS.accent,
    padding: 13,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  arrivedAlertIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: COLORS.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  arrivedAlertBody: {
    flex: 1,
    gap: 2,
  },
  arrivedAlertTitle: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: "800",
  },
  arrivedAlertText: {
    color: COLORS.accent,
    fontSize: 12,
    fontWeight: "700",
  },
  riderContactCard: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  riderLabel: {
    color: COLORS.textMuted,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.6,
  },
  riderName: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: "800",
  },
  callRiderBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: COLORS.primary,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  callRiderBtnText: {
    color: COLORS.white,
    fontSize: 12,
    fontWeight: "800",
  },
  otpCard: {
    backgroundColor: COLORS.primary,
    borderRadius: 16,
    padding: 18,
    alignItems: "center",
    gap: 8,
  },
  otpTitle: {
    color: COLORS.accentLight,
    fontSize: 13,
    fontWeight: "700",
  },
  otpDigits: {
    color: COLORS.white,
    fontSize: 38,
    fontWeight: "800",
    letterSpacing: 12,
    fontFamily: "monospace",
  },
  otpSubtitle: {
    color: "rgba(255,255,255,0.85)",
    fontSize: 12,
    textAlign: "center",
    lineHeight: 17,
  },
  cancelledCard: {
    backgroundColor: COLORS.dangerSoft,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.danger,
    padding: 14,
    gap: 8,
  },
  cancelledTitle: {
    color: COLORS.danger,
    fontSize: 14,
    fontWeight: "800",
    flexShrink: 1,
  },
  cancelledDesc: {
    color: COLORS.text,
    fontSize: 12,
    lineHeight: 18,
  },
  breakdownBox: {
    gap: 6,
  },
  breakdownLabel: {
    color: COLORS.textMuted,
    fontSize: 12,
  },
  breakdownValue: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "800",
  },
  sectionTitle: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: "700",
  },
  livePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: COLORS.accentSoft,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.accent,
  },
  livePillText: {
    color: COLORS.accent,
    fontSize: 10,
    fontWeight: "800",
  },
  stepper: {
    marginTop: 4,
  },
  stepRow: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 10,
  },
  stepRail: {
    alignItems: "center",
    width: 24,
  },
  stepCircle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: COLORS.surfaceSubtle,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: "center",
    justifyContent: "center",
  },
  stepCircleDone: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  stepCircleActive: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  stepInnerDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.inputBorder,
  },
  stepLine: {
    width: 2,
    flex: 1,
    minHeight: 16,
    backgroundColor: COLORS.border,
    marginVertical: 2,
  },
  stepLineDone: {
    backgroundColor: COLORS.accent,
  },
  stepContent: {
    flex: 1,
    paddingBottom: 12,
    gap: 2,
  },
  stepLabel: {
    color: COLORS.textMuted,
    fontSize: 13,
    fontWeight: "600",
  },
  stepLabelActive: {
    color: COLORS.primary,
    fontWeight: "800",
  },
  stepDesc: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
  addressText: {
    color: COLORS.text,
    fontSize: 13,
    lineHeight: 18,
  },
  itemText: {
    color: COLORS.text,
    fontSize: 13,
    flex: 1,
  },
  itemPrice: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "700",
  },
  divider: {
    height: 1,
    backgroundColor: COLORS.border,
    marginVertical: 2,
  },
  billLabel: {
    color: COLORS.textMuted,
    fontSize: 12,
  },
  billValue: {
    color: COLORS.text,
    fontSize: 12,
    fontWeight: "600",
  },
  totalLabel: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: "800",
  },
  totalValue: {
    color: COLORS.primary,
    fontSize: 16,
    fontWeight: "800",
  },
  splitMeta: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
  cancelSection: {
    gap: 6,
    marginTop: 4,
  },
  cancelBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: COLORS.white,
    borderWidth: 1.5,
    borderColor: COLORS.danger,
    borderRadius: 12,
    paddingVertical: 13,
  },
  cancelBtnText: {
    color: COLORS.danger,
    fontSize: 14,
    fontWeight: "700",
  },
  cancelHint: {
    color: COLORS.textMuted,
    fontSize: 11,
    textAlign: "center",
    lineHeight: 16,
    paddingHorizontal: 8,
  },
  btnPressed: {
    opacity: 0.75,
  },
  btnDisabled: {
    opacity: 0.55,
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
  retryBtn: {
    backgroundColor: COLORS.primary,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: "center",
  },
  retryBtnText: {
    color: COLORS.white,
    fontSize: 14,
    fontWeight: "700",
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.55)",
    justifyContent: "center",
    padding: 20,
  },
  modalCard: {
    backgroundColor: COLORS.white,
    borderRadius: 16,
    padding: 18,
    gap: 12,
  },
  modalTitle: {
    color: COLORS.primary,
    fontSize: 18,
    fontWeight: "800",
  },
  modalSummary: {
    color: COLORS.text,
    fontSize: 13,
    lineHeight: 19,
  },
  policyBox: {
    backgroundColor: COLORS.surfaceMuted,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
    gap: 10,
  },
  policyLabel: {
    color: COLORS.text,
    fontSize: 12,
    fontWeight: "600",
  },
  policyValue: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "800",
  },
  warningNote: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    backgroundColor: COLORS.warningSoft,
    borderRadius: 10,
    padding: 10,
  },
  warningNoteText: {
    color: COLORS.warning,
    fontSize: 11,
    lineHeight: 16,
    flex: 1,
  },
  modalActions: {
    flexDirection: "row",
    gap: 10,
    marginTop: 4,
  },
  keepBtn: {
    flex: 1,
    backgroundColor: COLORS.surfaceSubtle,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  keepBtnText: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: "700",
  },
  confirmCancelBtn: {
    flex: 1,
    backgroundColor: COLORS.danger,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  confirmCancelText: {
    color: COLORS.white,
    fontSize: 14,
    fontWeight: "700",
  },
  invoiceBtn: {
    marginTop: 6,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    backgroundColor: COLORS.accentSoft,
    borderWidth: 1,
    borderColor: COLORS.accent,
    borderRadius: 10,
    paddingVertical: 10,
  },
  invoiceBtnText: {
    color: COLORS.accent,
    fontSize: 13,
    fontWeight: "700",
  },
  packedPhotoCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: COLORS.accentSoft,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.accent,
    padding: 10,
  },
  packedPhotoThumb: { width: 52, height: 52, borderRadius: 10 },
  packedPhotoTitle: { color: COLORS.primary, fontSize: 13, fontWeight: "800" },
  packedPhotoSub: { color: COLORS.accent, fontSize: 11, fontWeight: "600" },
  gateCard: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 2,
    borderColor: COLORS.accent,
    padding: 14,
    gap: 10,
  },
  gateCount: {
    backgroundColor: COLORS.primary,
    color: COLORS.white,
    fontSize: 10,
    fontWeight: "800",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  handoverPreview: { width: "100%", height: 130, borderRadius: 10 },
  gateItemList: {
    backgroundColor: COLORS.surfaceMuted,
    borderRadius: 10,
    padding: 10,
    gap: 6,
  },
  checkboxRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.accent,
    backgroundColor: COLORS.white,
  },
  checkboxBox: {
    width: 18,
    height: 18,
    borderRadius: 4,
    borderWidth: 2,
    borderColor: COLORS.accent,
  },
  checkboxBoxChecked: { backgroundColor: COLORS.accent },
  checkboxLabel: {
    flex: 1,
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: "700",
  },
  maskedOtpWrap: {
    alignItems: "center",
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: COLORS.border,
  },
  maskedOtpLabel: { color: COLORS.textMuted, fontSize: 11, fontWeight: "700" },
  maskedOtpDots: {
    color: COLORS.primary,
    fontSize: 22,
    fontWeight: "800",
    letterSpacing: 6,
    marginVertical: 2,
  },
  maskedOtpHint: { color: COLORS.textMuted, fontSize: 10 },
  gateActions: { gap: 8 },
  issueBtn: {
    height: 40,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.danger,
    backgroundColor: COLORS.white,
    alignItems: "center",
    justifyContent: "center",
  },
  issueBtnText: { color: COLORS.danger, fontSize: 12, fontWeight: "800" },
  gateDropBtn: {
    height: 40,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceSubtle,
    alignItems: "center",
    justifyContent: "center",
  },
  gateDropBtnText: { color: COLORS.primary, fontSize: 12, fontWeight: "700" },
  gateInfoCard: {
    backgroundColor: COLORS.accentSoft,
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: COLORS.accent,
  },
  gateInfoText: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: "700",
    textAlign: "center",
  },
  disputeWaitCard: {
    backgroundColor: COLORS.dangerSoft,
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: COLORS.danger,
    alignItems: "center",
    gap: 4,
  },
  disputeWaitTitle: { color: COLORS.danger, fontSize: 13, fontWeight: "800" },
  disputeWaitSub: {
    color: COLORS.primary,
    fontSize: 11,
    textAlign: "center",
  },
  helpCta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  helpCtaText: { color: COLORS.accent, fontSize: 13, fontWeight: "800" },
  lightboxImg: { width: "100%", height: 320, borderRadius: 10 },
  foodReadyBadge: {
    alignSelf: "flex-start",
    backgroundColor: COLORS.successSoft,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "rgba(27,166,114,0.3)",
    marginBottom: 4,
  },
  foodReadyBadgeText: {
    color: COLORS.success,
    fontSize: 11,
    fontWeight: "800",
  },
  choiceOption: {
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  choiceOptionActive: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  choiceOptionDanger: {
    borderColor: COLORS.danger,
    backgroundColor: COLORS.dangerSoft,
  },
  choiceOptionText: { color: COLORS.primary, fontSize: 12, fontWeight: "700" },
  issueNoteInput: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    padding: 10,
    fontSize: 12,
    color: COLORS.primary,
  },
  waiverWarn: {
    color: COLORS.danger,
    fontSize: 12,
    fontWeight: "700",
    backgroundColor: COLORS.dangerSoft,
    padding: 10,
    borderRadius: 10,
  },
});
