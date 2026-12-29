import { useEffect, useRef, useState } from "react";
import { Redirect, Tabs, useRouter } from "expo-router";
import {
  ArrowLeft,
  Headphones,
  ReceiptText,
  UtensilsCrossed,
  Wallet,
} from "lucide-react-native";
import { ActivityIndicator, Alert, Image, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ActiveOrderStickyBanner } from "@/components/ActiveOrderStickyBanner";
import { HelpSupportModal } from "@/components/HelpSupportModal";
import { RoleHeaderRight } from "@/components/RoleHeaderRight";
import { WhatsAppVerifyModal } from "@/components/WhatsAppVerifyModal";
import {
  ActiveOrderProvider,
  useActiveOrder,
} from "@/context/ActiveOrderContext";
import { useAuth } from "@/context/AuthContext";
import { CartProvider } from "@/context/CartContext";
import { usePreventAuthBack } from "@/hooks/usePreventAuthBack";
import { COLORS } from "@/lib/theme";

function HeaderBackButton() {
  const router = useRouter();
  return (
    <Pressable
      onPress={() => {
        if (router.canGoBack()) {
          router.back();
        } else {
          router.replace("/(customer)");
        }
      }}
      style={styles.backBtn}
    >
      <ArrowLeft size={20} color={COLORS.primary} />
    </Pressable>
  );
}

function CustomerHeader({
  title,
  showBack,
  showRoleRight,
  routeName,
  routeOrderId,
}: {
  title: string;
  showBack?: boolean;
  showRoleRight?: boolean;
  routeName: string;
  routeOrderId?: string;
}) {
  const insets = useSafeAreaInsets();
  const { user, refreshMe } = useAuth();
  const { activeOrder, driverLocation } = useActiveOrder();
  const [helpOpen, setHelpOpen] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const autoPromptedUserRef = useRef<string | null>(null);

  useEffect(() => {
    if (
      user &&
      !user.phone_verified &&
      autoPromptedUserRef.current !== user.id
    ) {
      autoPromptedUserRef.current = user.id;
      setVerifyOpen(true);
    }
  }, [user?.id, user?.phone_verified]);

  const hideBanner =
    !activeOrder ||
    (routeName === "order/[id]" && routeOrderId === activeOrder.id);

  return (
    <View style={styles.headerWrapper}>
      <View style={[styles.headerBar, { paddingTop: insets.top }]}>
        <View style={styles.headerLeft}>
          {showBack ? (
            <HeaderBackButton />
          ) : (
            <View style={styles.headerLogoWrap}>
              <Image
                source={require("../../../assets/images/logo-mark.png")}
                style={styles.headerLogo}
                resizeMode="contain"
              />
            </View>
          )}
          <Text style={styles.headerTitle} numberOfLines={1}>
            {title}
          </Text>
        </View>
        <View style={styles.headerRightGroup}>
          <Pressable
            onPress={() => setHelpOpen(true)}
            style={styles.helpPill}
            accessibilityLabel="Help & Support"
          >
            <Headphones size={13} color={COLORS.white} />
            <Text style={styles.helpPillText}>Help</Text>
          </Pressable>
          {showRoleRight ? (
            <RoleHeaderRight variant="light" onOpenHelp={() => setHelpOpen(true)} />
          ) : null}
        </View>
      </View>
      {!hideBanner && activeOrder ? (
        <ActiveOrderStickyBanner
          order={activeOrder}
          driverLocation={driverLocation}
        />
      ) : null}
      <HelpSupportModal
        visible={helpOpen}
        onClose={() => setHelpOpen(false)}
      />
      <WhatsAppVerifyModal
        visible={verifyOpen}
        triggerReason="profile"
        onClose={() => setVerifyOpen(false)}
        onVerified={async (phone) => {
          await refreshMe().catch(() => undefined);
          Alert.alert(
            "Phone Verified",
            `Phone verified (${phone}). Checkout is now unlocked!`
          );
        }}
      />
    </View>
  );
}

