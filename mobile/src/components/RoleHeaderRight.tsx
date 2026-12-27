import { useRouter } from "expo-router";
import { LogOut } from "lucide-react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useAuth } from "@/context/AuthContext";
import { COLORS } from "@/lib/theme";

export function RoleHeaderRight() {
  const router = useRouter();
  const { user, signOut } = useAuth();

  const identityLabel = user?.full_name ?? user?.phone ?? "Guest";

  const handleSignOut = async () => {
    await signOut();
    router.replace("/(auth)/login");
  };

  return (
    <View style={styles.container}>
      <Text style={styles.identity} numberOfLines={1}>
        {identityLabel}
      </Text>
      <Pressable
        onPress={() => {
          void handleSignOut();
        }}
        style={styles.signOutBtn}
      >
        <LogOut size={14} color={COLORS.white} />
        <Text style={styles.signOutText}>Out</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginRight: 12,
    maxWidth: 180,
  },
  identity: {
    color: "rgba(255,255,255,0.88)",
    fontSize: 11,
    fontWeight: "600",
    flexShrink: 1,
  },
  signOutBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: "rgba(255,255,255,0.16)",
  },
  signOutText: {
    color: COLORS.white,
    fontSize: 11,
    fontWeight: "700",
  },
});
