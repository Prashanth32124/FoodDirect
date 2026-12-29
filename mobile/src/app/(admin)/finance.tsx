import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Headphones,
  IndianRupee,
  RefreshCw,
  ShieldCheck,
} from "lucide-react-native";
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { z } from "zod";

import { apiGet, apiPatch, apiPost } from "@/lib/api";
import { formatINR } from "@/lib/money";
import { COLORS } from "@/lib/theme";

const payoutItemSchema = z.object({
  id: z.string(),
  order_id: z.string(),
  order_code: z.string().optional(),
  restaurant_name: z.string().optional(),
  amount_paise: z.number().int().nonnegative(),
  pg_transfer_ref: z.string().nullable().optional(),
  status: z.string(),
  retry_count: z.number().optional(),
  last_error: z.string().nullable().optional(),
  created_at: z.string(),
  is_stale_initiated: z.boolean().optional(),
});

const financeSchema = z.object({
  reconciliation: z.object({
    date_ist: z.string(),
    total_inflow_paise: z.number(),
    restaurant_payouts_settled_paise: z.number(),
    driver_earnings_paise: z.number(),
    customer_refunds_paise: z.number(),
    gst_payable_paise: z.number(),
    net_platform_margin_paise: z.number(),
    active_escrow_held_paise: z.number(),
    is_reconciled: z.boolean(),
  }),
  urgent_payouts: z.array(payoutItemSchema),
  urgent_total_paise: z.number(),
  wallet_integrity: z.object({
    status: z.string(),
    total_accounts: z.number(),
    drifted_accounts: z.number(),
  }),
  day_payouts: z.array(payoutItemSchema),
});

const supportSchema = z.object({
  refund_tickets: z.array(
    z.object({
      id: z.string(),
      order_id: z.string(),
      issue_type: z.string(),
      refund_amount_paise: z.number(),
      destination: z.string(),
      status: z.string(),
      fault_party: z.string().nullable().optional(),
      rrn_number: z.string().nullable().optional(),
      created_at: z.string(),
      order: z
        .object({ id: z.string(), order_code: z.string(), status: z.string() })
        .nullable()
        .optional(),
    })
  ),
  deadlock_alerts: z.array(
    z.object({
      id: z.string(),
      order_id: z.string().nullable().optional(),
      summary: z.string(),
      status: z.string(),
      created_at: z.string(),
    })
  ),
  ordering_hours: z.object({
    ordering_open: z.boolean(),
    support_open_time: z.string(),
    support_close_time: z.string(),
    checkout_cutoff_mins_before_close: z.number(),
    ordering_paused_override: z.boolean(),
    current_ist_time: z.string().optional(),
  }),
});

type FinanceData = z.infer<typeof financeSchema>;
type SupportData = z.infer<typeof supportSchema>;
type PayoutItem = z.infer<typeof payoutItemSchema>;

