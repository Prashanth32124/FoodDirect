import "server-only";

import { formatINR } from "@/lib/money";
import { createAdminClient } from "@/lib/supabase/admin";

export interface NotifyMerchantOrderParams {
  restaurantName: string;
  ownerPhone: string;
  orderCode: string;
  foodSubtotalPaise: number;
  itemSummary: string;
  deadlineIso: string | null;
}

/**
 * Sends a new-order alert to the merchant via Meta WhatsApp Cloud API (v21.0)
 * when WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID are configured.
 * Otherwise logs a structured dev preview without throwing or blocking transitions.
 */
export async function notifyMerchantNewOrder(
  params: NotifyMerchantOrderParams
): Promise<void> {
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  const payoutText = formatINR(params.foodSubtotalPaise);

  const messageText = [
    `New Food Direct Order: ${params.orderCode}`,
    `Kitchen: ${params.restaurantName}`,
    `Items: ${params.itemSummary}`,
    `₹0 Commission Payout: ${payoutText}`,
    params.deadlineIso ? `Confirm before: ${params.deadlineIso}` : "",
    "Open the Food Direct Merchant app to confirm availability.",
  ]
    .filter(Boolean)
    .join("\n");

  if (!accessToken || !phoneNumberId) {
    console.info("[FoodDirect][WhatsApp:dev]", {
      to: params.ownerPhone,
      orderCode: params.orderCode,
      restaurant: params.restaurantName,
      payout: payoutText,
      items: params.itemSummary,
      deadlineIso: params.deadlineIso,
    });
    return;
  }

  try {
    const recipient = params.ownerPhone.replace(/\D/g, "");
    const response = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: recipient,
          type: "text",
          text: {
            body: messageText,
          },
        }),
        signal: AbortSignal.timeout(5000),
      }
    );

    if (!response.ok) {
      const errBody = await response.text().catch(() => "");
      console.warn("[FoodDirect][WhatsApp] Non-OK response:", {
        status: response.status,
        orderCode: params.orderCode,
        body: errBody.slice(0, 200),
      });
    }
  } catch (err) {
    console.warn("[FoodDirect][WhatsApp] Failed to send alert:", {
      orderCode: params.orderCode,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Loads order details and triggers notifyMerchantNewOrder.
 * Designed for fire-and-forget invocation — never throws or blocks payment transitions.
 */
export async function dispatchMerchantNewOrderAlert(
  orderId: string
): Promise<void> {
  try {
    const admin = createAdminClient();
    const { data: order } = await admin
      .from("orders")
      .select(
        "id, order_code, restaurant_id, food_base_paise, food_subtotal_paise, merchant_deadline_at"
      )
      .eq("id", orderId)
      .maybeSingle();

    if (!order) {
      return;
    }

    const [{ data: restaurant }, { data: items }] = await Promise.all([
      admin
        .from("restaurants")
        .select("name, owner_user_id")
        .eq("id", order.restaurant_id as string)
        .maybeSingle(),
      admin
        .from("order_items")
        .select("item_name_snapshot, qty")
        .eq("order_id", orderId),
    ]);

    if (!restaurant) {
      return;
    }

    const { data: owner } = await admin
      .from("users")
      .select("phone")
      .eq("id", restaurant.owner_user_id as string)
      .maybeSingle();

    const itemSummary =
      ((items ?? []) as { item_name_snapshot: string; qty: number }[])
        .map((i) => `${i.qty}x ${i.item_name_snapshot}`)
        .join(", ") || "Order items";

    const merchantPayoutPaise =
      typeof order.food_base_paise === "number" && order.food_base_paise > 0
        ? order.food_base_paise
        : (order.food_subtotal_paise as number);

    await notifyMerchantNewOrder({
      restaurantName: restaurant.name as string,
      ownerPhone: (owner?.phone as string | undefined) ?? "unknown",
      orderCode: order.order_code as string,
      foodSubtotalPaise: merchantPayoutPaise,
      itemSummary,
      deadlineIso: (order.merchant_deadline_at as string | null) ?? null,
    });
  } catch (err) {
    console.warn("[FoodDirect][Notify] dispatchMerchantNewOrderAlert error:", {
      orderId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
