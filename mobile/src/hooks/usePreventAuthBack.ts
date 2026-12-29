import { useEffect } from "react";
import { useNavigation } from "expo-router";
import { BackHandler, Platform } from "react-native";

const AUTH_ROUTE_NAMES = new Set(["(auth)", "index", "auth/callback"]);

/**
 * Prevents Android hardware Back from popping an authenticated root screen
 * back onto /(auth)/login. Normal in-app back navigation inside the
 * authenticated navigator still works untouched.
 */
export function usePreventAuthBack(): void {
  const navigation = useNavigation();

  useEffect(() => {
    if (Platform.OS !== "android") return;

    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        if (navigation.canGoBack()) {
          return false;
        }

        const parentState = navigation.getParent()?.getState();
        if (parentState && Array.isArray(parentState.routes) && parentState.index > 0) {
          const prevRoute = parentState.routes[parentState.index - 1];
          if (prevRoute && AUTH_ROUTE_NAMES.has(prevRoute.name)) {
            BackHandler.exitApp();
            return true;
          }
          return false;
        }

        BackHandler.exitApp();
        return true;
      }
    );

    return () => subscription.remove();
  }, [navigation]);
}
