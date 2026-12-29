import { Redirect, Stack } from "expo-router";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { PartnerVerificationGate } from "@/components/PartnerVerificationGate";
import { RoleHeaderRight } from "@/components/RoleHeaderRight";
import { useAuth } from "@/context/AuthContext";
import { usePreventAuthBack } from "@/hooks/usePreventAuthBack";
import { COLORS } from "@/lib/theme";

export default function MerchantLayout() {
  const { user, isLoading, isAuthenticated } = useAuth();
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

  if (user.merchant_status !== "APPROVED") {
    return (
      <PartnerVerificationGate
        partnerType="MERCHANT"
        status={user.merchant_status}
        rejectionReason={user.merchant_rejection_reason}
      />
    );
  }

  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: COLORS.white },
        headerTintColor: COLORS.primary,
        headerTitleStyle: { fontWeight: "800", fontSize: 16, color: COLORS.primary },
        headerShadowVisible: true,
        headerRight: () => <RoleHeaderRight variant="light" />,
      }}
    >
      <Stack.Screen name="index" options={{ headerTitle: "Merchant" }} />
    </Stack>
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
