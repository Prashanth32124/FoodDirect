import { Redirect, Tabs } from "expo-router";
import {
  IndianRupee,
  LayoutDashboard,
  ReceiptText,
  ShieldCheck,
  UserCheck,
} from "lucide-react-native";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RoleHeaderRight } from "@/components/RoleHeaderRight";
import { useAuth } from "@/context/AuthContext";
import { usePreventAuthBack } from "@/hooks/usePreventAuthBack";
import { COLORS } from "@/lib/theme";

export default function AdminLayout() {
  const insets = useSafeAreaInsets();
  const { user, isLoading, isAuthenticated } = useAuth();
  const bottomPadding = Math.max(insets.bottom, 8);
  usePreventAuthBack();

  if (isLoading) {
    return (
      <View style={styles.loading}>
        <ActivityIndicator size="large" color={COLORS.accent} />
      </View>
    );
  }

  if (!isAuthenticated || !user) {
    return <Redirect href="/(auth)/login" />;
  }

  const isAdmin =
    user.admin_role === "ADMIN" || user.admin_role === "SUPER_ADMIN";
  if (!isAdmin) {
    return <Redirect href="/(customer)" />;
  }

  const isSuperAdmin = user.admin_role === "SUPER_ADMIN";

  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: COLORS.white },
        headerTintColor: COLORS.primary,
        headerTitleStyle: {
          fontWeight: "800",
          fontSize: 16,
          color: COLORS.primary,
          includeFontPadding: false,
        },
        headerShadowVisible: true,
        headerRight: () => <RoleHeaderRight variant="light" />,
        tabBarActiveTintColor: COLORS.accent,
        tabBarInactiveTintColor: COLORS.textMuted,
        tabBarStyle: {
          backgroundColor: COLORS.white,
          borderTopColor: COLORS.border,
          paddingTop: 6,
          paddingBottom: bottomPadding,
          height: 58 + bottomPadding,
        },
        tabBarLabelStyle: {
          fontSize: 10,
          fontWeight: "700",
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: "Overview",
          headerTitle: "Admin • Restaurants",
          tabBarIcon: ({ color, size }) => (
            <LayoutDashboard color={color} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="approvals"
        options={{
          title: "Approvals",
          headerTitle: "Partner Approvals",
          tabBarIcon: ({ color, size }) => (
            <UserCheck color={color} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="orders"
        options={{
          title: "Orders",
          headerTitle: "Admin • Live Orders",
          tabBarIcon: ({ color, size }) => (
            <ReceiptText color={color} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="finance"
        options={{
          title: "Finance",
          headerTitle: "Finance & Support",
          tabBarIcon: ({ color, size }) => (
            <IndianRupee color={color} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="admins"
        options={{
          title: "Admins",
          headerTitle: "Manage Admins",
          href: isSuperAdmin ? undefined : null,
          tabBarIcon: ({ color, size }) => (
            <ShieldCheck color={color} size={size} />
          ),
        }}
      />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: COLORS.white,
  },
});
