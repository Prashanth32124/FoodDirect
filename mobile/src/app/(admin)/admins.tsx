import { useCallback, useEffect, useState } from "react";
import { Lock, ShieldCheck, Trash2, UserPlus } from "lucide-react-native";
import {
  ActivityIndicator,
  Alert,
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

import { useAuth } from "@/context/AuthContext";
import { apiDelete, apiGet, apiPost } from "@/lib/api";
import { COLORS } from "@/lib/theme";

const adminsResponseSchema = z.object({
  admins: z.array(
    z.object({
      id: z.string(),
      phone: z.string(),
      email: z.string().nullable().optional(),
      full_name: z.string().nullable(),
      role: z.string(),
      admin_role: z.enum(["ADMIN", "SUPER_ADMIN"]),
      is_active: z.boolean(),
      created_at: z.string(),
    })
  ),
  pending_invites: z.array(
    z.object({
      id: z.string(),
      email: z.string(),
      admin_role: z.string(),
      status: z.string(),
      created_at: z.string(),
    })
  ),
});

type AdminRow = z.infer<typeof adminsResponseSchema>["admins"][number];
type InviteRow = z.infer<typeof adminsResponseSchema>["pending_invites"][number];

export default function AdminManageAdminsScreen() {
  const { user } = useAuth();
  const isSuperAdmin = user?.admin_role === "SUPER_ADMIN";

  const [admins, setAdmins] = useState<AdminRow[]>([]);
  const [invites, setInvites] = useState<InviteRow[]>([]);
  const [emailInput, setEmailInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadAdmins = useCallback(
    async (isRefresh = false) => {
      if (!isSuperAdmin) {
        setLoading(false);
        return;
      }
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await apiGet("/api/admin/admins", {
          schema: adminsResponseSchema,
        });
        setAdmins(res.admins);
        setInvites(res.pending_invites);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Could not load admins."
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [isSuperAdmin]
  );

  useEffect(() => {
    void loadAdmins(false);
  }, [loadAdmins]);

  const handleAddAdmin = async () => {
    const email = emailInput.trim().toLowerCase();
    if (!email.includes("@")) {
      Alert.alert("Invalid Email", "Enter a valid Google account email.");
      return;
    }
    setBusy(true);
    try {
      const res = await apiPost<{ mode: string }>("/api/admin/admins", { email });
      setEmailInput("");
      await loadAdmins(true);
      Alert.alert(
        res.mode === "PROMOTED_EXISTING" ? "Admin Promoted" : "Invite Saved",
        res.mode === "PROMOTED_EXISTING"
          ? `${email} now has Admin access.`
          : `${email} will get Admin access on their next Google Sign-In.`
      );
    } catch (err) {
      Alert.alert(
        "Failed to Add Admin",
        err instanceof Error ? err.message : "Please try again."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = (idOrEmail: string, label: string) => {
    Alert.alert(
      "Revoke Admin Access?",
      `Remove Admin privileges for ${label}?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Revoke",
          style: "destructive",
          onPress: () => {
            void (async () => {
              setBusy(true);
              try {
                await apiDelete(
                  `/api/admin/admins/${encodeURIComponent(idOrEmail)}`
                );
                await loadAdmins(true);
              } catch (err) {
                Alert.alert(
                  "Revoke Failed",
                  err instanceof Error ? err.message : "Please try again."
                );
              } finally {
                setBusy(false);
              }
            })();
          },
        },
      ]
    );
  };

  if (!isSuperAdmin) {
    return (
      <SafeAreaView style={styles.center}>
        <Lock size={28} color={COLORS.primary} />
        <Text style={styles.emptyTitle}>Super Admin Access Required</Text>
        <Text style={styles.mutedSmall}>
          Only the Super Admin can invite or revoke admin accounts.
        </Text>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right"]}>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void loadAdmins(true)}
            colors={[COLORS.accent]}
            tintColor={COLORS.accent}
          />
        }
      >
        {/* Invite / Promote Card */}
        <View style={styles.card}>
          <View style={styles.row}>
            <UserPlus size={18} color={COLORS.accent} />
            <Text style={styles.cardTitle}>Add Admin by Email</Text>
          </View>
          <Text style={styles.mutedSmall}>
            Promotes existing users immediately, or stores a pending invite for
            their next Google Sign-In.
          </Text>
          <TextInput
            value={emailInput}
            onChangeText={setEmailInput}
            placeholder="teammate@example.com"
            placeholderTextColor={COLORS.textSubtle}
            keyboardType="email-address"
            autoCapitalize="none"
            style={styles.input}
          />
          <Pressable
            disabled={busy || !emailInput.trim()}
            onPress={() => void handleAddAdmin()}
            style={[
              styles.addBtn,
              (busy || !emailInput.trim()) && styles.btnDisabled,
            ]}
          >
            {busy ? (
              <ActivityIndicator size="small" color={COLORS.white} />
            ) : (
              <Text style={styles.addBtnText}>Grant Admin Access</Text>
            )}
          </Pressable>
        </View>

        {error ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : null}

        {loading ? (
          <ActivityIndicator
            color={COLORS.accent}
            style={{ marginVertical: 20 }}
          />
        ) : (
          <>
            <Text style={styles.sectionTitle}>
              Active Admins ({admins.length})
            </Text>
            {admins.map((a) => {
              const isLocked = a.admin_role === "SUPER_ADMIN";
              return (
                <View key={a.id} style={styles.rowCard}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <View style={styles.row}>
                      <ShieldCheck
                        size={15}
                        color={isLocked ? COLORS.primary : COLORS.accent}
                      />
                      <Text style={styles.name}>
                        {a.full_name || a.email || a.phone}
                      </Text>
                    </View>
                    <Text style={styles.mutedSmall} selectable>
                      {a.email ?? a.phone}
                    </Text>
                  </View>
                  <View style={{ alignItems: "flex-end", gap: 6 }}>
                    <View
                      style={[
                        styles.rolePill,
                        isLocked ? styles.superPill : styles.adminPill,
                      ]}
                    >
                      <Text
                        style={[
                          styles.rolePillText,
                          isLocked
                            ? styles.superPillText
                            : styles.adminPillText,
                        ]}
                      >
                        {isLocked ? "SUPER_ADMIN • LOCKED" : "ADMIN"}
                      </Text>
                    </View>
                    {!isLocked ? (
                      <Pressable
                        disabled={busy}
                        onPress={() =>
                          handleRevoke(a.id, a.email ?? a.full_name ?? a.phone)
                        }
                        style={styles.revokeBtn}
                      >
                        <Trash2 size={12} color={COLORS.danger} />
                        <Text style={styles.revokeText}>Revoke</Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              );
            })}

            <Text style={styles.sectionTitle}>
              Pending Invites ({invites.length})
            </Text>
            {invites.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.mutedSmall}>No pending invites.</Text>
              </View>
            ) : (
              invites.map((inv) => (
                <View key={inv.id} style={styles.rowCard}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={styles.name} selectable>
                      {inv.email}
                    </Text>
                    <Text style={styles.mutedSmall}>
                      Invited {new Date(inv.created_at).toLocaleDateString()}
                    </Text>
                  </View>
                  <View style={{ alignItems: "flex-end", gap: 6 }}>
                    <View style={styles.pendingPill}>
                      <Text style={styles.pendingPillText}>PENDING</Text>
                    </View>
                    <Pressable
                      disabled={busy}
                      onPress={() => handleRevoke(inv.email, inv.email)}
                      style={styles.revokeBtn}
                    >
                      <Trash2 size={12} color={COLORS.danger} />
                      <Text style={styles.revokeText}>Revoke</Text>
                    </Pressable>
                  </View>
                </View>
              ))
            )}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: COLORS.background },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    gap: 8,
    backgroundColor: COLORS.background,
  },
  content: { padding: 16, gap: 12, paddingBottom: 32 },
  row: { flexDirection: "row", alignItems: "center", gap: 6 },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
    padding: 14,
    gap: 10,
  },
  cardTitle: { fontSize: 15, fontWeight: "800", color: COLORS.text },
  mutedSmall: { fontSize: 12, color: COLORS.textMuted },
  input: {
    height: 44,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    backgroundColor: COLORS.surfaceMuted,
    paddingHorizontal: 12,
    color: COLORS.text,
    fontSize: 14,
  },
  addBtn: {
    height: 42,
    borderRadius: 10,
    backgroundColor: COLORS.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  addBtnText: { color: COLORS.white, fontSize: 13, fontWeight: "800" },
  btnDisabled: { opacity: 0.45 },
  errorBox: {
    backgroundColor: COLORS.dangerSoft,
    borderRadius: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: COLORS.danger,
  },
  errorText: { fontSize: 12, color: COLORS.danger, fontWeight: "600" },
  sectionTitle: { fontSize: 14, fontWeight: "800", color: COLORS.text, marginTop: 4 },
  rowCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
    padding: 13,
  },
  name: { fontSize: 14, fontWeight: "800", color: COLORS.text },
  rolePill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  superPill: { backgroundColor: COLORS.primary },
  adminPill: { backgroundColor: COLORS.accentSoft },
  rolePillText: { fontSize: 9, fontWeight: "800" },
  superPillText: { color: COLORS.white },
  adminPillText: { color: COLORS.accentDark },
  pendingPill: {
    backgroundColor: COLORS.warningSoft,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  pendingPillText: { fontSize: 9, fontWeight: "800", color: COLORS.warning },
  revokeBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: COLORS.dangerSoft,
  },
  revokeText: { fontSize: 11, fontWeight: "800", color: COLORS.danger },
  emptyCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceSubtle,
    padding: 18,
    alignItems: "center",
  },
  emptyTitle: { fontSize: 16, fontWeight: "800", color: COLORS.text },
});
