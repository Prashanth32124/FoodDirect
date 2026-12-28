import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Lock,
  MessageCircle,
  UserRound,
  X,
} from "lucide-react-native";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { useAuth } from "@/context/AuthContext";
import { apiPatch } from "@/lib/api";
import { COLORS } from "@/lib/theme";

interface EditProfileModalProps {
  visible: boolean;
  onClose: () => void;
  onVerifyPhone?: () => void;
}

export function EditProfileModal({
  visible,
  onClose,
  onVerifyPhone,
}: EditProfileModalProps) {
  const { user, refreshMe } = useAuth();
  const [nameInput, setNameInput] = useState(user?.full_name ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (visible) {
      setNameInput(user?.full_name ?? "");
      setError(null);
      setSuccess(null);
      setSaving(false);
    }
  }, [visible, user?.full_name]);

  if (!user) return null;

  const isPhoneUnverified =
    user.role === "customer" && !user.phone_verified;

  const handleSave = async () => {
    setError(null);
    setSuccess(null);

    const trimmed = nameInput.trim();
    if (trimmed.length < 2) {
      setError("Please enter at least 2 characters for your name.");
      return;
    }
    if (trimmed.length > 80) {
      setError("Name must be 80 characters or fewer.");
      return;
    }

    setSaving(true);
    try {
      await apiPatch("/api/me", { full_name: trimmed });
      await refreshMe().catch(() => undefined);
      setNameInput(trimmed);
      setSuccess("Name updated successfully.");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not update your name. Please try again."
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <Pressable style={styles.backdropTouch} onPress={onClose}>
          <Pressable
            style={styles.card}
            onPress={(e) => e.stopPropagation()}
          >
            <View style={styles.header}>
              <View style={styles.headerLeft}>
                <View style={styles.iconBox}>
                  <UserRound size={18} color={COLORS.accent} />
                </View>
                <View style={styles.headerText}>
                  <Text style={styles.title}>Edit Profile</Text>
                  <Text style={styles.subtitle}>
                    Update your display name for orders and receipts
                  </Text>
                </View>
              </View>
              <Pressable onPress={onClose} style={styles.closeBtn}>
                <X size={18} color={COLORS.primary} />
              </Pressable>
            </View>

            <View style={styles.body}>
              {error ? (
                <View style={styles.errorBox}>
                  <Text style={styles.errorText}>{error}</Text>
                </View>
              ) : null}

              {success ? (
                <View style={styles.successBox}>
                  <CheckCircle2 size={16} color="#008F4C" />
                  <Text style={styles.successText}>{success}</Text>
                </View>
              ) : null}

              <View style={styles.field}>
                <Text style={styles.label}>FULL NAME</Text>
                <TextInput
                  value={nameInput}
                  onChangeText={(text) => {
                    setNameInput(text);
                    if (error) setError(null);
                    if (success) setSuccess(null);
                  }}
                  placeholder="Enter your full name"
                  placeholderTextColor={COLORS.textMuted}
                  maxLength={80}
                  style={styles.input}
                />
                <Text style={styles.charCount}>
                  {nameInput.trim().length}/80
                </Text>
              </View>

              <View style={styles.field}>
                <View style={styles.phoneLabelRow}>
                  <Text style={styles.label}>PHONE NUMBER</Text>
                  <View style={styles.lockedBadge}>
                    <Lock size={10} color={COLORS.textMuted} />
                    <Text style={styles.lockedBadgeText}>Locked</Text>
                  </View>
                </View>

                {isPhoneUnverified ? (
                  <View style={styles.unverifiedBox}>
                    <View style={styles.unverifiedTitleRow}>
                      <Lock size={14} color="#B45309" />
                      <Text style={styles.unverifiedTitle}>
                        Not verified yet
                      </Text>
                    </View>
                    <Text style={styles.unverifiedHint}>
                      Phone number cannot be edited here. Verify via WhatsApp.
                    </Text>
                    {onVerifyPhone ? (
                      <Pressable
                        onPress={onVerifyPhone}
                        style={styles.verifyBtn}
                      >
                        <MessageCircle size={14} color={COLORS.white} />
                        <Text style={styles.verifyBtnText}>
                          Verify on WhatsApp (Free)
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : (
                  <>
                    <View style={styles.lockedInput}>
                      <View style={styles.lockedPhoneRow}>
                        <CheckCircle2 size={15} color={COLORS.accent} />
                        <Text style={styles.lockedPhoneText} numberOfLines={1}>
                          {user.phone}
                        </Text>
                      </View>
                      <Lock size={14} color={COLORS.textMuted} />
                    </View>
                    <Text style={styles.helperText}>
                      Verified phone number cannot be changed.
                    </Text>
                  </>
                )}
              </View>

              <View style={styles.actions}>
                <Pressable onPress={onClose} style={styles.cancelBtn}>
                  <Text style={styles.cancelBtnText}>Close</Text>
                </Pressable>
                <Pressable
                  disabled={saving}
                  onPress={() => {
                    void handleSave();
                  }}
                  style={[styles.saveBtn, saving && styles.disabled]}
                >
                  {saving ? (
                    <ActivityIndicator size="small" color={COLORS.white} />
                  ) : (
                    <Text style={styles.saveBtnText}>Save Name</Text>
                  )}
                </Pressable>
              </View>
            </View>
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
  },
  backdropTouch: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
  },
  card: {
    width: "100%",
    maxWidth: 400,
    borderRadius: 20,
    backgroundColor: COLORS.white,
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 18,
    paddingVertical: 14,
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
    backgroundColor: "rgba(0,168,89,0.12)",
    alignItems: "center",
    justifyContent: "center",
  },
  headerText: { flex: 1 },
  title: { color: COLORS.primary, fontSize: 16, fontWeight: "800" },
  subtitle: { color: COLORS.textMuted, fontSize: 11, fontWeight: "600" },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: COLORS.surfaceSubtle,
    alignItems: "center",
    justifyContent: "center",
  },
  body: {
    padding: 18,
    gap: 14,
  },
  errorBox: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "rgba(211,47,47,0.25)",
    backgroundColor: COLORS.dangerSoft,
    padding: 10,
  },
  errorText: { color: COLORS.danger, fontSize: 12, fontWeight: "700" },
  successBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "rgba(0,168,89,0.25)",
    backgroundColor: "rgba(0,168,89,0.1)",
    padding: 10,
  },
  successText: { color: "#008F4C", fontSize: 12, fontWeight: "700" },
  field: { gap: 6 },
  label: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  input: {
    height: 46,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
    paddingHorizontal: 14,
    fontSize: 14,
    fontWeight: "600",
    color: COLORS.primary,
  },
  charCount: {
    textAlign: "right",
    fontSize: 10,
    color: COLORS.textMuted,
    fontWeight: "600",
  },
  phoneLabelRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  lockedBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: COLORS.surfaceSubtle,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  lockedBadgeText: {
    color: COLORS.textMuted,
    fontSize: 10,
    fontWeight: "700",
  },
  lockedInput: {
    height: 46,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceMuted,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  lockedPhoneRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
  },
  lockedPhoneText: {
    color: COLORS.textMuted,
    fontSize: 14,
    fontWeight: "600",
    flexShrink: 1,
  },
  helperText: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: "500",
  },
  unverifiedBox: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#FDE68A",
    backgroundColor: "#FFFBEB",
    padding: 12,
    gap: 6,
  },
  unverifiedTitleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  unverifiedTitle: { color: "#92400E", fontSize: 13, fontWeight: "700" },
  unverifiedHint: { color: "#B45309", fontSize: 11, fontWeight: "500" },
  verifyBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    backgroundColor: "#25D366",
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 8,
    alignSelf: "flex-start",
    marginTop: 2,
  },
  verifyBtnText: { color: COLORS.white, fontSize: 11, fontWeight: "800" },
  actions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 8,
    paddingTop: 6,
  },
  cancelBtn: {
    height: 42,
    paddingHorizontal: 16,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: "center",
    justifyContent: "center",
  },
  cancelBtnText: { color: COLORS.primary, fontSize: 13, fontWeight: "700" },
  saveBtn: {
    height: 42,
    paddingHorizontal: 20,
    borderRadius: 12,
    backgroundColor: "#00A859",
    alignItems: "center",
    justifyContent: "center",
    minWidth: 110,
  },
  saveBtnText: { color: COLORS.white, fontSize: 13, fontWeight: "800" },
  disabled: { opacity: 0.6 },
});
