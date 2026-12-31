import { useCallback, useEffect, useState } from "react";
import { IndianRupee, ShieldCheck } from "lucide-react-native";
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { z } from "zod";

import { useAuth } from "@/context/AuthContext";
import { WithdrawalPanel } from "@/components/WithdrawalPanel";
import { apiGet } from "@/lib/api";
import { formatINR } from "@/lib/money";
import { COLORS } from "@/lib/theme";

const walletResponseSchema = z.object({
  cached_balance_paise: z.number().int().nonnegative(),
  held_balance_paise: z.number().int().nonnegative(),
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
      created_at: z.string(),
    })
  ),
});

type WalletData = z.infer<typeof walletResponseSchema>;

export default function DriverEarningsScreen() {
  const { wallet: authWallet, refreshMe } = useAuth();
  const [data, setData] = useState<WalletData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadEarnings = useCallback(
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
          err instanceof Error ? err.message : "Failed to load earnings."
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [refreshMe]
  );

  useEffect(() => {
    void loadEarnings(false);
  }, [loadEarnings]);

  const balancePaise = data?.cached_balance_paise ?? authWallet.cached_balance_paise;
  const ledger = data?.ledger ?? [];

  const todayIst = new Date(Date.now() + 5.5 * 3600 * 1000)
    .toISOString()
    .slice(0, 10);

  let deliveryEarningsPaise = 0;
  let deliveryCount = 0;
  let todayEarningsPaise = 0;
  let todayTrips = 0;
  let travelCompPaise = 0;
  let travelCompCount = 0;

  for (const entry of ledger) {
    const entryIst = new Date(new Date(entry.created_at).getTime() + 5.5 * 3600 * 1000)
      .toISOString()
      .slice(0, 10);
    if (entry.entry_type === "DRIVER_EARNING") {
      deliveryEarningsPaise += entry.amount_paise;
      deliveryCount += 1;
      if (entryIst === todayIst) {
        todayEarningsPaise += entry.amount_paise;
        todayTrips += 1;
      }
    } else if (entry.entry_type === "TRAVEL_COMP") {
      travelCompPaise += entry.amount_paise;
      travelCompCount += 1;
      if (entryIst === todayIst) {
        todayEarningsPaise += entry.amount_paise;
      }
    }
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right"]}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              void loadEarnings(true);
            }}
            colors={[COLORS.accent]}
            tintColor={COLORS.accent}
          />
        }
      >
        <View style={styles.earningsCard}>
          <View style={styles.row}>
            <IndianRupee size={18} color={COLORS.accentLight} />
            <Text style={styles.label}>Wallet Earnings</Text>
          </View>
          <Text style={styles.amount}>{formatINR(balancePaise)}</Text>
          <Text style={styles.meta}>
            Integer-paise ledger • Credited instantly on OTP completion
          </Text>
        </View>

        <View style={styles.splitRow}>
          <View style={[styles.splitTile, styles.splitTileDelivery]}>
            <Text style={styles.splitLabel}>Today&apos;s Earnings (IST)</Text>
            <Text style={[styles.splitAmount, { color: COLORS.success }]}>
              {formatINR(todayEarningsPaise)}
            </Text>
            <Text style={styles.splitCount}>
              {todayTrips} {todayTrips === 1 ? "trip" : "trips"} today
            </Text>
          </View>
          <View style={[styles.splitTile, styles.splitTileDelivery]}>
            <Text style={styles.splitLabel}>All Delivery Fees</Text>
            <Text style={[styles.splitAmount, { color: COLORS.accent }]}>
              {formatINR(deliveryEarningsPaise)}
            </Text>
            <Text style={styles.splitCount}>
              {deliveryCount} {deliveryCount === 1 ? "trip" : "trips"}
            </Text>
          </View>
        </View>

        <View style={[styles.splitTile, styles.splitTileComp]}>
          <Text style={styles.splitLabel}>Travel Compensation</Text>
          <Text style={[styles.splitAmount, { color: COLORS.pink }]}>
            {formatINR(travelCompPaise)}
          </Text>
          <Text style={styles.splitCount}>
            {travelCompCount}{" "}
            {travelCompCount === 1 ? "cancelled trip" : "cancelled trips"}
          </Text>
        </View>

        <View style={styles.card}>
          <View style={styles.row}>
            <ShieldCheck size={18} color={COLORS.accent} />
            <Text style={styles.cardTitle}>Idempotent Payout History</Text>
          </View>
          <Text style={styles.mutedText}>
            Every delivery fee and travel compensation entry is written via
            atomic PostgreSQL RPCs with unique idempotency keys.
          </Text>
        </View>

        <WithdrawalPanel
          mode="driver"
          onMutated={() => {
            void loadEarnings(true);
          }}
        />

        {error && (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        {loading ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="small" color={COLORS.primary} />
            <Text style={styles.mutedText}>Loading earnings ledger...</Text>
          </View>
        ) : ledger.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.cardTitle}>No earnings yet</Text>
            <Text style={styles.mutedText}>
              Complete a delivery with the customer&apos;s 4-digit OTP to earn
              your payout instantly.
            </Text>
          </View>
        ) : (
          ledger.map((entry) => {
            const isDelivery = entry.entry_type === "DRIVER_EARNING";
            const isTravelComp = entry.entry_type === "TRAVEL_COMP";
            return (
              <View
                key={entry.id}
                style={[
                  styles.entryCard,
                  isDelivery && styles.deliveryHighlight,
                  isTravelComp && styles.travelCompHighlight,
                ]}
              >
                <View style={styles.betweenRow}>
                  <View
                    style={[
                      styles.badge,
                      isDelivery
                        ? styles.badgeEarning
                        : isTravelComp
                          ? styles.badgeTravelComp
                          : styles.badgeNeutral,
                    ]}
                  >
                    <Text
                      style={[
                        styles.badgeText,
                        isDelivery
                          ? styles.badgeTextEarning
                          : isTravelComp
                            ? styles.badgeTextTravelComp
                            : styles.badgeTextNeutral,
                      ]}
                    >
                      {isDelivery
                        ? entry.note?.toLowerCase().includes("tip")
                          ? "100% Customer Tip"
                          : "Settled"
                        : isTravelComp
                          ? "Cancelled w/ Travel Comp"
                          : entry.entry_type === "CREDIT"
                            ? "Credited"
                            : entry.entry_type === "RELEASE"
                              ? "Released"
                              : "Pending"}
                    </Text>
                  </View>
                  <Text
                    style={[
                      styles.entryAmount,
                      isDelivery && { color: COLORS.success },
                      isTravelComp && { color: COLORS.pink },
                    ]}
                  >
                    {entry.entry_type === "DEBIT" || entry.entry_type === "HOLD"
                      ? "-"
                      : "+"}
                    {formatINR(entry.amount_paise)}
                  </Text>
                </View>
                {entry.note && (
                  <Text style={styles.entryNote}>{entry.note}</Text>
                )}
                <Text style={styles.entryTime}>
                  {new Date(entry.created_at).toLocaleString()}
                </Text>
              </View>
            );
          })
        )}
      </ScrollView>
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
  earningsCard: {
    backgroundColor: COLORS.primary,
    borderRadius: 16,
    padding: 20,
    gap: 8,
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
  label: {
    color: "rgba(255,255,255,0.8)",
    fontSize: 13,
    fontWeight: "600",
  },
  amount: {
    color: COLORS.white,
    fontSize: 32,
    fontWeight: "800",
  },
  meta: {
    color: COLORS.accentLight,
    fontSize: 11,
  },
  splitRow: {
    flexDirection: "row",
    gap: 10,
  },
  splitTile: {
    flex: 1,
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    gap: 4,
  },
  splitTileDelivery: {
    backgroundColor: COLORS.accentSoft,
    borderColor: COLORS.accent,
  },
  splitTileComp: {
    backgroundColor: COLORS.warningSoft,
    borderColor: COLORS.warning,
  },
  splitLabel: {
    color: COLORS.primary,
    fontSize: 11,
    fontWeight: "700",
  },
  splitAmount: {
    fontSize: 20,
    fontWeight: "800",
  },
  splitCount: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
  card: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    gap: 8,
  },
  cardTitle: {
    color: COLORS.primary,
    fontSize: 15,
    fontWeight: "700",
  },
  mutedText: {
    color: COLORS.textMuted,
    fontSize: 12,
    lineHeight: 18,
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
  centerBox: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 20,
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
  entryCard: {
    backgroundColor: COLORS.white,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
    gap: 5,
  },
  deliveryHighlight: {
    borderColor: COLORS.accent,
    borderWidth: 1.5,
  },
  travelCompHighlight: {
    borderColor: COLORS.warning,
    borderWidth: 1.5,
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  badgeEarning: {
    backgroundColor: COLORS.accentSoft,
  },
  badgeTravelComp: {
    backgroundColor: COLORS.warningSoft,
  },
  badgeNeutral: {
    backgroundColor: COLORS.surfaceSubtle,
  },
  badgeText: {
    fontSize: 10,
    fontWeight: "800",
  },
  badgeTextEarning: {
    color: COLORS.accent,
  },
  badgeTextTravelComp: {
    color: COLORS.warning,
  },
  badgeTextNeutral: {
    color: COLORS.primary,
  },
  entryAmount: {
    color: COLORS.primary,
    fontSize: 15,
    fontWeight: "800",
  },
  entryNote: {
    color: COLORS.text,
    fontSize: 12,
  },
  entryTime: {
    color: COLORS.textMuted,
    fontSize: 10,
  },
});
