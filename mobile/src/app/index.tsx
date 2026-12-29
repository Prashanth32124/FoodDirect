import { Redirect } from "expo-router";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { useAuth } from "@/context/AuthContext";
import { COLORS } from "@/lib/theme";

export default function IndexScreen() {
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

  if (user.role === "driver" && user.driver_status === "APPROVED") {
    return <Redirect href="/(driver)" />;
  }

  if (user.role === "merchant" && user.merchant_status === "APPROVED") {
    return <Redirect href="/(merchant)" />;
  }

  return <Redirect href="/(customer)" />;
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: COLORS.white,
  },
});
