import { useCallback, useEffect, useState } from "react";
import { Lock, ShieldCheck, Wallet } from "lucide-react-native";
import {
  ActivityIndicator,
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

import { InAppPayuModal } from "@/components/InAppPayuModal";
import { WithdrawalPanel } from "@/components/WithdrawalPanel";
import { useAuth } from "@/context/AuthContext";
import { apiGet, apiPost } from "@/lib/api";
import { formatINR, rupeesToPaise } from "@/lib/money";
import { COLORS } from "@/lib/theme";

const walletResponseSchema = z.object({
  cached_balance_paise: z.number().int().nonnegative(),
  held_balance_paise: z.number().int().nonnegative(),
  mock_mode: z.boolean().optional(),
  payment_mode: z.enum(["mock", "sandbox", "live"]).optional(),
  payment_provider: z.enum(["razorpay", "payu", "instamojo", "cashfree"]).optional(),
  wallet_topup_enabled: z.boolean().optional(),
  ledger: z.array(
    z.object({
      id: z.string(),
      order_id: z.string().nullable(),
      entry_type: z.enum([
        "CREDIT",
        "DEBIT",
        "HOLD",
        "RELEASE",
        "TRAVEL_COMP",
        "DRIVER_EARNING",
      ]),
      amount_paise: z.number().int().positive(),
      balance_after_paise: z.number().int().nonnegative(),
      note: z.string().nullable(),
      idempotency_key: z.string(),
      created_at: z.string(),
    })
  ),
});

type WalletData = z.infer<typeof walletResponseSchema>;
type LedgerEntry = WalletData["ledger"][number];

function getEntryStyle(type: LedgerEntry["entry_type"]): {
  label: string;
  sign: "+" | "-" | "";
  badgeBg: string;
  badgeText: string;
  amountColor: string;
} {
  switch (type) {
    case "CREDIT":
    case "TRAVEL_COMP":
    case "DRIVER_EARNING":
      return {
        label: type,
        sign: "+",
        badgeBg: COLORS.accentSoft,
        badgeText: COLORS.accent,
        amountColor: COLORS.accent,
      };
    case "RELEASE":
      return {
        label: "RELEASE",
        sign: "+",
        badgeBg: "#EFF6FF",
        badgeText: "#1D4ED8",
        amountColor: "#1D4ED8",
      };
    case "HOLD":
      return {
        label: "Reserved",
        sign: "-",
        badgeBg: COLORS.warningSoft,
        badgeText: COLORS.warning,
        amountColor: COLORS.warning,
      };
    case "DEBIT":
      return {
        label: "Applied to Order",
        sign: "-",
        badgeBg: COLORS.dangerSoft,
        badgeText: COLORS.danger,
        amountColor: COLORS.danger,
      };
  }
}

export default function CustomerWalletScreen() {
  const { wallet: authWallet, refreshMe } = useAuth();
  const [data, setData] = useState<WalletData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toppingUp, setToppingUp] = useState(false);
  const [topUpMsg, setTopUpMsg] = useState<string | null>(null);
  const [customRupees, setCustomRupees] = useState("");
  const [pendingTopupId, setPendingTopupId] = useState<string | null>(null);
  const [inAppTopupUrl, setInAppTopupUrl] = useState<string | null>(null);

  const loadWallet = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        const res = await apiGet("/api/wallet", {
          schema: walletResponseSchema,
        });
        setData(res);
        if (isRefresh) {
          await refreshMe().catch(() => undefined);
        }
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Failed to load wallet ledger."
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [refreshMe]
  );

  useEffect(() => {
    void loadWallet(false);
  }, [loadWallet]);

  const providerLabel =
    data?.payment_provider === "razorpay"
      ? "Razorpay"
      : data?.payment_provider === "cashfree"
        ? "Cashfree"
        : data?.payment_provider === "instamojo"
          ? "Instamojo"
          : "PayU India";

  const makeIdempotencyKey = (prefix: string) =>
    `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

  const handleGatewayTopUp = async (amountPaise: number) => {
    setToppingUp(true);
    setTopUpMsg(null);
    setError(null);
    try {
      const res = await apiPost<{
        topup_order_id: string;
        provider?: string;
        payment_session_id?: string | null;
        payment_url: string | null;
        razorpay_order_id?: string | null;
      }>("/api/wallet/topup/create", {
        amount_paise: amountPaise,
        client_idempotency_key: makeIdempotencyKey("topup"),
      });

      setPendingTopupId(res.topup_order_id);
      const baseApi = process.env.EXPO_PUBLIC_API_BASE_URL?.replace(/\/+$/, "");
      const launchUrl =
        res.payment_url ||
        (res.provider === "payu" && res.payment_session_id && baseApi
          ? `${baseApi}/pay/payu/${encodeURIComponent(res.payment_session_id)}`
          : res.razorpay_order_id && baseApi
            ? `${baseApi}/pay/razorpay/${encodeURIComponent(res.razorpay_order_id)}`
            : null);
      if (launchUrl) {
        setInAppTopupUrl(launchUrl);
        setTopUpMsg(
          `Complete payment in ${providerLabel} inside the app.`
        );
      } else {
        setTopUpMsg(
          `${providerLabel} order created. Complete payment in the web wallet or tap Verify Payment after paying.`
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `${providerLabel} wallet top-up failed.`
      );
    } finally {
      setToppingUp(false);
    }
  };

  const handleVerifyPendingTopUp = async () => {
    if (!pendingTopupId) return;
    setToppingUp(true);
    setError(null);
    try {
      const res = await apiPost<{
        status: string;
        credited: boolean;
        amount_paise: number;
      }>("/api/wallet/topup/verify", { topup_order_id: pendingTopupId });
      if (res.credited) {
        setTopUpMsg(`Added ${formatINR(res.amount_paise)} via ${providerLabel}!`);
        setPendingTopupId(null);
        await Promise.all([
          loadWallet(true),
          refreshMe().catch(() => undefined),
        ]);
      } else if (res.status === "FAILED") {
        setTopUpMsg("Payment failed or expired.");
        setPendingTopupId(null);
      } else {
        setTopUpMsg("Payment still pending confirmation.");
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Verification failed."
      );
    } finally {
      setToppingUp(false);
    }
  };

  const handleCustomGatewaySubmit = async () => {
    setError(null);
    let paise: number;
    try {
      paise = rupeesToPaise(customRupees.trim());
    } catch {
      setError("Enter a valid Rupee amount (e.g. 250 or 250.00).");
      return;
    }
    if (paise < 1000 || paise > 500000) {
      setError("Top-up amount must be between ₹10 and ₹5,000.");
      return;
    }
    await handleGatewayTopUp(paise);
  };

  const handleMockTopUp = async (amountPaise: number) => {
    setToppingUp(true);
    setTopUpMsg(null);
    setError(null);
    try {
      await apiPost("/api/wallet/mock-topup", {
        amount_paise: amountPaise,
        client_idempotency_key: makeIdempotencyKey("mtopup"),
      });
      setTopUpMsg(`Added ${formatINR(amountPaise)} test credit.`);
      await Promise.all([
        loadWallet(true),
        refreshMe().catch(() => undefined),
      ]);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Mock wallet top-up failed."
      );
    } finally {
      setToppingUp(false);
    }
  };

  const cachedPaise = data?.cached_balance_paise ?? authWallet.cached_balance_paise;
  const heldPaise = data?.held_balance_paise ?? authWallet.held_balance_paise;
  const ledger = data?.ledger ?? [];
  const walletTopupEnabled = data?.wallet_topup_enabled === true;

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right"]}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              void loadWallet(true);
            }}
            colors={[COLORS.accent]}
            tintColor={COLORS.accent}
          />
        }
      >
        {/* Available Credits Card */}
        <View style={styles.balanceCard}>
          <View style={styles.row}>
            <Wallet size={18} color={COLORS.accentLight} />
            <Text style={styles.balanceLabel}>
              Available Refund Credits
            </Text>
          </View>
          <Text style={styles.balanceAmount}>{formatINR(cachedPaise)}</Text>
          <Text style={styles.balanceFootnote}>
            Applies to Food Direct orders • Non-withdrawable
          </Text>
        </View>

        {/* Held Balance Card */}
        <View style={styles.heldCard}>
          <View style={styles.betweenRow}>
            <View style={styles.row}>
              <Lock size={16} color={COLORS.warning} />
              <Text style={styles.heldLabel}>Held (Checkout / Withdrawal)</Text>
            </View>
            <Text style={styles.heldAmount}>{formatINR(heldPaise)}</Text>
          </View>
          <Text style={styles.heldHint}>
            Automatically captured on payment confirmation or released instantly
            if a UPI payment fails.
          </Text>
        </View>

        {/* Top-Up section gated behind ENABLE_WALLET_TOPUP */}
        {walletTopupEnabled && data?.mock_mode && __DEV__ ? (
          <View style={styles.mockCard}>
            <Text style={styles.mockTitle}>Mock Mode Wallet Top-Up</Text>
            <Text style={styles.mockHint}>
              Instant test credits via atomic ledger RPC (disabled in sandbox/live).
            </Text>
            <View style={styles.mockBtnRow}>
              <Pressable
                disabled={toppingUp}
                onPress={() => {
                  void handleMockTopUp(50000);
                }}
                style={[styles.mockBtnPrimary, toppingUp && styles.btnDisabled]}
              >
                <Text style={styles.mockBtnPrimaryText}>+ ₹500</Text>
              </Pressable>
              <Pressable
                disabled={toppingUp}
                onPress={() => {
                  void handleMockTopUp(100000);
                }}
                style={[styles.mockBtnOutline, toppingUp && styles.btnDisabled]}
              >
                <Text style={styles.mockBtnOutlineText}>+ ₹1,000</Text>
              </Pressable>
            </View>
            {topUpMsg && <Text style={styles.topUpMsg}>{topUpMsg}</Text>}
          </View>
        ) : walletTopupEnabled &&
          (data?.payment_mode === "sandbox" || data?.payment_mode === "live") ? (
          <View style={styles.mockCard}>
            <Text style={styles.mockTitle}>Add Money to Wallet</Text>
            <Text style={styles.mockHint}>
              Pay securely via UPI / Card via {providerLabel} ({data.payment_mode.toUpperCase()}).
            </Text>
            <View style={styles.mockBtnRow}>
              {[10000, 20000, 50000, 100000].map((amt) => (
                <Pressable
                  key={amt}
                  disabled={toppingUp}
                  onPress={() => {
                    void handleGatewayTopUp(amt);
                  }}
                  style={[styles.mockBtnPrimary, toppingUp && styles.btnDisabled]}
                >
                  <Text style={styles.mockBtnPrimaryText}>+{formatINR(amt)}</Text>
                </Pressable>
              ))}
            </View>
            <View style={styles.mockBtnRow}>
              <TextInput
                value={customRupees}
                onChangeText={setCustomRupees}
                placeholder="Custom ₹ (10–5000)"
                placeholderTextColor={COLORS.textMuted}
                keyboardType="decimal-pad"
                style={styles.customInput}
              />
              <Pressable
                disabled={toppingUp || !customRupees.trim()}
                onPress={() => {
                  void handleCustomGatewaySubmit();
                }}
                style={[styles.mockBtnOutline, toppingUp && styles.btnDisabled]}
              >
                <Text style={styles.mockBtnOutlineText}>Add</Text>
              </Pressable>
            </View>
            {pendingTopupId && (
              <Pressable
                disabled={toppingUp}
                onPress={() => {
                  void handleVerifyPendingTopUp();
                }}
                style={[styles.mockBtnPrimary, toppingUp && styles.btnDisabled]}
              >
                <Text style={styles.mockBtnPrimaryText}>Verify Payment</Text>
              </Pressable>
            )}
            {topUpMsg && <Text style={styles.topUpMsg}>{topUpMsg}</Text>}
          </View>
        ) : (
          <View style={styles.infoCard}>
            <ShieldCheck size={18} color={COLORS.accent} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={styles.infoTitle}>Direct Per-Order Checkout</Text>
              <Text style={styles.infoText}>
                Orders are paid directly via UPI or card at checkout. This
                balance holds your Food Direct refund credits (non-withdrawable)
                and can be applied toward future orders.
              </Text>
            </View>
          </View>
        )}

        {/* Closed-Loop Info (shown only when top-up card is active to avoid duplicate note) */}
        {walletTopupEnabled ? (
          <View style={styles.infoCard}>
            <ShieldCheck size={16} color={COLORS.accent} />
            <Text style={styles.infoText}>
              Food Direct Credits hold instant refunds &amp; non-withdrawable
              credits in exact integer paise. Every movement is recorded
              immutably.
            </Text>
          </View>
        ) : null}

        {error && (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        {/* Refund to Original Source */}
        <WithdrawalPanel
          mode="customer"
          onMutated={() => {
            void loadWallet(true);
          }}
        />

        {/* Immutable Ledger */}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>
            Transaction Ledger ({ledger.length})
          </Text>
        </View>

        {loading ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="small" color={COLORS.primary} />
            <Text style={styles.mutedSmall}>Loading transactions...</Text>
          </View>
        ) : ledger.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyTitle}>No ledger entries yet</Text>
            <Text style={styles.mutedSmall}>
              Refund credits, order holds, releases, and debits will appear here
              in chronological order.
            </Text>
          </View>
        ) : (
          <View style={styles.ledgerList}>
            {ledger.map((entry) => {
              const meta = getEntryStyle(entry.entry_type);
              return (
                <View key={entry.id} style={styles.ledgerItem}>
                  <View style={styles.betweenRow}>
                    <View
                      style={[
                        styles.typeBadge,
                        { backgroundColor: meta.badgeBg },
                      ]}
                    >
                      <Text
                        style={[
                          styles.typeBadgeText,
                          { color: meta.badgeText },
                        ]}
                      >
                        {meta.label}
                      </Text>
                    </View>
                    <Text
                      style={[
                        styles.ledgerAmount,
                        { color: meta.amountColor },
                      ]}
                    >
                      {meta.sign}
                      {formatINR(entry.amount_paise)}
                    </Text>
                  </View>

                  {entry.note && (
                    <Text style={styles.ledgerNote}>{entry.note}</Text>
                  )}

                  <View style={styles.betweenRow}>
                    <Text style={styles.ledgerTimestamp}>
                      {new Date(entry.created_at).toLocaleString()}
                    </Text>
                    <Text style={styles.ledgerAfter}>
                      Bal: {formatINR(entry.balance_after_paise)}
                    </Text>
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>

      <InAppPayuModal
        visible={inAppTopupUrl !== null}
        paymentUrl={inAppTopupUrl}
        apiBaseUrl={
          process.env.EXPO_PUBLIC_API_BASE_URL ??
          "https://food-direct-rosy.vercel.app"
        }
        onPaymentReturn={() => {
          setInAppTopupUrl(null);
          void handleVerifyPendingTopUp();
        }}
        onUserCancel={() => {
          setInAppTopupUrl(null);
          setTopUpMsg("Top-up cancelled. No amount was added.");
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
  content: {
    padding: 16,
    gap: 12,
    paddingBottom: 28,
  },
  balanceCard: {
    backgroundColor: COLORS.accent,
    borderRadius: 18,
    padding: 20,
    gap: 6,
    boxShadow: "0 8px 24px rgba(0, 168, 89, 0.22)",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  betweenRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  balanceLabel: {
    color: "rgba(255,255,255,0.85)",
    fontSize: 13,
    fontWeight: "600",
  },
  balanceAmount: {
    color: COLORS.white,
    fontSize: 32,
    fontWeight: "800",
    letterSpacing: -0.5,
  },
  balanceFootnote: {
    color: COLORS.accentLight,
    fontSize: 11,
  },
  heldCard: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    gap: 6,
  },
  heldLabel: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "700",
  },
  heldAmount: {
    color: COLORS.warning,
    fontSize: 16,
    fontWeight: "800",
  },
  heldHint: {
    color: COLORS.textMuted,
    fontSize: 11,
    lineHeight: 16,
  },
  infoCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: COLORS.accentSoft,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "rgba(0,168,89,0.25)",
    padding: 12,
  },
  infoTitle: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "800",
  },
  infoText: {
    flex: 1,
    color: COLORS.primary,
    fontSize: 12,
    lineHeight: 17,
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
  sectionHeader: {
    marginTop: 4,
  },
  sectionTitle: {
    color: COLORS.primary,
    fontSize: 15,
    fontWeight: "800",
  },
  centerBox: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 24,
  },
  emptyCard: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 20,
    alignItems: "center",
    gap: 6,
  },
  emptyTitle: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: "700",
  },
  mutedSmall: {
    color: COLORS.textMuted,
    fontSize: 12,
    textAlign: "center",
    lineHeight: 17,
  },
  ledgerList: {
    gap: 10,
  },
  ledgerItem: {
    backgroundColor: COLORS.white,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
    gap: 6,
  },
  typeBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  typeBadgeText: {
    fontSize: 10,
    fontWeight: "800",
  },
  ledgerAmount: {
    fontSize: 15,
    fontWeight: "800",
  },
  ledgerNote: {
    color: COLORS.text,
    fontSize: 12,
    lineHeight: 17,
  },
  ledgerTimestamp: {
    color: COLORS.textMuted,
    fontSize: 10,
  },
  ledgerAfter: {
    color: COLORS.primary,
    fontSize: 11,
    fontWeight: "700",
  },
  mockCard: {
    backgroundColor: COLORS.accentSoft,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.accent,
    padding: 14,
    gap: 8,
  },
  mockTitle: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: "800",
  },
  mockHint: {
    color: COLORS.textMuted,
    fontSize: 11,
    lineHeight: 16,
  },
  mockBtnRow: {
    flexDirection: "row",
    gap: 10,
  },
  mockBtnPrimary: {
    flex: 1,
    height: 40,
    borderRadius: 10,
    backgroundColor: COLORS.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  mockBtnPrimaryText: {
    color: COLORS.white,
    fontSize: 13,
    fontWeight: "800",
  },
  mockBtnOutline: {
    flex: 1,
    height: 40,
    borderRadius: 10,
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  mockBtnOutlineText: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "800",
  },
  btnDisabled: {
    opacity: 0.55,
  },
  topUpMsg: {
    color: COLORS.accent,
    fontSize: 12,
    fontWeight: "700",
  },
  customInput: {
    flex: 2,
    height: 40,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    backgroundColor: COLORS.white,
    paddingHorizontal: 10,
    fontSize: 13,
    color: COLORS.text,
  },
});