export default function CustomerLayout() {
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

  // Customer mode is ALWAYS open immediately to every authenticated user
  // (including PENDING / REJECTED / SUSPENDED / APPROVED partners & admins).

  return (
    <CartProvider>
      <ActiveOrderProvider>
        <Tabs
          screenOptions={({ route }) => {
            const params = route.params as { id?: string | string[] } | undefined;
            const routeOrderId = Array.isArray(params?.id)
              ? params.id[0]
              : params?.id;
            return {
              headerStyle: { backgroundColor: COLORS.primary },
              headerTintColor: COLORS.white,
              headerTitleStyle: { fontWeight: "700", fontSize: 16 },
              header: ({ options }) => (
                <CustomerHeader
                  title={
                    typeof options.headerTitle === "string"
                      ? options.headerTitle
                      : typeof options.title === "string"
                        ? options.title
                        : "Food Direct"
                  }
                  showBack={Boolean(options.headerLeft)}
                  showRoleRight={options.headerRight !== undefined ? Boolean(options.headerRight({ canGoBack: false })) : true}
                  routeName={route.name}
                  routeOrderId={routeOrderId}
                />
              ),
              headerRight: () => <RoleHeaderRight />,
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
            };
          }}
        >
        <Tabs.Screen
          name="index"
          options={{
            title: "Explore",
            headerTitle: "Customer",
            tabBarIcon: ({ color, size }) => (
              <UtensilsCrossed color={color} size={size} />
            ),
          }}
        />
        <Tabs.Screen
          name="orders"
          options={{
            title: "Orders",
            headerTitle: "My Orders",
            tabBarIcon: ({ color, size }) => (
              <ReceiptText color={color} size={size} />
            ),
          }}
        />
        <Tabs.Screen
          name="wallet"
          options={{
            title: "Credits",
            headerTitle: "Refund Credits",
            tabBarIcon: ({ color, size }) => (
              <Wallet color={color} size={size} />
            ),
          }}
        />
        {/* Hidden screens: hide tab bar so sticky bottom CTAs never collide on Android (Tweak #3) */}
        <Tabs.Screen
          name="restaurant/[id]"
          options={{
            href: null,
            headerTitle: "Dine-In Menu",
            headerLeft: () => <HeaderBackButton />,
            headerRight: () => null,
            tabBarStyle: { display: "none" },
          }}
        />
        <Tabs.Screen
          name="checkout"
          options={{
            href: null,
            headerTitle: "Checkout Quote",
            headerLeft: () => <HeaderBackButton />,
            headerRight: () => null,
            tabBarStyle: { display: "none" },
          }}
        />
        <Tabs.Screen
          name="order/[id]"
          options={{
            href: null,
            headerTitle: "Order Status",
            headerLeft: () => <HeaderBackButton />,
            headerRight: () => null,
            tabBarStyle: { display: "none" },
          }}
        />
        <Tabs.Screen
          name="refund-policy"
          options={{
            href: null,
            headerTitle: "Refund & Policy",
            headerLeft: () => <HeaderBackButton />,
            headerRight: () => null,
            tabBarStyle: { display: "none" },
          }}
        />
        </Tabs>
      </ActiveOrderProvider>
    </CartProvider>
  );
}

const styles = StyleSheet.create({
  headerWrapper: {
    backgroundColor: COLORS.white,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  headerBar: {
    backgroundColor: COLORS.white,
    minHeight: 54,
    paddingHorizontal: 14,
    paddingBottom: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
  },
  headerLogoWrap: {
    width: 30,
    height: 30,
    borderRadius: 7,
    overflow: "hidden",
    backgroundColor: COLORS.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  headerLogo: {
    width: 30,
    height: 30,
  },
  headerTitle: {
    color: COLORS.primary,
    fontSize: 16,
    fontWeight: "800",
    includeFontPadding: false,
    textAlignVertical: "center",
  },
  headerRightGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  helpPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: COLORS.accent,
  },
  helpPillText: {
    color: COLORS.white,
    fontSize: 11,
    fontWeight: "800",
    includeFontPadding: false,
    textAlignVertical: "center",
  },
  backBtn: {
    padding: 4,
  },
  loading: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: COLORS.white,
  },
});