export default function AdminFinanceAndSupportScreen() {
  const [section, setSection] = useState<"finance" | "support">("finance");
  const [finance, setFinance] = useState<FinanceData | null>(null);
  const [support, setSupport] = useState<SupportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Manual UTR override modal
  const [overrideTarget, setOverrideTarget] = useState<PayoutItem | null>(null);
  const [utrInput, setUtrInput] = useState("");
  const [overrideNote, setOverrideNote] = useState("");

  // Ordering hours pause toggle state
  const [openTime, setOpenTime] = useState("07:00");
  const [closeTime, setCloseTime] = useState("23:00");
  const [pausedOverride, setPausedOverride] = useState(false);

  const loadAll = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const [fin, sup] = await Promise.all([
        apiGet("/api/admin/finance", { schema: financeSchema }),
        apiGet("/api/admin/support", { schema: supportSchema }),
      ]);
      setFinance(fin);
      setSupport(sup);
      setOpenTime(sup.ordering_hours.support_open_time);
      setCloseTime(sup.ordering_hours.support_close_time);
      setPausedOverride(sup.ordering_hours.ordering_paused_override);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not load finance & support."
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  const handleRetryPayout = async (transferId: string) => {
    setBusy(true);
    try {
      await apiPost(`/api/admin/payouts/${encodeURIComponent(transferId)}/retry`);
      await loadAll(true);
      Alert.alert("Retried", "Payout transfer retried successfully.");
    } catch (err) {
      Alert.alert(
        "Retry Failed",
        err instanceof Error ? err.message : "Could not retry transfer."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleRetryAllPending = async () => {
    setBusy(true);
    try {
      const res = await apiPost<{
        processed: number;
        succeeded: number;
        failed: number;
      }>("/api/admin/payouts/retry-pending");
      await loadAll(true);
      Alert.alert(
        "Batch Retry Complete",
        `Processed ${res.processed} • Succeeded ${res.succeeded} • Failed ${res.failed}`
      );
    } catch (err) {
      Alert.alert(
        "Batch Failed",
        err instanceof Error ? err.message : "Please try again."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmManualOverride = async () => {
    if (!overrideTarget) return;
    if (utrInput.trim().length < 6) {
      Alert.alert("Invalid UTR", "Enter a valid UTR reference (6+ alphanumeric chars).");
      return;
    }
    setBusy(true);
    try {
      await apiPost(
        `/api/admin/payouts/${encodeURIComponent(overrideTarget.id)}/manual-override`,
        {
          external_utr: utrInput.trim(),
          ...(overrideNote.trim() ? { note: overrideNote.trim() } : {}),
        }
      );
      setOverrideTarget(null);
      setUtrInput("");
      setOverrideNote("");
      await loadAll(true);
      Alert.alert("Marked Paid", "Transfer recorded as MANUAL_PAID.");
    } catch (err) {
      Alert.alert(
        "Override Failed",
        err instanceof Error ? err.message : "Please try again."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSaveHours = async (nextPaused = pausedOverride) => {
    setBusy(true);
    try {
      await apiPatch("/api/admin/settings/ordering-hours", {
        support_open_time: openTime.trim(),
        support_close_time: closeTime.trim(),
        ordering_paused_override: nextPaused,
      });
      await loadAll(true);
      Alert.alert("Saved", "Ordering hours updated.");
    } catch (err) {
      Alert.alert(
        "Save Failed",
        err instanceof Error ? err.message : "Use HH:MM 24h format."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleResolveRefund = async (
    ticketId: string,
    action: "REFUND_WALLET" | "MARK_CREDITED" | "REJECT"
  ) => {
    setBusy(true);
    try {
      await apiPost(`/api/admin/refunds/${encodeURIComponent(ticketId)}/resolve`, {
        action,
      });
      await loadAll(true);
      Alert.alert("Updated", `Refund ticket action (${action}) applied.`);
    } catch (err) {
      Alert.alert(
        "Action Failed",
        err instanceof Error ? err.message : "Please try again."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleForceCloseDeadlock = async (orderId: string) => {
    setBusy(true);
    try {
      await apiPost(`/api/admin/orders/${encodeURIComponent(orderId)}/force-close`, {
        note: "OTP deadlock resolved via mobile Admin console",
      });
      await loadAll(true);
      Alert.alert("Resolved", "Order force-closed as DELIVERED.");
    } catch (err) {
      Alert.alert(
        "Failed",
        err instanceof Error ? err.message : "Could not force-close order."
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right"]}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void loadAll(true)}
            colors={[COLORS.accent]}
            tintColor={COLORS.accent}
          />
        }
      >
        <View style={styles.switchRow}>
          <Pressable
            onPress={() => setSection("finance")}
            style={[
              styles.switchTab,
              section === "finance" && styles.switchTabActive,
            ]}
          >
            <IndianRupee
              size={14}
              color={section === "finance" ? COLORS.white : COLORS.textMuted}
            />
            <Text
              style={[
                styles.switchText,
                section === "finance" && styles.switchTextActive,
              ]}
            >
              Finance &amp; Payouts
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setSection("support")}
            style={[
              styles.switchTab,
              section === "support" && styles.switchTabActive,
            ]}
          >
            <Headphones
              size={14}
              color={section === "support" ? COLORS.white : COLORS.textMuted}
            />
            <Text
              style={[
                styles.switchText,
                section === "support" && styles.switchTextActive,
              ]}
            >
              Support ({support?.deadlock_alerts.length ?? 0})
            </Text>
          </Pressable>
        </View>

        {error ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : null}

        {loading ? (
          <ActivityIndicator color={COLORS.accent} style={{ marginVertical: 24 }} />
        ) : section === "finance" && finance ? (
          <View style={{ gap: 12 }}>
            <View style={styles.statusBannerRow}>
              <View
                style={[
                  styles.statusChip,
                  {
                    backgroundColor: finance.reconciliation.is_reconciled
                      ? COLORS.success
                      : COLORS.danger,
                  },
                ]}
              >
                <ShieldCheck size={12} color={COLORS.white} />
                <Text style={styles.statusChipText}>
                  {finance.reconciliation.is_reconciled
                    ? "RECONCILED"
                    : "MISMATCH"}
                </Text>
              </View>
              <View
                style={[
                  styles.statusChip,
                  {
                    backgroundColor:
                      finance.wallet_integrity.status === "OK"
                        ? COLORS.accent
                        : COLORS.danger,
                  },
                ]}
              >
                <Text style={styles.statusChipText}>
                  LEDGER: {finance.wallet_integrity.status} (
                  {finance.wallet_integrity.total_accounts})
                </Text>
              </View>
            </View>

            <View style={styles.kpiGrid}>
              {[
                { l: "Total Inflow", v: finance.reconciliation.total_inflow_paise },
                {
                  l: "Restaurant Settled",
                  v: finance.reconciliation.restaurant_payouts_settled_paise,
                },
                { l: "Driver Earnings", v: finance.reconciliation.driver_earnings_paise },
                { l: "Customer Refunds", v: finance.reconciliation.customer_refunds_paise },
                { l: "GST Payable", v: finance.reconciliation.gst_payable_paise },
                { l: "Net Margin", v: finance.reconciliation.net_platform_margin_paise },
              ].map((k) => (
                <View key={k.l} style={styles.kpiCard}>
                  <Text style={styles.kpiLabel}>{k.l}</Text>
                  <Text style={styles.kpiValue}>{formatINR(k.v)}</Text>
                </View>
              ))}
            </View>

            <View style={styles.betweenRow}>
              <Text style={styles.sectionTitle}>
                Urgent Payouts ({finance.urgent_payouts.length})
              </Text>
              {finance.urgent_payouts.length > 0 ? (
                <Pressable
                  disabled={busy}
                  onPress={() => void handleRetryAllPending()}
                  style={styles.smallBtn}
                >
                  <RefreshCw size={12} color={COLORS.white} />
                  <Text style={styles.smallBtnText}>Retry All</Text>
                </Pressable>
              ) : null}
            </View>

            {finance.urgent_payouts.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.mutedSmall}>
                  No stuck or failed payouts.
                </Text>
              </View>
            ) : (
              finance.urgent_payouts.map((p) => (
                <View key={p.id} style={styles.urgentCard}>
                  <View style={styles.betweenRow}>
                    <Text style={styles.code}>
                      {p.order_code ?? p.order_id.slice(0, 8)}
                    </Text>
                    <Text style={styles.pinkBadge}>{p.status}</Text>
                  </View>
                  <Text style={styles.mutedSmall}>
                    {p.restaurant_name ?? "Restaurant"} • {formatINR(p.amount_paise)}
                  </Text>
                  {p.last_error ? (
                    <Text style={styles.errorTiny}>{p.last_error}</Text>
                  ) : null}
                  <View style={styles.actionRow}>
                    <Pressable
                      disabled={busy}
                      onPress={() => void handleRetryPayout(p.id)}
                      style={styles.retryBtn}
                    >
                      <Text style={styles.retryBtnText}>Retry Payout</Text>
                    </Pressable>
                    <Pressable
                      disabled={busy}
                      onPress={() => {
                        setOverrideTarget(p);
                        setUtrInput("");
                        setOverrideNote("");
                      }}
                      style={styles.overrideBtn}
                    >
                      <Text style={styles.overrideBtnText}>Manual UTR</Text>
                    </Pressable>
                  </View>
                </View>
              ))
            )}
          </View>
        ) : support ? (
          <View style={{ gap: 12 }}>
            {/* Ordering Hours Guardrail */}
            <View style={styles.card}>
              <View style={styles.betweenRow}>
                <Text style={styles.sectionTitle}>Ordering Hours (IST)</Text>
                <View
                  style={[
                    styles.statusChip,
                    {
                      backgroundColor: support.ordering_hours.ordering_open
                        ? COLORS.success
                        : COLORS.danger,
                    },
                  ]}
                >
                  <Text style={styles.statusChipText}>
                    {support.ordering_hours.ordering_open ? "OPEN" : "PAUSED"}
                  </Text>
                </View>
              </View>
              <View style={styles.actionRow}>
                <TextInput
                  value={openTime}
                  onChangeText={setOpenTime}
                  placeholder="07:00"
                  style={[styles.input, { flex: 1 }]}
                />
                <TextInput
                  value={closeTime}
                  onChangeText={setCloseTime}
                  placeholder="23:00"
                  style={[styles.input, { flex: 1 }]}
                />
              </View>
              <View style={styles.betweenRow}>
                <Text style={styles.mutedSmall}>Emergency Pause Ordering</Text>
                <Switch
                  value={pausedOverride}
                  onValueChange={(v) => {
                    setPausedOverride(v);
                    void handleSaveHours(v);
                  }}
                  trackColor={{ false: COLORS.inputBorder, true: COLORS.danger }}
                  thumbColor={COLORS.white}
                />
              </View>
              <Pressable
                disabled={busy}
                onPress={() => void handleSaveHours(pausedOverride)}
                style={styles.primaryBtn}
              >
                <Text style={styles.primaryBtnText}>Save Hours</Text>
              </Pressable>
            </View>

            {/* P1 Deadlocks */}
            <Text style={styles.sectionTitle}>
              OTP Deadlock Alerts ({support.deadlock_alerts.length})
            </Text>
            {support.deadlock_alerts.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.mutedSmall}>No active OTP deadlocks.</Text>
              </View>
            ) : (
              support.deadlock_alerts.map((d) => (
                <View key={d.id} style={styles.urgentCard}>
                  <View style={styles.row}>
                    <AlertTriangle size={14} color={COLORS.danger} />
                    <Text style={styles.code}>{d.status}</Text>
                  </View>
                  <Text style={styles.mutedSmall}>{d.summary}</Text>
                  {d.order_id ? (
                    <Pressable
                      disabled={busy}
                      onPress={() => void handleForceCloseDeadlock(d.order_id!)}
                      style={styles.overrideBtn}
                    >
                      <Text style={styles.overrideBtnText}>
                        Force Close Order
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ))
            )}

            {/* Refund Tickets */}
            <Text style={styles.sectionTitle}>
              Refund Tickets ({support.refund_tickets.length})
            </Text>
            {support.refund_tickets.slice(0, 15).map((t) => (
              <View key={t.id} style={styles.card}>
                <View style={styles.betweenRow}>
                  <Text style={styles.code}>
                    {t.order?.order_code ?? t.order_id.slice(0, 8)}
                  </Text>
                  <Text style={styles.mutedTiny}>{t.status}</Text>
                </View>
                <Text style={styles.mutedSmall}>
                  {t.issue_type} • {formatINR(t.refund_amount_paise)} ({t.destination})
                </Text>
                {t.status !== "CREDITED" && t.status !== "REJECTED" ? (
                  <View style={styles.actionRow}>
                    <Pressable
                      disabled={busy}
                      onPress={() => void handleResolveRefund(t.id, "REFUND_WALLET")}
                      style={styles.retryBtn}
                    >
                      <Text style={styles.retryBtnText}>Refund Credits</Text>
                    </Pressable>
                    <Pressable
                      disabled={busy}
                      onPress={() => void handleResolveRefund(t.id, "REJECT")}
                      style={styles.overrideBtn}
                    >
                      <Text style={styles.overrideBtnText}>Reject</Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            ))}
          </View>
        ) : null}
      </ScrollView>

      {/* Manual UTR Override Modal */}
      <Modal
        visible={Boolean(overrideTarget)}
        transparent
        animationType="fade"
        onRequestClose={() => setOverrideTarget(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.sectionTitle}>Manual Payout Override</Text>
            <Text style={styles.mutedSmall}>
              {overrideTarget?.restaurant_name} •{" "}
              {overrideTarget ? formatINR(overrideTarget.amount_paise) : ""}
            </Text>
            <TextInput
              value={utrInput}
              onChangeText={setUtrInput}
              placeholder="External Bank UTR (6+ chars)"
              autoCapitalize="characters"
              style={styles.input}
            />
            <TextInput
              value={overrideNote}
              onChangeText={setOverrideNote}
              placeholder="Optional note"
              style={styles.input}
            />
            <View style={styles.actionRow}>
              <Pressable
                onPress={() => setOverrideTarget(null)}
                style={styles.cancelBtn}
              >
                <Text style={styles.cancelBtnText}>Cancel</Text>
              </Pressable>
              <Pressable
                disabled={busy}
                onPress={() => void handleConfirmManualOverride()}
                style={styles.primaryBtn}
              >
                <Text style={styles.primaryBtnText}>Mark Paid</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: COLORS.background },
  content: { padding: 16, gap: 12, paddingBottom: 32 },
  row: { flexDirection: "row", alignItems: "center", gap: 6 },
  betweenRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  switchRow: { flexDirection: "row", gap: 8 },
  switchTab: {
    flex: 1,
    height: 40,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  switchTabActive: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  switchText: { fontSize: 12, fontWeight: "800", color: COLORS.textMuted },
  switchTextActive: { color: COLORS.white },
  statusBannerRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  statusChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  statusChipText: { color: COLORS.white, fontSize: 10, fontWeight: "800" },
  kpiGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  kpiCard: {
    width: "48.5%",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceMuted,
    padding: 12,
    gap: 2,
  },
  kpiLabel: { fontSize: 10, fontWeight: "700", color: COLORS.textMuted },
  kpiValue: {
    fontSize: 16,
    fontWeight: "900",
    color: COLORS.text,
    fontVariant: ["tabular-nums"],
  },
  sectionTitle: { fontSize: 14, fontWeight: "800", color: COLORS.text },
  smallBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: COLORS.pink,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  smallBtnText: { color: COLORS.white, fontSize: 11, fontWeight: "800" },
  errorBox: {
    backgroundColor: COLORS.dangerSoft,
    borderRadius: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: COLORS.danger,
  },
  errorText: { fontSize: 12, color: COLORS.danger, fontWeight: "600" },
  errorTiny: { fontSize: 11, color: COLORS.danger, fontWeight: "600" },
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
    gap: 8,
  },
  urgentCard: {
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: "rgba(255,46,126,0.4)",
    backgroundColor: COLORS.white,
    padding: 14,
    gap: 8,
  },
  code: {
    fontSize: 12,
    fontWeight: "800",
    color: COLORS.primary,
    fontFamily: "monospace",
  },
  pinkBadge: {
    fontSize: 9,
    fontWeight: "800",
    color: COLORS.pink,
    backgroundColor: COLORS.pinkSoft,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  mutedSmall: { fontSize: 12, color: COLORS.textMuted },
  mutedTiny: { fontSize: 10, fontWeight: "700", color: COLORS.textSubtle },
  actionRow: { flexDirection: "row", gap: 8 },
  retryBtn: {
    flex: 1,
    height: 36,
    borderRadius: 9,
    backgroundColor: COLORS.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  retryBtnText: { color: COLORS.white, fontSize: 12, fontWeight: "800" },
  overrideBtn: {
    flex: 1,
    height: 36,
    borderRadius: 9,
    backgroundColor: COLORS.dangerSoft,
    borderWidth: 1,
    borderColor: "rgba(211,47,47,0.3)",
    alignItems: "center",
    justifyContent: "center",
  },
  overrideBtnText: { color: COLORS.danger, fontSize: 12, fontWeight: "800" },
  input: {
    height: 42,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    backgroundColor: COLORS.surfaceMuted,
    paddingHorizontal: 12,
    color: COLORS.text,
    fontSize: 13,
  },
  primaryBtn: {
    flex: 1,
    height: 40,
    borderRadius: 10,
    backgroundColor: COLORS.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryBtnText: { color: COLORS.white, fontSize: 13, fontWeight: "800" },
  cancelBtn: {
    flex: 1,
    height: 40,
    borderRadius: 10,
    backgroundColor: COLORS.surfaceSubtle,
    alignItems: "center",
    justifyContent: "center",
  },
  cancelBtnText: { color: COLORS.text, fontSize: 13, fontWeight: "700" },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(17,24,39,0.5)",
    justifyContent: "center",
    padding: 18,
  },
  modalCard: {
    backgroundColor: COLORS.white,
    borderRadius: 18,
    padding: 18,
    gap: 10,
  },
});
