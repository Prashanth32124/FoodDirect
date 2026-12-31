import { useCallback, useEffect, useState } from "react";
import { ArrowDownLeft, RefreshCw } from "lucide-react-native";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { apiGet, apiPost } from "@/lib/api";
import { formatINR, rupeesToPaise } from "@/lib/money";
import { COLORS } from "@/lib/theme";

interface WithdrawalItem {
  id: string;
  request_type: "driver_payout" | "order_source_refund" | "manual_bank_withdrawal";
  amount_paise: number;
  payout_method: string;
  upi_id: string | null;
  bank_account_masked: string | null;
  status: "PENDING" | "APPROVED_PROCESSING" | "PAID" | "REJECTED" | "CANCELLED";
  utr_or_ref: string | null;
  admin_note: string | null;
  created_at: string;
}

interface EligibleOrder {
  order_id: string;
  order_code: string;
  max_refund_paise: number;
}

interface WithdrawalsPayload {
  withdrawals: WithdrawalItem[];
  min_driver_payout_paise: number;
  cached_balance_paise: number;
  held_balance_paise: number;
  eligible_refund_orders: EligibleOrder[];
}

function statusLabel(status: WithdrawalItem["status"]): string {
  switch (status) {
    case "PENDING":
      return "Pending";
    case "APPROVED_PROCESSING":
      return "Processing";
    case "PAID":
      return "Paid";
    case "REJECTED":
      return "Rejected";
    case "CANCELLED":
      return "Cancelled";
  }
}

