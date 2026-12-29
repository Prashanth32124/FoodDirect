import { useState } from "react";
import { useRouter } from "expo-router";
import {
  Bike,
  CheckCircle2,
  FileText,
  Headphones,
  Lock,
  LogOut,
  MessageCircle,
  Pencil,
  ShieldCheck,
  Shield,
  ShoppingBag,
  Store,
  Trash2,
  User,
  X,
} from "lucide-react-native";
import {
  Alert,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { DeleteAccountModal } from "@/components/DeleteAccountModal";
import { EditProfileModal } from "@/components/EditProfileModal";
import { WhatsAppVerifyModal } from "@/components/WhatsAppVerifyModal";
import { useAuth } from "@/context/AuthContext";
import { FSSAI_REG_NO, PRIVACY_URL, TERMS_URL } from "@/lib/support";
import { COLORS } from "@/lib/theme";

export function RoleHeaderRight({
  onOpenHelp,
  logoutBlockedReason,
  variant = "dark",
}: {
  onOpenHelp?: () => void;
  logoutBlockedReason?: string | null;
  variant?: "dark" | "light";
}) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user, signOut, refreshMe } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [deleteAccountOpen, setDeleteAccountOpen] = useState(false);
  const [phoneVerifyOpen, setPhoneVerifyOpen] = useState(false);

  const identityLabel = user?.full_name ?? user?.phone ?? "Guest";

  const handleSignOut = async () => {
    if (logoutBlockedReason) {
      setMenuOpen(false);
      Alert.alert("Logout Locked", logoutBlockedReason);
      return;
    }
    setMenuOpen(false);
    try {
      await signOut();
      router.replace("/(auth)/login");
    } catch (err) {
      Alert.alert(
        "Logout Locked",
        err instanceof Error
          ? err.message
          : "Complete your active delivery before logging out."
      );
    }
  };

  const isLight = variant === "light";
  const isAdmin =
    user?.admin_role === "ADMIN" || user?.admin_role === "SUPER_ADMIN";

  return (
    <View style={styles.container}>
      <Pressable
        onPress={() => setMenuOpen(true)}
        style={[styles.identityBtn, isLight && styles.identityBtnLight]}
        accessibilityLabel="Account menu"
      >
        <User size={13} color={isLight ? COLORS.primary : COLORS.white} />
        <Text
          style={[styles.identity, isLight && styles.identityLight]}
          numberOfLines={1}
        >
          {identityLabel}
        </Text>
      </Pressable>

      <Modal
        visible={menuOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setMenuOpen(false)}
      >
        <Pressable
          style={styles.backdrop}
          onPress={() => setMenuOpen(false)}
        >
          <Pressable
            style={[
              styles.sheet,
              { paddingBottom: Math.max(insets.bottom + 14, 28) },
            ]}
            onPress={(e) => e.stopPropagation()}
          >
            <View style={styles.sheetHeader}>
              <View style={styles.sheetIdentity}>
                <Text style={styles.sheetName} numberOfLines={1}>
                  {user?.full_name || "Food Direct Account"}
                </Text>
                {user && !user.phone_verified ? (
                  <Text style={styles.unverifiedText}>Phone not verified</Text>
                ) : (
                  <View style={styles.verifiedRow}>
                    {user?.phone_verified ? (
                      <CheckCircle2 size={12} color={COLORS.accent} />
                    ) : null}
                    <Text style={styles.sheetPhone}>
                      {user?.phone ?? "Guest session"}
                    </Text>
                  </View>
                )}
              </View>
              <Pressable
                onPress={() => setMenuOpen(false)}
                style={styles.closeBtn}
              >
                <X size={18} color={COLORS.primary} />
              </Pressable>
            </View>

            <ScrollView
              contentContainerStyle={styles.sheetList}
              showsVerticalScrollIndicator={false}
            >
              {/* Workspace Switcher — Customer access is ALWAYS visible & selectable */}
              {user ? (
                <View style={styles.workspaceBox}>
                  <Text style={styles.workspaceLabel}>SWITCH WORKSPACE</Text>
                  <Pressable
                    onPress={() => {
                      setMenuOpen(false);
                      router.replace("/(customer)");
                    }}
                    style={[styles.menuItem, styles.customerItem]}
                  >
                    <ShoppingBag size={18} color={COLORS.accent} />
                    <Text style={styles.customerItemText}>Customer Mode</Text>
                    <Text style={styles.openPill}>OPEN</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      setMenuOpen(false);
                      router.replace("/(driver)");
                    }}
                    style={styles.menuItem}
                  >
                    <Bike size={18} color={COLORS.primary} />
                    <Text style={styles.menuItemText}>Driver Partner</Text>
                    <Text style={styles.statusPill}>{user.driver_status}</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      setMenuOpen(false);
                      router.replace("/(merchant)");
                    }}
                    style={styles.menuItem}
                  >
                    <Store size={18} color={COLORS.primary} />
                    <Text style={styles.menuItemText}>Restaurant Partner</Text>
                    <Text style={styles.statusPill}>{user.merchant_status}</Text>
                  </Pressable>
                  {isAdmin ? (
                    <Pressable
                      onPress={() => {
                        setMenuOpen(false);
                        router.replace("/(admin)");
                      }}
                      style={[styles.menuItem, styles.adminItem]}
                    >
                      <Shield size={18} color={COLORS.white} />
                      <Text style={styles.adminItemText}>Admin Console</Text>
                      <Text style={styles.adminPill}>{user.admin_role}</Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}

              {user ? (
                <Pressable
                  onPress={() => {
                    setMenuOpen(false);
                    setEditProfileOpen(true);
                  }}
                  style={styles.menuItem}
                >
                  <Pencil size={18} color={COLORS.primary} />
                  <Text style={styles.menuItemText}>Edit Profile</Text>
                </Pressable>
              ) : null}

              {user && !user.phone_verified ? (
                <Pressable
                  onPress={() => {
                    setMenuOpen(false);
                    setPhoneVerifyOpen(true);
                  }}
                  style={[styles.menuItem, styles.verifyItem]}
                >
                  <MessageCircle size={18} color="#128C7E" />
                  <Text style={styles.verifyItemText}>
                    Verify Phone on WhatsApp (Free)
                  </Text>
                </Pressable>
              ) : null}

              {onOpenHelp ? (
                <Pressable
                  onPress={() => {
                    setMenuOpen(false);
                    onOpenHelp();
                  }}
                  style={styles.menuItem}
                >
                  <Headphones size={18} color={COLORS.accent} />
                  <Text style={styles.menuItemText}>Help &amp; Support</Text>
                </Pressable>
              ) : null}

              <Pressable
                onPress={() => {
                  setMenuOpen(false);
                  router.push("/(customer)/refund-policy");
                }}
                style={styles.menuItem}
              >
                <FileText size={18} color={COLORS.primary} />
                <Text style={styles.menuItemText}>
                  Refund &amp; Cancellation Policy
                </Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  setMenuOpen(false);
                  void Linking.openURL(PRIVACY_URL);
                }}
                style={styles.menuItem}
              >
                <ShieldCheck size={18} color={COLORS.accent} />
                <Text style={styles.menuItemText}>Privacy Policy</Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  setMenuOpen(false);
                  void Linking.openURL(TERMS_URL);
                }}
                style={styles.menuItem}
              >
                <FileText size={18} color={COLORS.textMuted} />
                <Text style={styles.menuItemText}>Terms &amp; Conditions</Text>
              </Pressable>

              {user ? (
                <Pressable
                  onPress={() => {
                    if (user.admin_role === "SUPER_ADMIN") {
                      setMenuOpen(false);
                      Alert.alert(
                        "Account Protected",
                        "The Super Admin account cannot be self-deleted."
                      );
                      return;
                    }
                    if (logoutBlockedReason) {
                      setMenuOpen(false);
                      Alert.alert(
                        "Active Delivery",
                        "Complete your active delivery before deleting your account."
                      );
                      return;
                    }
                    setMenuOpen(false);
                    setDeleteAccountOpen(true);
                  }}
                  style={styles.menuItem}
                >
                  <Trash2 size={18} color={COLORS.danger} />
                  <Text style={styles.deleteAccountText}>Delete Account</Text>
                </Pressable>
              ) : null}

              {logoutBlockedReason ? (
                <Text style={styles.lockHint}>{logoutBlockedReason}</Text>
              ) : null}

              <Pressable
                onPress={() => {
                  void handleSignOut();
                }}
                style={[
                  styles.menuItem,
                  logoutBlockedReason ? styles.lockedItem : styles.signOutItem,
                ]}
              >
                {logoutBlockedReason ? (
                  <Lock size={18} color={COLORS.warning} />
                ) : (
                  <LogOut size={18} color={COLORS.danger} />
                )}
                <Text
                  style={
                    logoutBlockedReason ? styles.lockedText : styles.signOutText
                  }
                >
                  {logoutBlockedReason ? "Sign Out (Locked)" : "Sign Out"}
                </Text>
              </Pressable>

              <Text style={styles.fssaiFoot}>
                FSSAI Reg. No.: {FSSAI_REG_NO}
              </Text>
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      <EditProfileModal
        visible={editProfileOpen}
        onClose={() => setEditProfileOpen(false)}
        onVerifyPhone={() => {
          setEditProfileOpen(false);
          setPhoneVerifyOpen(true);
        }}
      />

      <DeleteAccountModal
        visible={deleteAccountOpen}
        onClose={() => setDeleteAccountOpen(false)}
      />

      <WhatsAppVerifyModal
        visible={phoneVerifyOpen}
        triggerReason="profile"
        onClose={() => setPhoneVerifyOpen(false)}
        onVerified={async (phone) => {
          await refreshMe().catch(() => undefined);
          Alert.alert("Phone Verified", `Phone verified (${phone})`);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    maxWidth: 160,
  },
  identityBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.16)",
    maxWidth: 145,
  },
  identityBtnLight: {
    backgroundColor: COLORS.surfaceSubtle,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  identity: {
    color: "rgba(255,255,255,0.95)",
    fontSize: 11,
    fontWeight: "700",
    flexShrink: 1,
  },
  identityLight: {
    color: COLORS.primary,
  },
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.45)",
    justifyContent: "flex-end",
  },
  sheet: {
    backgroundColor: COLORS.white,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 18,
    maxHeight: "82%",
  },
  sheetList: {
    gap: 8,
  },
  sheetHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    marginBottom: 10,
  },
  sheetIdentity: { flex: 1, gap: 2 },
  sheetName: { color: COLORS.primary, fontSize: 15, fontWeight: "800" },
  sheetPhone: { color: COLORS.textMuted, fontSize: 12 },
  verifiedRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  unverifiedText: { color: "#B45309", fontSize: 12, fontWeight: "700" },
  workspaceBox: {
    gap: 6,
    paddingBottom: 8,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    marginBottom: 2,
  },
  workspaceLabel: {
    color: COLORS.textMuted,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.6,
    paddingHorizontal: 4,
  },
  customerItem: {
    backgroundColor: COLORS.accentSoft,
  },
  customerItemText: {
    flex: 1,
    color: COLORS.accent,
    fontSize: 14,
    fontWeight: "800",
  },
  openPill: {
    fontSize: 9,
    fontWeight: "800",
    color: COLORS.accent,
    backgroundColor: COLORS.white,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 999,
  },
  statusPill: {
    fontSize: 9,
    fontWeight: "800",
    color: COLORS.textMuted,
    backgroundColor: COLORS.white,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 999,
  },
  adminItem: {
    backgroundColor: COLORS.primary,
  },
  adminItemText: {
    flex: 1,
    color: COLORS.white,
    fontSize: 14,
    fontWeight: "800",
  },
  adminPill: {
    fontSize: 9,
    fontWeight: "800",
    color: COLORS.primary,
    backgroundColor: COLORS.accentLight,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 999,
  },
  fssaiFoot: {
    fontSize: 10,
    color: COLORS.textSubtle,
    textAlign: "center",
    fontWeight: "600",
    paddingTop: 6,
  },
  verifyItem: { backgroundColor: "rgba(37,211,102,0.12)" },
  verifyItemText: { color: "#128C7E", fontSize: 14, fontWeight: "800" },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: COLORS.surfaceSubtle,
    alignItems: "center",
    justifyContent: "center",
  },
  menuItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 10,
    borderRadius: 12,
    backgroundColor: COLORS.surfaceMuted,
  },
  menuItemText: { flex: 1, color: COLORS.primary, fontSize: 14, fontWeight: "700" },
  deleteAccountText: { color: COLORS.danger, fontSize: 14, fontWeight: "700" },
  signOutItem: {
    backgroundColor: COLORS.dangerSoft,
    marginTop: 4,
  },
  signOutText: { color: COLORS.danger, fontSize: 14, fontWeight: "800" },
  lockHint: {
    color: COLORS.warning,
    fontSize: 11,
    fontWeight: "600",
    paddingHorizontal: 6,
  },
  lockedItem: {
    backgroundColor: COLORS.warningSoft,
    marginTop: 4,
  },
  lockedText: { color: COLORS.warning, fontSize: 14, fontWeight: "800" },
});
