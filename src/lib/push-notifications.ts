import "server-only";

import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";

export const EXPO_PUSH_ENDPOINT = "https://exp.host/--/api/v2/push/send";
const PUSH_TIMEOUT_MS = 3_000;

export interface ExpoPushMessage {
  to: string;
  title: string;
  body: string;
  sound?: "default";
  channelId?: string;
  priority?: "default" | "normal" | "high";
  data?: Record<string, unknown>;
}

export function scheduleNonBlocking(task: () => Promise<void>): void {
  const run = () => {
    void task().catch((err) => {
      console.warn("[FoodDirect][Push] background task error:", err);
    });
  };

  try {
    after(() => {
      return task().catch((err) => {
        console.warn("[FoodDirect][Push] after() task error:", err);
      });
    });
  } catch {
    run();
  }
}

export async function sendExpoPushMessages(
  messages: ExpoPushMessage[]
): Promise<boolean> {
  if (messages.length === 0) return false;

  try {
    const response = await fetch(EXPO_PUSH_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(messages),
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      console.warn("[FoodDirect][Push] Expo API non-OK response:", {
        status: response.status,
        body: text.slice(0, 200),
      });
      return false;
    }

    return true;
  } catch (err) {
    console.warn("[FoodDirect][Push] Failed to reach Expo Push API:", {
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

export async function fetchUserPushTokens(userId: string): Promise<string[]> {
  try {
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("user_push_tokens")
      .select("expo_push_token")
      .eq("user_id", userId);

    if (error || !Array.isArray(data)) {
      return [];
    }

    return data
      .map((row) => (row as { expo_push_token?: unknown }).expo_push_token)
      .filter(
        (token): token is string =>
          typeof token === "string" && token.trim().length > 0
      );
  } catch {
    return [];
  }
}

export async function notifyCustomerOutForDelivery(params: {
  orderId: string;
  orderCode: string;
  customerId: string;
}): Promise<boolean> {
  const tokens = await fetchUserPushTokens(params.customerId);
  if (tokens.length === 0) return false;

  const messages: ExpoPushMessage[] = tokens.map((to) => ({
    to,
    title: "Order picked up",
    body: "Order picked up — view packed order photo while rider is on the way",
    sound: "default",
    channelId: "delivery-updates",
    priority: "high",
    data: {
      orderId: params.orderId,
      orderCode: params.orderCode,
      event: "OUT_FOR_DELIVERY",
    },
  }));

  return sendExpoPushMessages(messages);
}

/**
 * SECURITY: NEVER include `delivery_otp` in arrival push notifications!
 * The customer must inspect their order and complete Path 1 or Path 2 first.
 */
export async function notifyCustomerDriverArrived(params: {
  orderId: string;
  orderCode: string;
  customerId: string;
}): Promise<boolean> {
  const tokens = await fetchUserPushTokens(params.customerId);
  if (tokens.length === 0) return false;

  const messages: ExpoPushMessage[] = tokens.map((to) => ({
    to,
    title: "Rider has arrived!",
    body: "Your rider has arrived at your doorstep! Open Food Direct to inspect your order and unlock your Delivery OTP.",
    sound: "default",
    channelId: "delivery-updates",
    priority: "high",
    data: {
      orderId: params.orderId,
      orderCode: params.orderCode,
      event: "DOORSTEP_VERIFICATION_READY",
    },
  }));

  return sendExpoPushMessages(messages);
}

export async function notifyDriverDoorstepDispute(params: {
  orderId: string;
  orderCode: string;
  driverId: string;
}): Promise<boolean> {
  const tokens = await fetchUserPushTokens(params.driverId);
  if (tokens.length === 0) return false;

  const messages: ExpoPushMessage[] = tokens.map((to) => ({
    to,
    title: "Customer reported an issue",
    body: "Customer reported an issue — take 1 photo of the opened bag and restaurant bill",
    sound: "default",
    channelId: "delivery-updates",
    priority: "high",
    data: {
      orderId: params.orderId,
      orderCode: params.orderCode,
      event: "DOORSTEP_DISPUTE_REPORTED",
    },
  }));

  return sendExpoPushMessages(messages);
}
