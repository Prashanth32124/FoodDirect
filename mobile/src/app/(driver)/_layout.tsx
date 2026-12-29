import { Redirect, Tabs } from "expo-router";
import { Bike, IndianRupee, QrCode } from "lucide-react-native";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { PartnerVerificationGate } from "@/components/PartnerVerificationGate";
import { RoleHeaderRight } from "@/components/RoleHeaderRight";
import { useAuth } from "@/context/AuthContext";
import {
  DriverActiveOrderProvider,
  useDriverActiveOrder,
} from "@/context/DriverActiveOrderContext";
import { usePreventAuthBack } from "@/hooks/usePreventAuthBack";
import { COLORS } from "@/lib/theme";

function DriverHeaderRight() {
  const { activeOrderSummary } = useDriverActiveOrder();
  const reason = activeOrderSummary
    ? `Complete your active delivery (${activeOrderSummary.order_code}) before logging out.`
    : null;
  return <RoleHeaderRight variant="light" logoutBlockedReason={reason} />;
}

export default function DriverLayout() {
  const insets = useSafeAreaInsets();
  const { user, isLoading, isAuthenticated } = useAuth();
  const bottomPadding = Math.max(insets.bottom, 8);
  usePreventAuthBack();

  if (isLoading) {
    return (
      <View style={styles.loading}>
        <ActivityIndicator size="large" color={COLORS.primary} />
      </View>
    );
  }

  if (!isAuthenticated || !user) {
    return <Redirect href="/(auth)/login" />;
  }

  // Gate operational Driver screens, DriverActiveOrderProvider, and ALL
  // location permission/disclosure prompts until driver_status === 'APPROVED'.
  if (user.driver_status !== "APPROVED") {
    return (
      <PartnerVerificationGate
        partnerType="DRIVER"
        status={user.driver_status}
        rejectionReason={user.driver_rejection_reason}
      />
    );
  }

  return (
    <DriverActiveOrderProvider>
      <Tabs
        screenOptions={{
          headerStyle: { backgroundColor: COLORS.white },
          headerTintColor: COLORS.primary,
          headerTitleStyle: { fontWeight: "800", fontSize: 16, color: COLORS.primary, includeFontPadding: false },
          headerShadowVisible: true,
          headerRight: () => <DriverHeaderRight />,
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
            fontSize: 11,
            fontWeight: "600",
          },
        }}
      >
        <Tabs.Screen
          name="index"
          options={{
            title: "Trips",
            headerTitle: "Driver",
            tabBarIcon: ({ color, size }) => <Bike color={color} size={size} />,
          }}
        />
        <Tabs.Screen
          name="scan-qr"
          options={{
            title: "Scan QR",
            headerTitle: "Counter QR",
            tabBarIcon: ({ color, size }) => <QrCode color={color} size={size} />,
          }}
        />
        <Tabs.Screen
          name="earnings"
          options={{
            title: "Earnings",
            headerTitle: "Earnings",
            tabBarIcon: ({ color, size }) => (
              <IndianRupee color={color} size={size} />
            ),
          }}
        />
      </Tabs>
    </DriverActiveOrderProvider>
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
