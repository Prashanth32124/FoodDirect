import { useEffect, useState } from "react";
import { useRouter } from "expo-router";
import {
  AlertTriangle,
  Check,
  ExternalLink,
  Trash2,
  X,
} from "lucide-react-native";
import {
  ActivityIndicator,
  Linking,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useAuth } from "@/context/AuthContext";
import { apiPost } from "@/lib/api";
import { COLORS } from "@/lib/theme";

const WEB_DELETE_URL = "https://food-direct-rosy.vercel.app/delete-account";

interface DeleteAccountModalProps {
  visible: boolean;
  onClose: () => void;
}

export function DeleteAccountModal({
  visible,
  onClose,
}: DeleteAccountModalProps) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user, signOut } = useAuth();
  const [confirmed, setConfirmed] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (visible) {
      setConfirmed(false);
      setDeleting(false);
      setError(null);
    }
  }, [visible]);

  const handleConfirmDelete = async () => {
    if (!confirmed || deleting) return;
    setError(null);
    setDeleting(true);
    try {
      await apiPost("/api/me/delete-account", { confirm: true });
      await signOut().catch(() => undefined);
      onClose();
      router.replace("/(auth)/login");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not delete your account. Please try again or use the web deletion page."
      );
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={() => {
        if (!deleting) onClose();
      }}
    >
      <Pressable
        style={styles.backdrop}
        onPress={() => {
          if (!deleting) onClose();
        }}
      >
        <Pressable
          style={[
            styles.sheet,
            { paddingBottom: Math.max(insets.bottom + 16, 28) },
          ]}
          onPress={(e) => e.stopPropagation()}
        >
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <View style={styles.iconBox}>
                <AlertTriangle size={18} color={COLORS.danger} />
              </View>
              <View style={styles.flex}>
                <Text style={styles.title}>Delete Account Permanently</Text>
                <Text style={styles.subtitle}>
                  {user?.full_name || "Food Direct Account"}
                </Text>
              </View>
            </View>
            <Pressable
              disabled={deleting}
              onPress={onClose}
              style={styles.closeBtn}
            >
              <X size={18} color={COLORS.primary} />
            </Pressable>
          </View>

          <View style={styles.infoCard}>
            <Text style={styles.infoText}>
              <Text style={styles.infoBold}>Deleted immediately: </Text>
              your login credentials, display name, verified phone number, push
              tokens, and live driver location.
            </Text>
            <Text style={styles.infoText}>
              <Text style={styles.infoBold}>Retained (anonymized): </Text>
              order history, GST tax invoices, refund tickets, and wallet ledger
              records required for tax and legal compliance.
            </Text>
          </View>

          {error ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}

          <Pressable
            onPress={() => setConfirmed((prev) => !prev)}
            style={styles.checkRow}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: confirmed }}
          >
            <View
              style={[styles.checkbox, confirmed && styles.checkboxChecked]}
            >
              {confirmed ? <Check size={13} color={COLORS.white} /> : null}
            </View>
            <Text style={styles.checkLabel}>
              I understand this permanently deletes my Food Direct account and
              cannot be undone.
            </Text>
          </Pressable>

          <Pressable
            disabled={!confirmed || deleting}
            onPress={() => {
              void handleConfirmDelete();
            }}
            style={[
              styles.deleteBtn,
              (!confirmed || deleting) && styles.disabledBtn,
            ]}
          >
            {deleting ? (
              <ActivityIndicator size="small" color={COLORS.white} />
            ) : (
              <>
                <Trash2 size={16} color={COLORS.white} />
                <Text style={styles.deleteBtnText}>
                  Delete Account Permanently
                </Text>
              </>
            )}
          </Pressable>

          <Pressable
            onPress={() => {
              void Linking.openURL(WEB_DELETE_URL);
            }}
            style={styles.webLinkBtn}
          >
            <Text style={styles.webLinkText}>Open Web Deletion Page</Text>
            <ExternalLink size={13} color={COLORS.textMuted} />
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "flex-end",
  },
  sheet: {
    backgroundColor: COLORS.white,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    padding: 18,
    gap: 12,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
  },
  iconBox: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: COLORS.dangerSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { color: COLORS.danger, fontSize: 15, fontWeight: "800" },
  subtitle: { color: COLORS.textMuted, fontSize: 11, fontWeight: "600" },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: COLORS.surfaceSubtle,
    alignItems: "center",
    justifyContent: "center",
  },
  infoCard: {
    backgroundColor: COLORS.surfaceMuted,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
    gap: 8,
  },
  infoText: {
    color: COLORS.primary,
    fontSize: 12,
    lineHeight: 18,
  },
  infoBold: { fontWeight: "800" },
  errorBox: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "rgba(211,47,47,0.25)",
    backgroundColor: COLORS.dangerSoft,
    padding: 10,
  },
  errorText: { color: COLORS.danger, fontSize: 12, fontWeight: "700" },
  checkRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    paddingVertical: 4,
  },
  checkbox: {
    width: 20,
    height: 20,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: COLORS.textMuted,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 1,
  },
  checkboxChecked: {
    backgroundColor: COLORS.danger,
    borderColor: COLORS.danger,
  },
  checkLabel: {
    flex: 1,
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: "600",
    lineHeight: 17,
  },
  deleteBtn: {
    height: 46,
    borderRadius: 12,
    backgroundColor: COLORS.danger,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  deleteBtnText: { color: COLORS.white, fontSize: 14, fontWeight: "800" },
  disabledBtn: { opacity: 0.5 },
  webLinkBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 6,
  },
  webLinkText: { color: COLORS.textMuted, fontSize: 12, fontWeight: "700" },
});
