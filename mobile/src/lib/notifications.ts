import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

import { apiPost } from "@/lib/api";

export const DELIVERY_CHANNEL_ID = "delivery-updates";

// Show foreground banners + play sound when the app is open
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

/**
 * Registers the Android high-importance delivery channel, requests notification
 * permission gracefully, fetches the Expo Push Token when supported, and upserts
 * it to `POST /api/me/push-token`.
 * Never throws so emulators, denied permissions, or unlinked EAS builds stay smooth.
 */
export async function registerForPushNotificationsAsync(): Promise<
  string | null
> {
  if (Platform.OS === "web") {
    return null;
  }

  try {
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync(DELIVERY_CHANNEL_ID, {
        name: "Delivery Updates",
        description:
          "Alerts when your order is picked up and when your rider arrives.",
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 250, 200, 250],
        lightColor: "#00A859",
        sound: "default",
      });
    }

    if (!Device.isDevice) {
      return null;
    }

    const { status: existingStatus } =
      await Notifications.getPermissionsAsync();
    let finalStatus = existingStatus;

    if (existingStatus !== "granted") {
      const { status } = await Notifications.requestPermissionsAsync();
      finalStatus = status;
    }

    if (finalStatus !== "granted") {
      return null;
    }

    const projectId =
      Constants.expoConfig?.extra?.eas?.projectId ??
      Constants.easConfig?.projectId;

    const tokenResult = projectId
      ? await Notifications.getExpoPushTokenAsync({ projectId })
      : await Notifications.getExpoPushTokenAsync();

    const expoPushToken = tokenResult?.data?.trim();
    if (!expoPushToken) {
      return null;
    }

    await apiPost("/api/me/push-token", {
      expo_push_token: expoPushToken,
      platform: Platform.OS === "ios" ? "ios" : "android",
    });

    return expoPushToken;
  } catch {
    return null;
  }
}
