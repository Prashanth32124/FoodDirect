import { Redirect, Stack } from "expo-router";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { RoleHeaderRight } from "@/components/RoleHeaderRight";
import { useAuth } from "@/context/AuthContext";
import { COLORS } from "@/lib/theme";

export default function MerchantLayout() {
  const { user, isLoading, isAuthenticated } = useAuth();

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

  if (user.role !== "merchant") {
    if (user.role === "driver") {
      return <Redirect href="/(driver)" />;
    }
    return <Redirect href="/(customer)" />;
  }

  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: COLORS.primary },
        headerTintColor: COLORS.white,
        headerTitleStyle: { fontWeight: "700", fontSize: 16 },
        headerRight: () => <RoleHeaderRight />,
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
