import { useState } from "react";
import { CheckCircle2, Clock, Landmark, Wallet } from "lucide-react-native";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { apiPost } from "@/lib/api";
import { formatINR } from "@/lib/money";
import { COLORS } from "@/lib/theme";

export interface MobileRefundTicket {
  id: string;
  issue_type: string;
  refund_amount_paise: number;
  destination: "WALLET" | "ORIGINAL_SOURCE";
  status: "ISSUE_LOGGED" | "APPROVED" | "INITIATED" | "CREDITED" | "REJECTED";
  rrn_number: string | null;
  fault_party: string | null;
  notes: string | null;
}

const STEPS = [
  { key: "ISSUE_LOGGED", label: "Issue Logged" },
  { key: "APPROVED", label: "Approved" },
  { key: "INITIATED", label: "Initiated" },
  { key: "CREDITED", label: "Credited" },
] as const;

function getCompletedCount(status: MobileRefundTicket["status"]): number {
  switch (status) {
    case "ISSUE_LOGGED":
      return 1;
    case "APPROVED":
      return 2;
    case "INITIATED":
      return 3;
    case "CREDITED":
      return 4;
    case "REJECTED":
      return 0;
  }
}

export function RefundTrackerCard({
  ticket,
  onUpdated,
}: {
  ticket: MobileRefundTicket;
  onUpdated?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const completed = getCompletedCount(ticket.status);

  const choose = async (destination: "WALLET" | "ORIGINAL_SOURCE") => {
    setBusy(true);
    setError(null);
    try {
      await apiPost(`/api/refunds/${ticket.id}/select-destination`, {
        destination,
      });
      onUpdated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update refund.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.card}>
      <View style={styles.topRow}>
        <View style={styles.flex}>
          <Text style={styles.title}>
            Refund • {ticket.issue_type.replaceAll("_", " ")}
          </Text>
          <Text style={styles.sub}>
            {ticket.destination === "WALLET"
              ? "In-App Wallet (within 5 mins)"
              : "Original Source (2 hrs wallets • 5–7d UPI/cards)"}
          </Text>
        </View>
        <View style={styles.amountPill}>
          <Text style={styles.amountText}>
            {formatINR(ticket.refund_amount_paise)}
          </Text>
        </View>
      </View>

      {ticket.status === "REJECTED" ? (
        <Text style={styles.rejected}>
          Refund request rejected. Contact support if needed.
        </Text>
      ) : (
        <View style={styles.stepsRow}>
          {STEPS.map((s, i) => {
            const done = i < completed;
            return (
              <View key={s.key} style={styles.stepCol}>
                <View style={[styles.dot, done && styles.dotDone]}>
                  {done ? (
                    <CheckCircle2 size={13} color={COLORS.white} />
                  ) : (
                    <Clock size={12} color={COLORS.textMuted} />
                  )}
                </View>
                <Text style={[styles.stepLabel, done && styles.stepLabelDone]}>
                  {s.key === "INITIATED" && ticket.rrn_number
                    ? `RRN\n${ticket.rrn_number.slice(-6)}`
                    : s.label}
                </Text>
              </View>
            );
          })}
        </View>
      )}

      {ticket.rrn_number ? (
        <Text style={styles.rrnLine}>Bank RRN: {ticket.rrn_number}</Text>
      ) : ticket.destination === "ORIGINAL_SOURCE" &&
        ticket.status === "APPROVED" ? (
        <Text style={styles.rrnPendingLine}>
          Original source refund requested — awaiting bank RRN from finance desk
        </Text>
      ) : null}

      {ticket.status === "APPROVED" ? (
        <View style={styles.choiceBlock}>
          <Text style={styles.choiceLabel}>Choose refund destination:</Text>
          <Pressable
            disabled={busy}
            onPress={() => void choose("WALLET")}
            style={styles.walletBtn}
          >
            {busy ? (
              <ActivityIndicator size="small" color={COLORS.white} />
            ) : (
              <>
                <Wallet size={15} color={COLORS.white} />
                <Text style={styles.walletBtnText}>
                  Instant Wallet (5 mins • Recommended)
                </Text>
              </>
            )}
          </Pressable>
          <Pressable
            disabled={busy}
            onPress={() => void choose("ORIGINAL_SOURCE")}
            style={styles.sourceBtn}
          >
            <Landmark size={15} color={COLORS.primary} />
            <Text style={styles.sourceBtnText}>
              Original Source (RRN • 2 hrs / 5–7d)
            </Text>
          </Pressable>
        </View>
      ) : null}

      {error ? <Text style={styles.err}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
    padding: 12,
    gap: 10,
  },
  topRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  flex: { flex: 1 },
  title: { color: COLORS.primary, fontSize: 12, fontWeight: "800" },
  sub: { color: COLORS.textMuted, fontSize: 10, marginTop: 1 },
  amountPill: {
    backgroundColor: COLORS.white,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  amountText: { color: COLORS.accent, fontSize: 12, fontWeight: "800" },
  stepsRow: { flexDirection: "row", justifyContent: "space-between", gap: 4 },
  stepCol: { flex: 1, alignItems: "center", gap: 4 },
  dot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: COLORS.border,
    alignItems: "center",
    justifyContent: "center",
  },
  dotDone: { backgroundColor: COLORS.accent },
  stepLabel: {
    color: COLORS.textMuted,
    fontSize: 9,
    fontWeight: "600",
    textAlign: "center",
  },
  stepLabelDone: { color: COLORS.primary, fontWeight: "800" },
  rrnLine: {
    backgroundColor: COLORS.white,
    borderRadius: 8,
    padding: 6,
    fontSize: 11,
    fontWeight: "700",
    fontFamily: "monospace",
    color: COLORS.primary,
  },
  rrnPendingLine: {
    backgroundColor: "#FEF3C7",
    borderRadius: 8,
    padding: 8,
    fontSize: 11,
    fontWeight: "700",
    color: "#92400E",
  },
  choiceBlock: { gap: 6 },
  choiceLabel: { color: COLORS.primary, fontSize: 11, fontWeight: "700" },
  walletBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 38,
    borderRadius: 10,
    backgroundColor: COLORS.accent,
  },
  walletBtnText: { color: COLORS.white, fontSize: 12, fontWeight: "800" },
  sourceBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 38,
    borderRadius: 10,
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  sourceBtnText: { color: COLORS.primary, fontSize: 11, fontWeight: "700" },
  rejected: { color: COLORS.danger, fontSize: 11, fontWeight: "700" },
  err: { color: COLORS.danger, fontSize: 11, fontWeight: "600" },
});
