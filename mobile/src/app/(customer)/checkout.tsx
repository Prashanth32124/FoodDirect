import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "expo-router";
import {
  BadgePercent,
  CheckCircle2,
  Clock,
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

import { WhatsAppVerifyModal } from "@/components/WhatsAppVerifyModal";
import { useAuth } from "@/context/AuthContext";
import { PILOT_LOCATION_PRESETS, useCart } from "@/context/CartContext";
import { ApiError, apiGet, apiPost } from "@/lib/api";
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
    updateDeliveryAddress,
  } = useCart();

  const [quote, setQuote] = useState<AuthoritativeQuote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [useWallet, setUseWallet] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [mockPayment, setMockPayment] = useState<PendingMockPayment | null>(null);
  const [mockBusy, setMockBusy] = useState(false);
  const [pollingOrderId, setPollingOrderId] = useState<string | null>(null);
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
  }, [deliveryLocation.lat, deliveryLocation.lng, items, restaurant]);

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
  }, []);

  const startPollingOrder = useCallback(
    (orderId: string) => {
      stopPolling();
      setPollingOrderId(orderId);
      let attempts = 0;

      pollTimerRef.current = setInterval(() => {
        attempts += 1;
        void (async () => {
          try {
            const statusRes = await apiGet(
              `/api/orders/${encodeURIComponent(orderId)}`,
              { schema: pollOrderSchema }
            );
            if (statusRes.order.status === "PAID_ESCROW") {
              stopPolling();
              clearCart();
              await refreshMe().catch(() => undefined);
              router.replace("/(customer)/orders");
            } else if (statusRes.order.status === "CANCELLED_FREE") {
              stopPolling();
              await refreshMe().catch(() => undefined);
              Alert.alert(
                "Payment Failed",
                "Your held Food Direct wallet credits (if any) have been released."
              );
            } else if (attempts >= 15) {
              stopPolling();
            }
          } catch {
            if (attempts >= 15) {
              stopPolling();
            }
          }
        })();
      }, 2000);
    },
    [clearCart, refreshMe, router, stopPolling]
  );

  const handlePayAndPlaceOrder = async () => {
    if (!restaurant || !quote || submitting || quoting) {
      return;
    }

    if (user && !user.phone_verified) {
      setPhoneVerifyOpen(true);
      return;
    }

    if (deliveryLocation.address.trim().length < 5) {
      Alert.alert(
        "Delivery address required",
        "Please enter at least 5 characters for your delivery address."
      );
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiPost(
        "/api/orders/create",
        {
          restaurant_id: restaurant.id,
          items: items.map((i) => ({
            menu_item_id: i.menu_item_id,
            qty: i.qty,
          })),
          delivery_address: deliveryLocation.address.trim(),
          delivery_lat: deliveryLocation.lat,
          delivery_lng: deliveryLocation.lng,
          use_wallet: effectiveUseWallet,
        },
        { schema: createOrderResponseSchema }
      );

      await refreshMe().catch(() => undefined);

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

      if (res.payment.payment_url) {
        await Linking.openURL(res.payment.payment_url);
      }
      startPollingOrder(res.order.id);
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.status === 403 &&
        err.code === "PHONE_VERIFICATION_REQUIRED"
      ) {
        setPhoneVerifyOpen(true);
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

      await refreshMe().catch(() => undefined);

      if (outcome === "SUCCESS") {
        setMockPayment(null);
        clearCart();
        router.replace("/(customer)/orders");
      } else {
        setMockPayment(null);
        Alert.alert(
          "Mock UPI Payment Failed",
          mockPayment.walletUsedPaise > 0
            ? `Order cancelled. Held wallet credits (${formatINR(mockPayment.walletUsedPaise)}) were released back to your balance.`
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

        {/* Delivery Location & Editable Address */}
        <View style={styles.card}>
          <View style={styles.row}>
            <MapPin size={17} color={COLORS.accent} />
            <Text style={styles.sectionTitle}>Delivery Address</Text>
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

          <TextInput
            value={deliveryLocation.address}
            onChangeText={updateDeliveryAddress}
            placeholder="Flat/House no., Street, Landmark..."
            placeholderTextColor={COLORS.textMuted}
            multiline
            style={styles.addressInput}
          />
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
                  Apply Food Direct Wallet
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
                      Wallet Applied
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
              100% integer-paise calculation on Next.js backend. Escrow is
              locked atomically with signed webhooks.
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
                : quote
                  ? remainingUpiPaise === 0 && effectiveUseWallet
                    ? `Pay via Wallet • ${formatINR(quote.total_paise)}`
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
            <Text style={styles.modalBadge}>MOCK UPI ESCROW</Text>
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
              Simulating outcome signs a Cashfree-format HMAC webhook and runs
              the real verification pipeline on the backend.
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
            <Text style={styles.modalTitle}>Waiting for UPI confirmation</Text>
            <Text style={styles.modalHint}>
              Checking order escrow status automatically...
            </Text>
            <Pressable
              onPress={stopPolling}
              style={styles.mockFailBtn}
            >
              <Text style={styles.mockFailText}>Stop Waiting</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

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
