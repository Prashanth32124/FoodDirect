import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { broadcastOrderEvent } from "@/lib/orders/driver-arrival";
import { DEADLOCK_WAIT_MS } from "@/lib/orders/otp-gate";
import { createAdminClient } from "@/lib/supabase/admin";
import { ESCALATION_DESK_PHONE } from "@/lib/support-constants";
import type { OrderStatus } from "@/types/database";

const uuidSchema = z.string().uuid();
const escalateSchema = z.object({
  notes: z.string().trim().max(400).optional(),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Path 4 — 3-Minute Deadlock Escape Hatch (`ADMIN_FORCE_CLOSED` trigger):
 * Unlocks once 3 minutes have elapsed after driver arrival / handover photo upload
 * without an OTP. Creates a Priority 1 alert in Admin Portal.
 */
export async function POST(request: Request, context: RouteContext) {
  try {
    const user = await requireRole(request, ["driver"]);

    const { id } = await context.params;
    const validId = uuidSchema.safeParse(id);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid order ID (must be UUID).", code: "INVALID_ID" },
        { status: 400 }
      );
    }

    let notes: string | undefined;
    try {
      const raw = await request.json();
      const parsed = escalateSchema.safeParse(raw);
      if (parsed.success) notes = parsed.data.notes;
    } catch {
      // Optional JSON body
    }

    const admin = createAdminClient();
    const { data: orderData, error: fetchError } = await admin
      .from("orders")
      .select(
        "id, order_code, customer_id, driver_id, status, driver_arrived_at, handover_photo_url, handover_photo_meta, deadlock_escalated_at"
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
      driver_arrived_at?: string | null;
      handover_photo_url?: string | null;
      handover_photo_meta?: { captured_at?: string } | null;
      deadlock_escalated_at?: string | null;
    } | null;

    if (!order) {
      return NextResponse.json(
        { error: "Order not found.", code: "ORDER_NOT_FOUND" },
        { status: 404 }
      );
    }

    if (order.driver_id !== user.id) {
      return NextResponse.json(
        { error: "This order is not assigned to you.", code: "FORBIDDEN" },
        { status: 403 }
      );
    }

    if (order.status !== "OUT_FOR_DELIVERY") {
      return NextResponse.json(
        {
          error: "Order must be OUT_FOR_DELIVERY to escalate OTP deadlock.",
          code: "INVALID_ORDER_STATE",
        },
        { status: 409 }
      );
    }

    if (!order.handover_photo_url) {
      return NextResponse.json(
        {
          error:
            "Upload the doorstep handover photo before escalating an OTP deadlock.",
          code: "HANDOVER_PHOTO_REQUIRED",
        },
        { status: 409 }
      );
    }

    const arrivedIso =
      order.driver_arrived_at ?? order.handover_photo_meta?.captured_at ?? null;
    const arrivedMs = arrivedIso ? Date.parse(arrivedIso) : Number.NaN;
    if (!Number.isFinite(arrivedMs)) {
      return NextResponse.json(
        {
          error: "Arrival timestamp unavailable for deadlock check.",
          code: "ARRIVAL_REQUIRED",
        },
        { status: 409 }
      );
    }

    const elapsedMs = Date.now() - arrivedMs;
    if (elapsedMs < DEADLOCK_WAIT_MS) {
      const remainingSeconds = Math.ceil((DEADLOCK_WAIT_MS - elapsedMs) / 1000);
      return NextResponse.json(
        {
          error: `Wait ${remainingSeconds} more second(s) before escalating to the admin desk.`,
          code: "DEADLOCK_TIMER_ACTIVE",
          remaining_seconds: remainingSeconds,
        },
        { status: 409 }
      );
    }

    const escalatedAtIso = order.deadlock_escalated_at ?? new Date().toISOString();
    await admin
      .from("orders")
      .update({ deadlock_escalated_at: escalatedAtIso })
      .eq("id", order.id)
      .eq("driver_id", user.id);

    let supportTicketId: string | null = null;
    const { data: existingAlert } = await admin
      .from("support_tickets")
      .select("id")
      .eq("order_id", order.id)
      .eq("category", "OTP_DEADLOCK")
      .in("status", ["OPEN", "IN_PROGRESS"])
      .maybeSingle();

    if (existingAlert) {
      supportTicketId = (existingAlert as { id: string }).id;
    } else {
      const { data: createdAlert } = await admin
        .from("support_tickets")
        .insert({
          order_id: order.id,
          user_id: user.id,
          reporter_role: "driver",
          category: "OTP_DEADLOCK",
          priority: 1,
          status: "OPEN",
          summary:
            notes ||
            `Priority 1 OTP Deadlock on Order ${order.order_code}: Customer not sharing OTP after 3-minute timer expired.`,
          metadata_json: {
            driver_id: user.id,
            customer_id: order.customer_id,
            arrived_at: arrivedIso,
            escalated_at: escalatedAtIso,
            handover_photo_url: order.handover_photo_url,
          },
        })
        .select("id")
        .maybeSingle();
      supportTicketId = (createdAlert as { id?: string } | null)?.id ?? null;
    }

    await broadcastOrderEvent(admin, order.id, "otp_deadlock_escalated", {
      order_id: order.id,
      order_code: order.order_code,
      deadlock_escalated_at: escalatedAtIso,
      support_ticket_id: supportTicketId,
    });

    return NextResponse.json(
      {
        escalated: true,
        priority: 1,
        order_id: order.id,
        deadlock_escalated_at: escalatedAtIso,
        support_ticket_id: supportTicketId,
        escalation_desk_phone: ESCALATION_DESK_PHONE,
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