export function WithdrawalPanel({
  mode,
  onMutated,
}: {
  mode: "customer" | "driver";
  onMutated?: () => void;
}) {
  const [data, setData] = useState<WithdrawalsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [method, setMethod] = useState<"upi" | "bank_transfer">("upi");
  const [amountRupees, setAmountRupees] = useState("");
  const [upiId, setUpiId] = useState("");
  const [holderName, setHolderName] = useState("");
  const [bankAccount, setBankAccount] = useState("");
  const [ifscCode, setIfscCode] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiGet<WithdrawalsPayload>("/api/wallet/withdrawals");
      setData(res);
    } catch {
      // Quietly keep panel usable
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const hasActivePending = (data?.withdrawals ?? []).some(
    (w) => w.status === "PENDING" || w.status === "APPROVED_PROCESSING"
  );

  const handleDriverSubmit = async () => {
    let amountPaise = 0;
    try {
      amountPaise = rupeesToPaise(amountRupees.trim());
    } catch {
      Alert.alert("Invalid Amount", "Enter a valid amount in ₹ (e.g. 100).");
      return;
    }

    setSubmitting(true);
    try {
      await apiPost("/api/wallet/withdrawals", {
        role_context: "driver",
        request_type: "driver_payout",
        amount_paise: amountPaise,
        payout_method: method,
        upi_id: method === "upi" ? upiId.trim() : null,
        account_holder_name: method === "bank_transfer" ? holderName.trim() : null,
        bank_account_number: method === "bank_transfer" ? bankAccount.trim() : null,
        ifsc_code: method === "bank_transfer" ? ifscCode.trim().toUpperCase() : null,
      });
      setAmountRupees("");
      Alert.alert(
        "Request Submitted",
        "Your earnings are held safely until the transfer is completed."
      );
      await load();
      onMutated?.();
    } catch (err) {
      Alert.alert(
        "Could Not Submit",
        err instanceof Error ? err.message : "Please try again."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSourceRefund = async (order: EligibleOrder) => {
    const amount = Math.min(
      order.max_refund_paise,
      data?.cached_balance_paise ?? 0
    );
    if (amount <= 0) {
      Alert.alert("No Credits Available", "Available balance is ₹0.00.");
      return;
    }

    setSubmitting(true);
    try {
      await apiPost("/api/wallet/withdrawals", {
        role_context: "customer",
        request_type: "order_source_refund",
        amount_paise: amount,
        source_order_id: order.order_id,
        payout_method: "original_source",
      });
      Alert.alert(
        "Refund Requested",
        `Refund to original source requested for ${order.order_code} (${formatINR(amount)}).`
      );
      await load();
      onMutated?.();
    } catch (err) {
      Alert.alert(
        "Could Not Request Refund",
        err instanceof Error ? err.message : "Please try again."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async (id: string) => {
    setSubmitting(true);
    try {
      await apiPost(`/api/wallet/withdrawals/${encodeURIComponent(id)}/cancel`, {});
      Alert.alert("Cancelled", "Held credits have been returned to your balance.");
      await load();
      onMutated?.();
    } catch (err) {
      Alert.alert(
        "Could Not Cancel",
        err instanceof Error ? err.message : "Please try again."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const minPayout = data?.min_driver_payout_paise ?? 5000;

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <View style={styles.titleRow}>
          <ArrowDownLeft size={16} color={COLORS.accent} />
          <Text style={styles.title}>
            {mode === "driver"
              ? "Withdraw Earnings"
              : "Refund to Original Source"}
          </Text>
        </View>
        <Pressable onPress={() => void load()} style={styles.refreshBtn}>
          <RefreshCw size={13} color={COLORS.text} />
        </Pressable>
      </View>

      <Text style={styles.subtitle}>
        {mode === "driver"
          ? `Min ${formatINR(minPayout)}. Requested amount is held atomically until paid.`
          : "Eligible cancelled online orders can be refunded to the original payment source."}
      </Text>

      {mode === "driver" && !hasActivePending && (
        <View style={styles.formWrap}>
          <View style={styles.toggleRow}>
            <Pressable
              onPress={() => setMethod("upi")}
              style={[
                styles.toggleBtn,
                method === "upi" && styles.toggleBtnActive,
              ]}
            >
              <Text
                style={[
                  styles.toggleText,
                  method === "upi" && styles.toggleTextActive,
                ]}
              >
                UPI ID
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setMethod("bank_transfer")}
              style={[
                styles.toggleBtn,
                method === "bank_transfer" && styles.toggleBtnActive,
              ]}
            >
              <Text
                style={[
                  styles.toggleText,
                  method === "bank_transfer" && styles.toggleTextActive,
                ]}
              >
                Bank Transfer
              </Text>
            </Pressable>
          </View>

          <TextInput
            value={amountRupees}
            onChangeText={setAmountRupees}
            keyboardType="decimal-pad"
            placeholder={`Amount in ₹ (min ${minPayout / 100})`}
            placeholderTextColor={COLORS.textMuted}
            style={styles.input}
          />

          {method === "upi" ? (
            <TextInput
              value={upiId}
              onChangeText={setUpiId}
              autoCapitalize="none"
              placeholder="UPI ID (e.g. name@okaxis)"
              placeholderTextColor={COLORS.textMuted}
              style={styles.input}
            />
          ) : (
            <>
              <TextInput
                value={holderName}
                onChangeText={setHolderName}
                placeholder="Account Holder Name"
                placeholderTextColor={COLORS.textMuted}
                style={styles.input}
              />
              <TextInput
                value={bankAccount}
                onChangeText={setBankAccount}
                keyboardType="number-pad"
                placeholder="Bank Account Number (9–18 digits)"
                placeholderTextColor={COLORS.textMuted}
                style={styles.input}
              />
              <TextInput
                value={ifscCode}
                onChangeText={(v) => setIfscCode(v.toUpperCase())}
                autoCapitalize="characters"
                placeholder="IFSC Code (e.g. HDFC0001234)"
                placeholderTextColor={COLORS.textMuted}
                style={styles.input}
              />
            </>
          )}

          <Pressable
            disabled={submitting}
            onPress={() => void handleDriverSubmit()}
            style={[styles.primaryBtn, submitting && styles.disabled]}
          >
            {submitting ? (
              <ActivityIndicator size="small" color={COLORS.white} />
            ) : (
              <Text style={styles.primaryBtnText}>Request Withdrawal</Text>
            )}
          </Pressable>
        </View>
      )}

      {mode === "customer" &&
        !hasActivePending &&
        (data?.cached_balance_paise ?? 0) > 0 &&
        (data?.eligible_refund_orders ?? []).map((o) => (
          <View key={o.order_id} style={styles.rowCard}>
            <View style={styles.flex}>
              <Text style={styles.rowTitle}>{o.order_code}</Text>
              <Text style={styles.rowMeta}>
                Up to{" "}
                {formatINR(
                  Math.min(o.max_refund_paise, data?.cached_balance_paise ?? 0)
                )}
              </Text>
            </View>
            <Pressable
              disabled={submitting}
              onPress={() => void handleSourceRefund(o)}
              style={styles.smallPrimaryBtn}
            >
              <Text style={styles.smallPrimaryText}>Request</Text>
            </Pressable>
          </View>
        ))}

      {loading && !data && (
        <ActivityIndicator size="small" color={COLORS.accent} />
      )}

      {(data?.withdrawals ?? []).map((w) => (
        <View key={w.id} style={styles.rowCard}>
          <View style={styles.flex}>
            <Text style={styles.rowTitle}>
              {formatINR(w.amount_paise)} • {statusLabel(w.status)}
            </Text>
            <Text style={styles.rowMeta}>
              {w.bank_account_masked ?? w.upi_id ?? "Original Source"}
              {w.utr_or_ref ? ` • UTR: ${w.utr_or_ref}` : ""}
            </Text>
          </View>
          {w.status === "PENDING" && (
            <Pressable
              disabled={submitting}
              onPress={() => void handleCancel(w.id)}
              style={styles.cancelBtn}
            >
              <Text style={styles.cancelBtnText}>Cancel</Text>
            </Pressable>
          )}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.white,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    gap: 10,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  title: {
    fontSize: 15,
    fontWeight: "800",
    color: COLORS.text,
  },
  refreshBtn: {
    padding: 6,
    borderRadius: 8,
    backgroundColor: COLORS.surfaceMuted,
  },
  subtitle: {
    fontSize: 12,
    color: COLORS.textMuted,
  },
  formWrap: {
    gap: 8,
  },
  toggleRow: {
    flexDirection: "row",
    gap: 8,
  },
  toggleBtn: {
    flex: 1,
    height: 36,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: COLORS.white,
  },
  toggleBtnActive: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  toggleText: {
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.text,
  },
  toggleTextActive: {
    color: COLORS.white,
  },
  input: {
    height: 42,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    fontSize: 13,
    color: COLORS.text,
    backgroundColor: COLORS.surfaceMuted,
  },
  primaryBtn: {
    height: 42,
    borderRadius: 12,
    backgroundColor: COLORS.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryBtnText: {
    fontSize: 13,
    fontWeight: "800",
    color: COLORS.white,
  },
  disabled: {
    opacity: 0.5,
  },
  rowCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    padding: 10,
    borderRadius: 12,
    backgroundColor: COLORS.surfaceMuted,
  },
  flex: {
    flex: 1,
  },
  rowTitle: {
    fontSize: 13,
    fontWeight: "800",
    color: COLORS.text,
  },
  rowMeta: {
    fontSize: 11,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  smallPrimaryBtn: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 9,
    backgroundColor: COLORS.accent,
  },
  smallPrimaryText: {
    fontSize: 11,
    fontWeight: "800",
    color: COLORS.white,
  },
  cancelBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.danger,
  },
  cancelBtnText: {
    fontSize: 11,
    fontWeight: "700",
    color: COLORS.danger,
  },
});
