import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "expo-router";
import {
  AlertTriangle,
  BadgePercent,
  Check,
  CheckCircle2,
  Clock,
  Crosshair,
  MapPin,
  MessageCircle,
  Minus,
  Plus,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  Trash2,
  Wallet,
  XCircle,
} from "lucide-react-native";
import {
  ActivityIndicator,
  Alert,
  AppState,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { z } from "zod";

import { DraggablePinMap } from "@/components/DraggablePinMap";
import { InAppPayuModal } from "@/components/InAppPayuModal";
import { WhatsAppVerifyModal } from "@/components/WhatsAppVerifyModal";
import { useActiveOrder } from "@/context/ActiveOrderContext";
import { useAuth } from "@/context/AuthContext";
import { PILOT_LOCATION_PRESETS, useCart } from "@/context/CartContext";
import { ApiError, apiGet, apiPost } from "@/lib/api";
import {
  isNullIsland,
  validateStructuredDeliveryAddress,
} from "@/lib/delivery-address";
import { formatINR } from "@/lib/money";
import { COLORS } from "@/lib/theme";

const quoteResponseSchema = z.object({
  quote: z.object({
    restaurant_id: z.string(),
    restaurant_name: z.string(),
    restaurant_area: z.string(),
    delivery_lat: z.number(),
    delivery_lng: z.number(),
    distance_meters: z.number(),
    estimated_mins: z.number(),
    food_subtotal_paise: z.number().int().positive(),
    delivery_fee_paise: z.number().int().nonnegative(),
    platform_fee_paise: z.number().int().nonnegative(),
    tip_paise: z.number().int().nonnegative().optional(),
    total_paise: z.number().int().positive(),
    items: z.array(
      z.object({
        menu_item_id: z.string(),
        name: z.string(),
        category: z.string(),
        is_veg: z.boolean(),
        qty: z.number().int().positive(),
        unit_price_paise: z.number().int().positive(),
        line_total_paise: z.number().int().positive(),
      })
    ),
  }),
});

const createOrderResponseSchema = z.object({
  order: z.object({
    id: z.string(),
    order_code: z.string(),
    status: z.string(),
    wallet_used_paise: z.number().int().nonnegative(),
    upi_paid_paise: z.number().int().nonnegative(),
    total_paise: z.number().int().positive(),
  }),
  payment: z.union([
    z.object({ required: z.literal(false) }),
    z.object({
      required: z.literal(true),
      mode: z.enum(["mock", "sandbox", "live"]),
      provider: z.enum(["razorpay", "payu", "instamojo", "cashfree"]).optional(),
      payment_session_id: z.string(),
      payment_url: z.string().nullable(),
      upi_payable_paise: z.number().int().positive(),
      razorpay_order_id: z.string().nullable().optional(),
      key_id: z.string().nullable().optional(),
    }),
  ]),
});

const pollOrderSchema = z.object({
  order: z.object({
    id: z.string(),
    status: z.string(),
  }),
});

const POST_ESCROW_STATUSES = new Set([
  "PAID_ESCROW",
  "CONFIRMED",
  "DRIVER_ASSIGNED",
  "DRIVER_AT_RESTAURANT",
  "QR_SCANNED_PAID",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
]);

type AuthoritativeQuote = z.infer<typeof quoteResponseSchema>["quote"];

interface PendingMockPayment {
  orderId: string;
  orderCode: string;
  upiPayablePaise: number;
  walletUsedPaise: number;
}

export default function CheckoutScreen() {
  const router = useRouter();
  const { user, wallet, refreshMe } = useAuth();
  const {
    restaurant,
    items,
    updateQty,
    clearCart,
    deliveryLocation,
    setDeliveryLocation,
    updateStructuredAddress,
    setPinCoordinates,
    useCurrentGpsLocation,
    gpsLoading,
  } = useCart();

  const [touchedFields, setTouchedFields] = useState<Record<string, boolean>>({});
  const [quickChips, setQuickChips] = useState<
    Array<{
      label: string;
      building_street: string;
      landmark: string;
      area_locality: string;
      city: string;
      pincode: string;
      lat: number;
      lng: number;
      distance_m: number | null;
    }>
  >([]);
  const [loadingChips, setLoadingChips] = useState(false);
  const [activeSuggestField, setActiveSuggestField] = useState<
    "building_street" | "landmark" | "area_locality" | null
  >(null);
  const [suggestItems, setSuggestItems] = useState<typeof quickChips>([]);
  const [loadingSuggest, setLoadingSuggest] = useState(false);
  const lastChipKeyRef = useRef("");

  const addressValidation = useMemo(
    () =>
      validateStructuredDeliveryAddress({
        house_flat_no: deliveryLocation.house_flat_no,
        building_street: deliveryLocation.building_street,
        landmark: deliveryLocation.landmark,
        area_locality: deliveryLocation.area_locality,
        city: deliveryLocation.city,
        pincode: deliveryLocation.pincode,
        delivery_lat: deliveryLocation.lat,
        delivery_lng: deliveryLocation.lng,
        delivery_accuracy_m: deliveryLocation.accuracy_m,
        location_source: deliveryLocation.location_source,
        pin_mismatch_confirmed: false,
      }),
    [deliveryLocation]
  );

  // Fetch nearby quick chips whenever pin coordinates change (~11m rounding)
  useEffect(() => {
    if (isNullIsland(deliveryLocation.lat, deliveryLocation.lng)) {
      setQuickChips([]);
      return;
    }
    const coordKey = `${deliveryLocation.lat.toFixed(4)},${deliveryLocation.lng.toFixed(4)}`;
    if (lastChipKeyRef.current === coordKey) return;
    lastChipKeyRef.current = coordKey;

    let cancelled = false;
    setLoadingChips(true);
    void apiGet<{ suggestions?: typeof quickChips }>(
      `/api/geocode/suggest?lat=${encodeURIComponent(String(deliveryLocation.lat))}&lng=${encodeURIComponent(String(deliveryLocation.lng))}`
    )
      .then((res) => {
        if (!cancelled) {
          setQuickChips(Array.isArray(res.suggestions) ? res.suggestions : []);
        }
      })
      .catch(() => {
        if (!cancelled) setQuickChips([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingChips(false);
      });

    return () => {
      cancelled = true;
    };
  }, [deliveryLocation.lat, deliveryLocation.lng]);

  // Debounced location-biased autocomplete while typing (min 3 chars)
  useEffect(() => {
    if (
      !activeSuggestField ||
      isNullIsland(deliveryLocation.lat, deliveryLocation.lng)
    ) {
      setSuggestItems([]);
      return;
    }
    const q = deliveryLocation[activeSuggestField].trim();
    if (q.length < 3) {
      setSuggestItems([]);
      setLoadingSuggest(false);
      return;
    }

    let cancelled = false;
    setLoadingSuggest(true);
    const timer = setTimeout(() => {
      void apiGet<{ suggestions?: typeof quickChips }>(
        `/api/geocode/suggest?lat=${encodeURIComponent(String(deliveryLocation.lat))}&lng=${encodeURIComponent(String(deliveryLocation.lng))}&field=${encodeURIComponent(activeSuggestField)}&q=${encodeURIComponent(q)}`
      )
        .then((res) => {
          if (!cancelled) {
            setSuggestItems(Array.isArray(res.suggestions) ? res.suggestions : []);
          }
        })
        .catch(() => {
          if (!cancelled) setSuggestItems([]);
        })
        .finally(() => {
          if (!cancelled) setLoadingSuggest(false);
        });
    }, 420);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    activeSuggestField,
    deliveryLocation.lat,
    deliveryLocation.lng,
    deliveryLocation.building_street,
    deliveryLocation.landmark,
    deliveryLocation.area_locality,
  ]);

  const applySuggestion = (
    item: (typeof quickChips)[number],
    targetField: "building_street" | "landmark" | "area_locality" | "chip"
  ) => {
    const isBareCity = (v: string | undefined) => {
      const c = (v ?? "").trim().toLowerCase();
      return !c || c === "vijayawada" || c === (item.city ?? "").trim().toLowerCase();
    };
    const safeStreet = isBareCity(item.building_street) ? "" : item.building_street;
    const safeLandmark = isBareCity(item.landmark) ? "" : item.landmark;
    const patch: Record<string, string> = {};
    if (targetField === "building_street") {
      if (safeStreet) patch.building_street = safeStreet;
    } else if (targetField === "landmark") {
      patch.landmark = safeLandmark || safeStreet || item.label;
    } else if (targetField === "area_locality") {
      patch.area_locality = item.area_locality || item.label;
    } else {
      if (!deliveryLocation.building_street.trim() && safeStreet) {
        patch.building_street = safeStreet;
      } else if (!deliveryLocation.landmark.trim() && safeLandmark) {
        patch.landmark = safeLandmark;
      }
    }
    // Only fill other fields if currently empty — never overwrite user input
    if (!deliveryLocation.area_locality.trim() && item.area_locality) {
      patch.area_locality = item.area_locality;
    }
    if (!deliveryLocation.city.trim() && item.city) {
      patch.city = item.city;
    }
    if (!deliveryLocation.pincode.trim() && item.pincode) {
      patch.pincode = item.pincode;
    }
    updateStructuredAddress(patch);
    setActiveSuggestField(null);
    setSuggestItems([]);
  };

  const isAddressBlocked =
    !addressValidation.valid ||
    isNullIsland(deliveryLocation.lat, deliveryLocation.lng);

  const [quote, setQuote] = useState<AuthoritativeQuote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [useWallet, setUseWallet] = useState(true);
  const [tipPaise, setTipPaise] = useState(0);
  const [customTipOpen, setCustomTipOpen] = useState(false);
  const [customTipRupees, setCustomTipRupees] = useState("");
  const { refreshActiveOrder } = useActiveOrder();

  const [submitting, setSubmitting] = useState(false);
  const [mockPayment, setMockPayment] = useState<PendingMockPayment | null>(null);
  const [mockBusy, setMockBusy] = useState(false);
  const [pollingOrderId, setPollingOrderId] = useState<string | null>(null);
  const [checkingPayment, setCheckingPayment] = useState(false);
  const [inAppPaySession, setInAppPaySession] = useState<{
    orderId: string;
    paymentUrl: string;
  } | null>(null);
  const [orderingHours, setOrderingHours] = useState<{
    ordering_open: boolean;
    reason: string | null;
  } | null>(null);
  const [phoneVerifyOpen, setPhoneVerifyOpen] = useState(false);

  useEffect(() => {
    void apiGet<{ ordering_open: boolean; reason: string | null }>(
      "/api/settings/ordering-hours"
    )
      .then((res) => setOrderingHours(res))
      .catch(() => undefined);
  }, []);

  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const verifyInFlightRef = useRef(false);

  useEffect(() => {
    return () => {
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
      }
    };
  }, []);

  const fetchQuote = useCallback(async () => {
    if (!restaurant || items.length === 0) {
      setQuote(null);
      setQuoteError(null);
      return;
    }

    setQuoting(true);
    setQuoteError(null);
    try {
      const response = await apiPost(
        "/api/orders/quote",
        {
          restaurant_id: restaurant.id,
          items: items.map((i) => ({
            menu_item_id: i.menu_item_id,
            qty: i.qty,
          })),
          delivery_lat: deliveryLocation.lat,
          delivery_lng: deliveryLocation.lng,
          tip_paise: tipPaise,
        },
        { schema: quoteResponseSchema }
      );
      setQuote(response.quote);
    } catch (err) {
      setQuote(null);
      setQuoteError(
        err instanceof Error
          ? err.message
          : "Could not calculate server-verified quote."
      );
    } finally {
      setQuoting(false);
    }
  }, [deliveryLocation.lat, deliveryLocation.lng, items, restaurant, tipPaise]);

  useEffect(() => {
    void fetchQuote();
  }, [fetchQuote]);

  const availableWalletPaise = wallet.cached_balance_paise;
  const effectiveUseWallet = useWallet && availableWalletPaise > 0;
  const walletAppliedPaise =
    quote && effectiveUseWallet
      ? Math.min(availableWalletPaise, quote.total_paise)
      : 0;
  const remainingUpiPaise = quote ? quote.total_paise - walletAppliedPaise : 0;

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    setPollingOrderId(null);
    setCheckingPayment(false);
  }, []);

  const verifyAndSyncOrderPayment = useCallback(
    async (orderId: string, opts?: { manual?: boolean }) => {
      if (verifyInFlightRef.current) return false;
      verifyInFlightRef.current = true;
      if (opts?.manual) setCheckingPayment(true);
      try {
        let status = "";
        let paid = false;
        try {
          const verifyRes = await apiPost<{
            order_id: string;
            status: string;
            paid: boolean;
          }>(`/api/orders/${encodeURIComponent(orderId)}/verify-payment`, {});
          status = verifyRes.status;
          paid = Boolean(verifyRes.paid);
        } catch {
          const statusRes = await apiGet(
            `/api/orders/${encodeURIComponent(orderId)}`,
            { schema: pollOrderSchema }
          );
          status = statusRes.order.status;
          paid = POST_ESCROW_STATUSES.has(status);
        }

        if (paid || POST_ESCROW_STATUSES.has(status)) {
          stopPolling();
          clearCart();
          await refreshMe().catch(() => undefined);
          router.replace("/(customer)/orders");
          return true;
        }
        if (status === "CANCELLED_FREE") {
          stopPolling();
          await refreshMe().catch(() => undefined);
          Alert.alert(
            "Payment Failed",
            "Your held Food Direct credits (if any) have been released."
          );
          return true;
        }
        return false;
      } catch {
        return false;
      } finally {
        verifyInFlightRef.current = false;
        if (opts?.manual) setCheckingPayment(false);
      }
    },
    [clearCart, refreshMe, router, stopPolling]
  );

  const startPollingOrder = useCallback(
    (orderId: string) => {
      stopPolling();
      setPollingOrderId(orderId);
      let attempts = 0;

      pollTimerRef.current = setInterval(() => {
        attempts += 1;
        void (async () => {
          const done = await verifyAndSyncOrderPayment(orderId);
          if (!done && attempts >= 60) {
            stopPolling();
          }
        })();
      }, 3000);
    },
    [stopPolling, verifyAndSyncOrderPayment]
  );

  useEffect(() => {
    if (!pollingOrderId) return;
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        void verifyAndSyncOrderPayment(pollingOrderId);
      }
    });
    return () => {
      subscription.remove();
    };
  }, [pollingOrderId, verifyAndSyncOrderPayment]);

  const handlePayAndPlaceOrder = async () => {
    if (!restaurant || !quote || submitting || quoting) {
      return;
    }

    if (user && !user.phone_verified) {
      setPhoneVerifyOpen(true);
      return;
    }

    if (!addressValidation.valid) {
      setTouchedFields({
        house_flat_no: true,
        building_street: true,
        landmark: true,
        area_locality: true,
        city: true,
        pincode: true,
      });
      Alert.alert("Complete Delivery Address", addressValidation.message);
      return;
    }

    setSubmitting(true);
    try {
      const clientIdempotencyKey = `ord_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      const walletOnly = effectiveUseWallet && remainingUpiPaise === 0;
      const res = await apiPost(
        "/api/orders/create",
        {
          restaurant_id: restaurant.id,
          items: items.map((i) => ({
            menu_item_id: i.menu_item_id,
            qty: i.qty,
          })),
          delivery_address: addressValidation.formattedAddress,
          delivery_lat: deliveryLocation.lat,
          delivery_lng: deliveryLocation.lng,
          house_flat_no: deliveryLocation.house_flat_no.trim(),
          building_street: deliveryLocation.building_street.trim(),
          landmark: deliveryLocation.landmark.trim(),
          area_locality: deliveryLocation.area_locality.trim(),
          city: deliveryLocation.city.trim(),
          pincode: deliveryLocation.pincode.trim(),
          delivery_accuracy_m: deliveryLocation.accuracy_m,
          location_source: deliveryLocation.location_source,
          pin_mismatch_confirmed: deliveryLocation.pin_mismatch_confirmed,
          use_wallet: effectiveUseWallet,
          wallet_only: walletOnly,
          tip_paise: tipPaise,
          client_idempotency_key: clientIdempotencyKey,
        },
        { schema: createOrderResponseSchema }
      );

      await Promise.all([
        refreshMe().catch(() => undefined),
        refreshActiveOrder().catch(() => undefined),
      ]);

      if (!res.payment.required) {
        clearCart();
        router.replace("/(customer)/orders");
        return;
      }

      if (res.payment.mode === "mock") {
        setMockPayment({
          orderId: res.order.id,
          orderCode: res.order.order_code,
          upiPayablePaise: res.payment.upi_payable_paise,
          walletUsedPaise: res.order.wallet_used_paise,
        });
        return;
      }

      const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL?.replace(/\/+$/, "");
      const launchUrl =
        res.payment.payment_url ||
        (res.payment.provider === "payu" && res.payment.payment_session_id && apiBase
          ? `${apiBase}/pay/payu/${encodeURIComponent(res.payment.payment_session_id)}`
          : res.payment.razorpay_order_id && apiBase
            ? `${apiBase}/pay/razorpay/${encodeURIComponent(res.payment.razorpay_order_id)}`
            : null);

      if (launchUrl) {
        setInAppPaySession({ orderId: res.order.id, paymentUrl: launchUrl });
      } else {
        // Cancel abandoned CREATED order to release any held refund credits immediately
        await apiPost(`/api/orders/${encodeURIComponent(res.order.id)}/cancel`, {
          reason: "payment_window_unavailable",
        }).catch(() => undefined);
        await refreshMe().catch(() => undefined);
        Alert.alert(
          "Payment Unavailable",
          "Could not launch the payment page. Any held credits have been released."
        );
      }
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.status === 403 &&
        err.code === "PHONE_VERIFICATION_REQUIRED"
      ) {
        setPhoneVerifyOpen(true);
        return;
      }
      if (
        err instanceof ApiError &&
        (err.code === "ITEM_UNAVAILABLE" || err.code === "RESTAURANT_CLOSED")
      ) {
        Alert.alert(
          "Menu Updated",
          err.message || "Some items in your cart are no longer available. Please review your menu."
        );
        return;
      }
      Alert.alert(
        "Could not place order",
        err instanceof Error ? err.message : "Please try again."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleMockOutcome = async (outcome: "SUCCESS" | "FAILED") => {
    if (!mockPayment || mockBusy) return;
    setMockBusy(true);
    try {
      await apiPost("/api/payments/mock-complete", {
        order_id: mockPayment.orderId,
        outcome,
      });

      await Promise.all([
        refreshMe().catch(() => undefined),
        refreshActiveOrder().catch(() => undefined),
      ]);

      if (outcome === "SUCCESS") {
        setMockPayment(null);
        clearCart();
        router.replace("/(customer)/orders");
      } else {
        setMockPayment(null);
        Alert.alert(
          "Mock UPI Payment Failed",
          mockPayment.walletUsedPaise > 0
            ? `Order cancelled. Held Food Direct credits (${formatINR(mockPayment.walletUsedPaise)}) were released back to your balance.`
            : "Order cancelled cleanly. You can retry placing your order."
        );
      }
    } catch (err) {
      Alert.alert(
        "Webhook Error",
        err instanceof Error ? err.message : "Failed to complete mock payment."
      );
    } finally {
      setMockBusy(false);
    }
  };

  if (!restaurant || items.length === 0) {
    return (
      <SafeAreaView style={styles.emptyState} edges={["left", "right", "bottom"]}>
        <ShoppingBag size={36} color={COLORS.textMuted} />
        <Text style={styles.emptyTitle}>Your cart is empty</Text>
        <Text style={styles.mutedText}>
          Add dishes from a verified Vijayawada kitchen to view your transparent
          server-side quote.
        </Text>
        <Pressable
          onPress={() => router.replace("/(customer)")}
          style={styles.browseBtn}
        >
          <Text style={styles.browseBtnText}>Browse Kitchens</Text>
        </Pressable>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right", "bottom"]}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        keyboardVerticalOffset={Platform.OS === "ios" ? 88 : 24}
      >
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {/* Restaurant Summary */}
        <View style={styles.card}>
          <View style={styles.betweenRow}>
            <View style={styles.flex}>
              <Text style={styles.restName}>{restaurant.name}</Text>
              <Text style={styles.mutedSmall}>{restaurant.area}, Vijayawada</Text>
            </View>
            <Pressable
              onPress={() =>
                Alert.alert("Clear cart?", "Remove all items from your cart?", [
                  { text: "Cancel", style: "cancel" },
                  { text: "Clear", style: "destructive", onPress: clearCart },
                ])
              }
              style={styles.clearBtn}
            >
              <Trash2 size={15} color={COLORS.danger} />
            </Pressable>
          </View>
        </View>

        {/* Delivery Location, Draggable Pin & Strict Doorstep Form */}
        <View style={styles.card}>
          <View style={styles.betweenRow}>
            <View style={styles.row}>
              <MapPin size={17} color={COLORS.accent} />
              <Text style={styles.sectionTitle}>Exact Doorstep Address</Text>
            </View>
            <Pressable
              disabled={gpsLoading}
              onPress={() => {
                void useCurrentGpsLocation();
              }}
              style={styles.gpsInlineBtn}
            >
              {gpsLoading ? (
                <ActivityIndicator size="small" color={COLORS.white} />
              ) : (
                <>
                  <Crosshair size={13} color={COLORS.white} />
                  <Text style={styles.gpsInlineText}>Use GPS</Text>
                </>
              )}
            </Pressable>
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.presetChips}
          >
            {PILOT_LOCATION_PRESETS.map((preset) => {
              const active = deliveryLocation.label === preset.label;
              return (
                <Pressable
                  key={preset.label}
                  onPress={() => setDeliveryLocation(preset)}
                  style={[styles.chip, active && styles.chipActive]}
                >
                  <Text
                    style={[styles.chipText, active && styles.chipTextActive]}
                  >
                    {preset.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          <DraggablePinMap
            lat={deliveryLocation.lat}
            lng={deliveryLocation.lng}
            accuracyM={deliveryLocation.accuracy_m}
            locationSource={deliveryLocation.location_source}
            onPinChange={(lat, lng) => {
              void setPinCoordinates(lat, lng, "MAP_PIN", null);
            }}
          />

          {/* Nearby Quick Chips after GPS / Pin Capture */}
          {(loadingChips || quickChips.length > 0) && (
            <View style={{ gap: 6 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <MapPin size={13} color={COLORS.accent} />
                <Text style={{ fontSize: 11, fontWeight: "700", color: COLORS.textMuted }}>
                  Nearby suggestions (tap to fill)
                </Text>
                {loadingChips ? (
                  <ActivityIndicator size="small" color={COLORS.accent} />
                ) : null}
              </View>
              {quickChips.length > 0 ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {quickChips.map((chip, idx) => (
                    <Pressable
                      key={`${chip.label}-${idx}`}
                      onPress={() => applySuggestion(chip, "chip")}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 5,
                        borderRadius: 999,
                        backgroundColor: COLORS.surfaceSubtle,
                        borderWidth: 1,
                        borderColor: COLORS.border,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 11,
                          fontWeight: "700",
                          color: COLORS.text,
                        }}
                        numberOfLines={1}
                      >
                        {chip.building_street || chip.landmark || chip.label}
                        {typeof chip.distance_m === "number" && chip.distance_m > 0
                          ? ` • ${chip.distance_m < 1000 ? `${chip.distance_m}m` : `${(chip.distance_m / 1000).toFixed(1)}km`}`
                          : ""}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              ) : null}
            </View>
          )}

          {(
            [
              {
                key: "house_flat_no",
                label: "House / Flat / Door No.",
                placeholder: "Flat 302 / H.No 12-4",
                keyboardType: "default" as const,
                maxLength: 120,
                suggest: false,
              },
              {
                key: "building_street",
                label: "Building / Apartment / Street *",
                placeholder: "Apartment name, street or lane",
                keyboardType: "default" as const,
                maxLength: 200,
                suggest: true,
              },
              {
                key: "landmark",
                label: "Nearby Landmark (Optional)",
                placeholder: "Opposite / near shop, temple, or junction",
                keyboardType: "default" as const,
                maxLength: 200,
                suggest: true,
              },
              {
                key: "area_locality",
                label: "Area / Locality (Optional)",
                placeholder: "Colony or neighbourhood",
                keyboardType: "default" as const,
                maxLength: 120,
                suggest: true,
              },
              {
                key: "city",
                label: "City (Optional)",
                placeholder: "Vijayawada",
                keyboardType: "default" as const,
                maxLength: 80,
                suggest: false,
              },
              {
                key: "pincode",
                label: "PIN Code (Optional)",
                placeholder: "e.g. 520010",
                keyboardType: "number-pad" as const,
                maxLength: 12,
                suggest: false,
              },
            ] as const
          ).map((field) => {
            const val = deliveryLocation[field.key];
            const isSuggestActive =
              field.suggest && activeSuggestField === field.key;
            const showBasicErr =
              !addressValidation.valid &&
              (touchedFields.house_flat_no || touchedFields.building_street) &&
              (field.key === "house_flat_no" || field.key === "building_street") &&
              !deliveryLocation.house_flat_no.trim() &&
              !deliveryLocation.building_street.trim();

            return (
              <View key={field.key} style={styles.inputGroup}>
                <Text style={styles.inputLabel}>{field.label}</Text>
                <TextInput
                  value={val}
                  onFocus={() => {
                    if (field.suggest) {
                      setActiveSuggestField(
                        field.key as
                          | "building_street"
                          | "landmark"
                          | "area_locality"
                      );
                    }
                  }}
                  onChangeText={(text) => {
                    setTouchedFields((prev) => ({ ...prev, [field.key]: true }));
                    updateStructuredAddress({ [field.key]: text });
                    if (field.suggest) {
                      setActiveSuggestField(
                        field.key as
                          | "building_street"
                          | "landmark"
                          | "area_locality"
                      );
                    }
                  }}
                  onBlur={() =>
                    setTouchedFields((prev) => ({ ...prev, [field.key]: true }))
                  }
                  placeholder={field.placeholder}
                  placeholderTextColor={COLORS.textMuted}
                  keyboardType={field.keyboardType}
                  maxLength={field.maxLength}
                  style={styles.fieldInput}
                />
                {isSuggestActive && (loadingSuggest || suggestItems.length > 0) ? (
                  <View
                    style={{
                      marginTop: 4,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: COLORS.border,
                      backgroundColor: COLORS.white,
                      overflow: "hidden",
                    }}
                  >
                    {loadingSuggest && suggestItems.length === 0 ? (
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 8,
                          padding: 10,
                        }}
                      >
                        <ActivityIndicator size="small" color={COLORS.accent} />
                        <Text style={{ fontSize: 11, color: COLORS.textMuted }}>
                          Finding nearby places...
                        </Text>
                      </View>
                    ) : (
                      suggestItems.map((item, idx) => (
                        <Pressable
                          key={`${item.label}-${idx}`}
                          onPress={() =>
                            applySuggestion(
                              item,
                              field.key as
                                | "building_street"
                                | "landmark"
                                | "area_locality"
                            )
                          }
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            paddingHorizontal: 10,
                            paddingVertical: 9,
                            borderTopWidth: idx > 0 ? 1 : 0,
                            borderTopColor: COLORS.border,
                          }}
                        >
                          <Text
                            style={{
                              flex: 1,
                              fontSize: 12,
                              fontWeight: "600",
                              color: COLORS.text,
                            }}
                            numberOfLines={2}
                          >
                            {item.label}
                          </Text>
                          {typeof item.distance_m === "number" &&
                          item.distance_m > 0 ? (
                            <Text
                              style={{
                                fontSize: 10,
                                fontWeight: "800",
                                color: COLORS.accent,
                              }}
                            >
                              {item.distance_m < 1000
                                ? `${item.distance_m}m`
                                : `${(item.distance_m / 1000).toFixed(1)}km`}
                            </Text>
                          ) : null}
                        </Pressable>
                      ))
                    )}
                  </View>
                ) : null}
                {showBasicErr ? (
                  <Text style={styles.fieldErrorText}>
                    Enter your flat/house number or building/street name so your rider can find you.
                  </Text>
                ) : null}
              </View>
            );
          })}

          <View style={styles.verifyOkBox}>
            <CheckCircle2 size={14} color="#0F8A65" />
            <Text style={styles.verifyOkText}>
              Suggestions are optional — you can type your exact building/flat details manually.
            </Text>
          </View>
        </View>

        {/* Itemized Cart */}
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Order Items</Text>
          {items.map((item) => (
            <View key={item.menu_item_id} style={styles.cartItemRow}>
              <View style={styles.flex}>
                <Text style={styles.itemName}>{item.name}</Text>
                <Text style={styles.mutedSmall}>
                  {formatINR(item.dine_in_price_paise)} each
                </Text>
              </View>

              <View style={styles.stepper}>
                <Pressable
                  onPress={() => updateQty(item.menu_item_id, item.qty - 1)}
                  style={styles.stepperBtn}
                >
                  <Minus size={13} color={COLORS.primary} />
                </Pressable>
                <Text style={styles.stepperQty}>{item.qty}</Text>
                <Pressable
                  onPress={() => updateQty(item.menu_item_id, item.qty + 1)}
                  style={styles.stepperBtn}
                >
                  <Plus size={13} color={COLORS.primary} />
                </Pressable>
              </View>

              <Text style={styles.lineTotal}>
                {formatINR(item.dine_in_price_paise * item.qty)}
              </Text>
            </View>
          ))}
        </View>

        {/* Apply Food Direct Wallet Toggle */}
        <View style={styles.card}>
          <View style={styles.betweenRow}>
            <View style={[styles.row, styles.flex]}>
              <View style={styles.walletIconBox}>
                <Wallet size={17} color={COLORS.accent} />
              </View>
              <View style={styles.flex}>
                <Text style={styles.sectionTitle}>
                  Apply Refund Credits
                </Text>
                <Text style={styles.mutedSmall}>
                  Available: {formatINR(availableWalletPaise)}
                </Text>
              </View>
            </View>
            <Switch
              value={effectiveUseWallet}
              onValueChange={setUseWallet}
              disabled={availableWalletPaise === 0}
              trackColor={{ false: COLORS.inputBorder, true: COLORS.accent }}
              thumbColor={COLORS.white}
            />
          </View>
        </View>

        {/* Transparent Pricing Breakdown */}
        <View style={styles.card}>
          <View style={styles.betweenRow}>
            <View style={styles.row}>
              <BadgePercent size={17} color={COLORS.accent} />
              <Text style={styles.sectionTitle}>Server-Verified Quote</Text>
            </View>
            <Pressable
              onPress={() => {
                void fetchQuote();
              }}
              style={styles.refreshBtn}
            >
              <RefreshCw size={13} color={COLORS.primary} />
              <Text style={styles.refreshText}>Refresh</Text>
            </Pressable>
          </View>

          {quoting ? (
            <View style={styles.quoteLoading}>
              <ActivityIndicator size="small" color={COLORS.accent} />
              <Text style={styles.mutedSmall}>
                Verifying dine-in prices &amp; distance on server...
              </Text>
            </View>
          ) : quoteError ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{quoteError}</Text>
            </View>
          ) : quote ? (
            <View style={styles.breakdown}>
              <View style={styles.betweenRow}>
                <Text style={styles.breakdownLabel}>Items Total</Text>
                <Text style={styles.breakdownValue}>
                  {formatINR(quote.food_subtotal_paise)}
                </Text>
              </View>
              <View style={styles.betweenRow}>
                <Text style={styles.breakdownLabel}>Delivery Fee</Text>
                <Text style={styles.breakdownValue}>
                  {formatINR(quote.delivery_fee_paise)}
                </Text>
              </View>
              <View style={styles.betweenRow}>
                <Text style={styles.breakdownLabel}>Platform Fee</Text>
                <Text style={styles.breakdownValue}>
                  {formatINR(quote.platform_fee_paise)}
                </Text>
              </View>

              <View style={styles.tipSection}>
                <View style={styles.betweenRow}>
                  <Text style={styles.tipTitle}>
                    Delivery Partner Tip (100% goes to rider)
                  </Text>
                  {tipPaise > 0 && (
                    <Text style={styles.tipAmountText}>
                      {formatINR(tipPaise)}
                    </Text>
                  )}
                </View>
                <View style={styles.tipChipRow}>
                  {[0, 1000, 2000, 3000, 5000].map((preset) => {
                    const active = !customTipOpen && tipPaise === preset;
                    return (
                      <Pressable
                        key={preset}
                        onPress={() => {
                          setCustomTipOpen(false);
                          setCustomTipRupees("");
                          setTipPaise(preset);
                        }}
                        style={[
                          styles.tipChip,
                          active && styles.tipChipActive,
                        ]}
                      >
                        <Text
                          style={[
                            styles.tipChipText,
                            active && styles.tipChipTextActive,
                          ]}
                        >
                          {preset === 0 ? "No tip" : `₹${preset / 100}`}
                        </Text>
                      </Pressable>
                    );
                  })}
                  <Pressable
                    onPress={() => setCustomTipOpen(true)}
                    style={[
                      styles.tipChip,
                      customTipOpen && styles.tipChipActive,
                    ]}
                  >
                    <Text
                      style={[
                        styles.tipChipText,
                        customTipOpen && styles.tipChipTextActive,
                      ]}
                    >
                      Custom
                    </Text>
                  </Pressable>
                </View>
                {customTipOpen && (
                  <View style={styles.customTipRow}>
                    <TextInput
                      value={customTipRupees}
                      onChangeText={(raw) => {
                        setCustomTipRupees(raw);
                        const n = Number(raw);
                        if (!raw.trim()) {
                          setTipPaise(0);
                        } else if (
                          Number.isInteger(n) &&
                          n >= 1 &&
                          n <= 500
                        ) {
                          setTipPaise(n * 100);
                        }
                      }}
                      placeholder="₹1 – ₹500"
                      placeholderTextColor={COLORS.textMuted}
                      keyboardType="number-pad"
                      style={styles.customTipInput}
                    />
                    <Text style={styles.customTipHint}>
                      0% cut • No extra GST
                    </Text>
                  </View>
                )}
              </View>

              <View style={styles.divider} />

              <View style={styles.betweenRow}>
                <Text style={styles.grandTotalLabel}>Grand Total</Text>
                <Text style={styles.grandTotalValue}>
                  {formatINR(quote.total_paise)}
                </Text>
              </View>

              <Text style={styles.taxFootnote}>
                All prices inclusive of applicable taxes.
              </Text>

              {effectiveUseWallet && walletAppliedPaise > 0 && (
                <>
                  <View style={styles.betweenRow}>
                    <Text style={styles.walletAppliedLabel}>
                      Credits Applied
                    </Text>
                    <Text style={styles.walletAppliedValue}>
                      -{formatINR(walletAppliedPaise)}
                    </Text>
                  </View>
                  <View style={styles.betweenRow}>
                    <Text style={styles.upiPayableLabel}>
                      Remaining UPI Payable
                    </Text>
                    <Text style={styles.upiPayableValue}>
                      {formatINR(remainingUpiPaise)}
                    </Text>
                  </View>
                </>
              )}

              <View style={styles.etaRow}>
                <Clock size={13} color={COLORS.accent} />
                <Text style={styles.etaText}>
                  Estimated delivery: ~{quote.estimated_mins} mins
                </Text>
              </View>
            </View>
          ) : null}

          <View style={styles.securityNote}>
            <ShieldCheck size={14} color={COLORS.accent} />
            <Text style={styles.securityNoteText}>
              Verified dine-in prices calculated on the server with secure
              payment confirmation.
            </Text>
          </View>
        </View>
      </ScrollView>

      {/* Sticky Bottom Payment CTA (disabled during submit to block double-taps) */}
      <View style={styles.stickyFooter}>
        {user && !user.phone_verified ? (
          <View style={styles.verifyBanner}>
            <View style={[styles.row, styles.flex]}>
              <MessageCircle size={16} color="#128C7E" />
              <View style={styles.flex}>
                <Text style={styles.verifyBannerTitle}>
                  Verify phone on WhatsApp
                </Text>
                <Text style={styles.verifyBannerSub}>
                  Free 1-tap check required before checkout.
                </Text>
              </View>
            </View>
            <Pressable
              onPress={() => setPhoneVerifyOpen(true)}
              style={styles.verifyBannerBtn}
            >
              <Text style={styles.verifyBannerBtnText}>Verify Free</Text>
            </Pressable>
          </View>
        ) : null}
        {orderingHours && !orderingHours.ordering_open ? (
          <View style={styles.closedBanner}>
            <Text style={styles.closedBannerText}>
              {orderingHours.reason ??
                "New checkouts pause 30 minutes before support closes."}
            </Text>
          </View>
        ) : null}
        <Pressable
          disabled={
            quoting ||
            submitting ||
            !quote ||
            isAddressBlocked ||
            Boolean(orderingHours && !orderingHours.ordering_open)
          }
          onPress={() => {
            void handlePayAndPlaceOrder();
          }}
          style={[
            styles.payBtn,
            (quoting ||
              submitting ||
              !quote ||
              isAddressBlocked ||
              Boolean(orderingHours && !orderingHours.ordering_open)) &&
              styles.payBtnDisabled,
          ]}
        >
          {submitting ? (
            <ActivityIndicator size="small" color={COLORS.white} />
          ) : (
            <Text style={styles.payBtnText}>
              {quoting
                ? "Calculating Total..."
                : !addressValidation.valid
                  ? "Enter Doorstep Details"
                  : quote
                    ? remainingUpiPaise === 0 && effectiveUseWallet
                      ? `Pay with Credits • ${formatINR(quote.total_paise)}`
                      : `Pay & Place Order • ${formatINR(remainingUpiPaise)}`
                    : "Pay & Place Order"}
            </Text>
          )}
        </Pressable>
      </View>
      </KeyboardAvoidingView>

      {/* Mock UPI Checkout Modal */}
      <Modal
        visible={mockPayment !== null}
        animationType="slide"
        transparent
        onRequestClose={() => {
          if (!mockBusy) setMockPayment(null);
        }}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <Text style={styles.modalBadge}>MOCK UPI PAYMENT</Text>
            <Text style={styles.modalTitle}>
              Order {mockPayment?.orderCode}
            </Text>
            <Text style={styles.modalAmount}>
              {mockPayment ? formatINR(mockPayment.upiPayablePaise) : "₹0.00"}
            </Text>
            {mockPayment && mockPayment.walletUsedPaise > 0 && (
              <Text style={styles.modalSub}>
                Wallet credit held: {formatINR(mockPayment.walletUsedPaise)}
              </Text>
            )}
            <Text style={styles.modalHint}>
              Simulating outcome runs the real server-side signed webhook
              verification pipeline (Mock UPI Order Checkout).
            </Text>

            <Pressable
              disabled={mockBusy}
              onPress={() => {
                void handleMockOutcome("SUCCESS");
              }}
              style={[styles.mockSuccessBtn, mockBusy && styles.payBtnDisabled]}
            >
              {mockBusy ? (
                <ActivityIndicator size="small" color={COLORS.white} />
              ) : (
                <>
                  <CheckCircle2 size={18} color={COLORS.white} />
                  <Text style={styles.mockBtnText}>Simulate UPI Success</Text>
                </>
              )}
            </Pressable>

            <Pressable
              disabled={mockBusy}
              onPress={() => {
                void handleMockOutcome("FAILED");
              }}
              style={[styles.mockFailBtn, mockBusy && styles.payBtnDisabled]}
            >
              <XCircle size={18} color={COLORS.danger} />
              <Text style={styles.mockFailText}>Simulate UPI Failed</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* Sandbox/Live Polling Modal */}
      <Modal visible={pollingOrderId !== null} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <ActivityIndicator size="large" color={COLORS.accent} />
            <Text style={styles.modalTitle}>Waiting for PayU confirmation</Text>
            <Text style={styles.modalHint}>
              Checking order payment status automatically...
            </Text>
            <Pressable
              disabled={checkingPayment || !pollingOrderId}
              onPress={() => {
                if (pollingOrderId) {
                  void verifyAndSyncOrderPayment(pollingOrderId, {
                    manual: true,
                  });
                }
              }}
              style={[
                styles.mockSuccessBtn,
                checkingPayment && styles.payBtnDisabled,
              ]}
            >
              {checkingPayment ? (
                <ActivityIndicator size="small" color={COLORS.white} />
              ) : (
                <Text style={styles.mockBtnText}>Check Payment Now</Text>
              )}
            </Pressable>
            <Pressable
              onPress={stopPolling}
              style={styles.mockFailBtn}
            >
              <Text style={styles.mockFailText}>Stop Waiting</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      <InAppPayuModal
        visible={inAppPaySession !== null}
        paymentUrl={inAppPaySession?.paymentUrl ?? null}
        apiBaseUrl={
          process.env.EXPO_PUBLIC_API_BASE_URL ??
          "https://food-direct-rosy.vercel.app"
        }
        onPaymentReturn={() => {
          const orderId = inAppPaySession?.orderId;
          setInAppPaySession(null);
          if (!orderId) return;
          setPollingOrderId(orderId);
          void verifyAndSyncOrderPayment(orderId, { manual: true }).then(
            (done) => {
              if (!done) startPollingOrder(orderId);
            }
          );
        }}
        onUserCancel={() => {
          const orderId = inAppPaySession?.orderId;
          setInAppPaySession(null);
          if (!orderId) return;
          void apiPost(
            `/api/orders/${encodeURIComponent(orderId)}/cancel`,
            { unpaid_only: true }
          )
            .then(async (res) => {
              const maybe = res as { code?: string };
              if (maybe?.code === "ORDER_ALREADY_PAID") {
                await verifyAndSyncOrderPayment(orderId, { manual: true });
              }
            })
            .catch(() => {
              void verifyAndSyncOrderPayment(orderId);
            })
            .finally(() => {
              void refreshMe().catch(() => undefined);
            });
        }}
      />

      <WhatsAppVerifyModal
        visible={phoneVerifyOpen}
        triggerReason="checkout"
        onClose={() => setPhoneVerifyOpen(false)}
        onVerified={async (phone) => {
          await refreshMe().catch(() => undefined);
          Alert.alert(
            "Phone Verified",
            `Phone verified (${phone}). Checkout is now unlocked!`
          );
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  tipSection: {
    marginTop: 6,
    gap: 8,
  },
  tipTitle: {
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.text,
    flex: 1,
  },
  tipAmountText: {
    fontSize: 12,
    fontWeight: "800",
    color: COLORS.accent,
  },
  tipChipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  tipChip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
  },
  tipChipActive: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accent,
  },
  tipChipText: {
    fontSize: 11,
    fontWeight: "700",
    color: COLORS.text,
  },
  tipChipTextActive: {
    color: COLORS.white,
  },
  customTipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  customTipInput: {
    width: 110,
    height: 36,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    backgroundColor: COLORS.white,
    paddingHorizontal: 10,
    fontSize: 12,
    color: COLORS.text,
  },
  customTipHint: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.surfaceMuted,
  },
  flex: {
    flex: 1,
  },
  content: {
    padding: 16,
    gap: 12,
    paddingBottom: 96,
  },
  emptyState: {
    flex: 1,
    backgroundColor: COLORS.surfaceMuted,
    alignItems: "center",
    justifyContent: "center",
    padding: 28,
    gap: 10,
  },
  emptyTitle: {
    color: COLORS.primary,
    fontSize: 18,
    fontWeight: "800",
  },
  gpsInlineBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: COLORS.accent,
  },
  gpsInlineText: {
    color: COLORS.white,
    fontSize: 11,
    fontWeight: "800",
  },
  inputGroup: {
    gap: 4,
  },
  inputLabel: {
    fontSize: 11,
    fontWeight: "700",
    color: COLORS.primary,
  },
  fieldInput: {
    height: 42,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
    paddingHorizontal: 12,
    fontSize: 13,
    fontWeight: "500",
    color: COLORS.primary,
  },
  fieldErrorText: {
    fontSize: 11,
    fontWeight: "600",
    color: COLORS.danger,
  },
  verifyNeutralBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceMuted,
    padding: 10,
  },
  verifyNeutralText: {
    flex: 1,
    fontSize: 11,
    fontWeight: "600",
    color: COLORS.textMuted,
  },
  verifyOkBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "rgba(27,166,114,0.3)",
    backgroundColor: "rgba(27,166,114,0.1)",
    padding: 10,
  },
  verifyOkText: {
    flex: 1,
    fontSize: 11,
    fontWeight: "700",
    color: "#0F8A65",
  },
  verifyWarnBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#FCD34D",
    backgroundColor: "#FFFBEB",
    padding: 10,
  },
  verifyWarnBoxCol: {
    gap: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#FCD34D",
    backgroundColor: "#FFFBEB",
    padding: 10,
  },
  verifyWarnText: {
    flex: 1,
    fontSize: 11,
    fontWeight: "600",
    color: "#92400E",
    lineHeight: 16,
  },
  verifyBlockBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "rgba(211,47,47,0.3)",
    backgroundColor: COLORS.dangerSoft,
    padding: 10,
  },
  verifyBlockText: {
    flex: 1,
    fontSize: 11,
    fontWeight: "700",
    color: COLORS.danger,
    lineHeight: 16,
  },
  confirmCheckRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  confirmCheckbox: {
    width: 18,
    height: 18,
    borderRadius: 5,
    borderWidth: 1.5,
    borderColor: "#B45309",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: COLORS.white,
  },
  confirmCheckboxChecked: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  confirmCheckLabel: {
    flex: 1,
    fontSize: 11,
    fontWeight: "700",
    color: "#78350F",
  },
  browseBtn: {
    marginTop: 6,
    paddingHorizontal: 20,
    paddingVertical: 11,
    borderRadius: 10,
    backgroundColor: COLORS.accent,
  },
  browseBtnText: {
    color: COLORS.white,
    fontSize: 14,
    fontWeight: "700",
  },
  card: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    gap: 10,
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
    gap: 7,
  },
  restName: {
    color: COLORS.primary,
    fontSize: 16,
    fontWeight: "800",
  },
  sectionTitle: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: "800",
  },
  mutedText: {
    color: COLORS.textMuted,
    fontSize: 13,
    textAlign: "center",
    lineHeight: 19,
  },
  mutedSmall: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
  clearBtn: {
    padding: 8,
    borderRadius: 8,
    backgroundColor: COLORS.dangerSoft,
  },
  walletIconBox: {
    width: 34,
    height: 34,
    borderRadius: 9,
    backgroundColor: COLORS.accentSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  presetChips: {
    gap: 8,
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceMuted,
  },
  chipActive: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  chipText: {
    color: COLORS.textMuted,
    fontSize: 12,
    fontWeight: "600",
  },
  chipTextActive: {
    color: COLORS.primary,
    fontWeight: "700",
  },
  addressInput: {
    minHeight: 56,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
    color: COLORS.text,
    textAlignVertical: "top",
  },
  cartItemRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 4,
  },
  itemName: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "700",
  },
  stepper: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
    paddingHorizontal: 4,
    paddingVertical: 2,
  },
  stepperBtn: {
    padding: 4,
  },
  stepperQty: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: "800",
    minWidth: 14,
    textAlign: "center",
  },
  lineTotal: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "800",
    minWidth: 62,
    textAlign: "right",
  },
  refreshBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  refreshText: {
    color: COLORS.primary,
    fontSize: 11,
    fontWeight: "600",
  },
  quoteLoading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 10,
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
  breakdown: {
    gap: 8,
  },
  breakdownLabel: {
    color: COLORS.textMuted,
    fontSize: 13,
    flex: 1,
  },
  breakdownValue: {
    color: COLORS.text,
    fontSize: 13,
    fontWeight: "700",
  },
  divider: {
    height: 1,
    backgroundColor: COLORS.border,
    marginVertical: 4,
  },
  grandTotalLabel: {
    color: COLORS.primary,
    fontSize: 16,
    fontWeight: "800",
  },
  grandTotalValue: {
    color: COLORS.primary,
    fontSize: 18,
    fontWeight: "800",
  },
  walletAppliedLabel: {
    color: COLORS.accent,
    fontSize: 13,
    fontWeight: "700",
  },
  walletAppliedValue: {
    color: COLORS.accent,
    fontSize: 13,
    fontWeight: "800",
  },
  upiPayableLabel: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: "800",
  },
  upiPayableValue: {
    color: COLORS.primary,
    fontSize: 15,
    fontWeight: "800",
  },
  etaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    marginTop: 2,
  },
  etaText: {
    color: COLORS.accent,
    fontSize: 12,
    fontWeight: "700",
  },
  securityNote: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: COLORS.accentSoft,
    borderRadius: 8,
    padding: 8,
  },
  securityNoteText: {
    flex: 1,
    color: COLORS.primary,
    fontSize: 11,
    lineHeight: 15,
  },
  stickyFooter: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: COLORS.white,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    padding: 12,
  },
  payBtn: {
    height: 48,
    borderRadius: 12,
    backgroundColor: COLORS.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  payBtnDisabled: {
    opacity: 0.5,
  },
  payBtnText: {
    color: COLORS.white,
    fontSize: 15,
    fontWeight: "800",
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "flex-end",
  },
  modalSheet: {
    backgroundColor: COLORS.white,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 24,
    paddingBottom: 36,
    alignItems: "center",
    gap: 10,
  },
  modalBadge: {
    color: COLORS.accent,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1,
    backgroundColor: COLORS.accentSoft,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  modalTitle: {
    color: COLORS.primary,
    fontSize: 18,
    fontWeight: "800",
  },
  modalAmount: {
    color: COLORS.primary,
    fontSize: 32,
    fontWeight: "800",
  },
  modalSub: {
    color: COLORS.accent,
    fontSize: 12,
    fontWeight: "700",
  },
  modalHint: {
    color: COLORS.textMuted,
    fontSize: 12,
    textAlign: "center",
    lineHeight: 17,
    marginBottom: 6,
  },
  mockSuccessBtn: {
    width: "100%",
    height: 46,
    borderRadius: 12,
    backgroundColor: COLORS.accent,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  mockBtnText: {
    color: COLORS.white,
    fontSize: 14,
    fontWeight: "800",
  },
  mockFailBtn: {
    width: "100%",
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.danger,
    backgroundColor: COLORS.dangerSoft,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  mockFailText: {
    color: COLORS.danger,
    fontSize: 14,
    fontWeight: "700",
  },
  taxFootnote: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
  closedBanner: {
    backgroundColor: COLORS.dangerSoft,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.danger,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 8,
  },
  closedBannerText: {
    color: COLORS.danger,
    fontSize: 11,
    fontWeight: "700",
    textAlign: "center",
  },
  verifyBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "rgba(37,211,102,0.4)",
    backgroundColor: "rgba(37,211,102,0.1)",
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 8,
  },
  verifyBannerTitle: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: "800",
  },
  verifyBannerSub: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: "600",
  },
  verifyBannerBtn: {
    backgroundColor: "#25D366",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  verifyBannerBtnText: {
    color: "#FFFFFF",
    fontSize: 11,
    fontWeight: "800",
  },
});
