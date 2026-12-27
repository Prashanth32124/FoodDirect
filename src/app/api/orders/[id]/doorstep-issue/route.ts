import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { broadcastOrderEvent } from "@/lib/orders/driver-arrival";
import {
  notifyDriverDoorstepDispute,
  scheduleNonBlocking,
} from "@/lib/push-notifications";
import { createAdminClient } from "@/lib/supabase/admin";
import type {
  DoorstepDisputeItem,
  DoorstepDisputeJson,
  HandoverMode,
  OrderStatus,
} from "@/types/database";

const uuidSchema = z.string().uuid();
const doorstepIssueSchema = z.object({
  action: z.enum(["PARTIAL_REFUND", "FULL_REJECT"]),
  affected_item_ids: z.array(z.string().uuid()).default([]),
  notes: z.string().trim().max(400).optional(),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Path 2 Step 1 — Item Missing / Damaged (`DOORSTEP_ISSUE_OTP`):
 * Customer reports affected items and chooses PARTIAL_REFUND or FULL_REJECT.
 * Triggers a real-time 1-tap prompt on the Driver App to take 1 open-bag photo.
 * OTP stays strictly WITHHELD (`otp_unlocked_at = null`) until driver uploads Photo 3.
 */
export async function POST(request: Request, context: RouteContext) {
  try {
    const user = await requireRole(request, ["customer"]);

    const { id } = await context.params;
    const validId = uuidSchema.safeParse(id);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid order ID (must be UUID).", code: "INVALID_ID" },
        { status: 400 }
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body.", code: "INVALID_JSON" },
        { status: 400 }
      );
    }

    const parsed = doorstepIssueSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid doorstep issue payload.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: orderData, error: fetchError } = await admin
      .from("orders")
      .select(
        "id, order_code, customer_id, driver_id, status, handover_photo_url, handover_mode"
      )
      .eq("id", validId.data)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json(
        { error: fetchError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const order = orderData as {
      id: string;
      order_code: string;
      customer_id: string;
      driver_id: string | null;
      status: OrderStatus;
      handover_photo_url?: string | null;
      handover_mode?: HandoverMode | null;
    } | null;

    if (!order) {
      return NextResponse.json(
        { error: "Order not found.", code: "ORDER_NOT_FOUND" },
        { status: 404 }
      );
    }

    if (order.customer_id !== user.id) {
      return NextResponse.json(
        { error: "Order not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    if (order.status !== "OUT_FOR_DELIVERY") {
      return NextResponse.json(
        {
          error: "Order must be OUT_FOR_DELIVERY to report a doorstep issue.",
          code: "INVALID_ORDER_STATE",
        },
        { status: 409 }
      );
    }

    if (!order.handover_photo_url) {
      return NextResponse.json(
        {
          error:
            "Waiting for your delivery partner to capture the doorstep handover photo first.",
          code: "HANDOVER_PHOTO_REQUIRED",
        },
        { status: 409 }
      );
    }

    if (
      order.handover_mode === "ALL_ITEMS_CONFIRMED" ||
      order.handover_mode === "GATE_DROP_WAIVED"
    ) {
      return NextResponse.json(
        {
          error: `Cannot report a doorstep issue after handover mode is locked to ${order.handover_mode}.`,
          code: "HANDOVER_MODE_LOCKED",
        },
        { status: 409 }
      );
    }

    const { data: orderItems } = await admin
      .from("order_items")
      .select("id, menu_item_id, item_name_snapshot, qty, unit_price_paise")
      .eq("order_id", order.id);

    const allItems = (orderItems ?? []) as Array<{
      id: string;
      menu_item_id: string;
      item_name_snapshot: string;
      qty: number;
      unit_price_paise: number;
    }>;

    let selectedItems: DoorstepDisputeItem[];
    if (parsed.data.action === "FULL_REJECT") {
      selectedItems = allItems.map((item) => ({
        order_item_id: item.id,
        menu_item_id: item.menu_item_id,
        item_name: item.item_name_snapshot,
        qty: item.qty,
        unit_price_paise: item.unit_price_paise,
      }));
    } else {
      const idSet = new Set(parsed.data.affected_item_ids);
      selectedItems = allItems
        .filter((item) => idSet.has(item.id) || idSet.has(item.menu_item_id))
        .map((item) => ({
          order_item_id: item.id,
          menu_item_id: item.menu_item_id,
          item_name: item.item_name_snapshot,
          qty: item.qty,
          unit_price_paise: item.unit_price_paise,
        }));

      if (selectedItems.length === 0) {
        return NextResponse.json(
          {
            error: "Select at least one missing or damaged item.",
            code: "AFFECTED_ITEMS_REQUIRED",
          },
          { status: 400 }
        );
      }
    }

    const reportedAtIso = new Date().toISOString();
    const disputeJson: DoorstepDisputeJson = {
      action: parsed.data.action,
      affected_items: selectedItems,
      reported_at: reportedAtIso,
      notes: parsed.data.notes ?? null,
    };

    const { error: updateError } = await admin
      .from("orders")
      .update({
        handover_mode: "DOORSTEP_ISSUE_OTP",
        all_items_confirmed: false,
        otp_unlocked_at: null,
        doorstep_dispute_json: disputeJson,
      })
      .eq("id", order.id)
      .eq("customer_id", user.id)
      .eq("status", "OUT_FOR_DELIVERY");

    if (updateError) {
      return NextResponse.json(
        { error: updateError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    await broadcastOrderEvent(admin, order.id, "doorstep_dispute_reported", {
      order_id: order.id,
      order_code: order.order_code,
      handover_mode: "DOORSTEP_ISSUE_OTP",
      doorstep_dispute_json: disputeJson,
      prompt:
        "Customer reported an issue — take 1 photo of the opened bag and restaurant bill",
    });

    if (order.driver_id) {
      scheduleNonBlocking(async () => {
        await notifyDriverDoorstepDispute({
          orderId: order.id,
          orderCode: order.order_code,
          driverId: order.driver_id as string,
        });
      });
    }

    return NextResponse.json(
      {
        reported: true,
        awaiting_driver_photo: true,
        handover_mode: "DOORSTEP_ISSUE_OTP",
        doorstep_dispute_json: disputeJson,
        delivery_otp: null,
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
