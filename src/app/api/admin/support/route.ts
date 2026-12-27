import { NextResponse } from "next/server";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { getOrderingHoursStatus } from "@/lib/orders/ordering-hours";
import {
  signOrderEvidencePhotos,
  signRefundTicketPhoto,
} from "@/lib/storage/evidence";
import { createAdminClient } from "@/lib/supabase/admin";
import type { RefundTicketRow, SupportTicketRow } from "@/types/database";

export async function GET(request: Request) {
  try {
    await requireRole(request, ["admin"]);
    const admin = createAdminClient();

    const [{ data: refundRows }, { data: supportRows }, orderingHours] =
      await Promise.all([
        admin
          .from("refund_tickets")
          .select("*")
          .order("priority", { ascending: true })
          .order("created_at", { ascending: false })
          .limit(100),
        admin
          .from("support_tickets")
          .select("*")
          .order("priority", { ascending: true })
          .order("created_at", { ascending: false })
          .limit(100),
        getOrderingHoursStatus(admin),
      ]);

    const refunds = (refundRows ?? []) as RefundTicketRow[];
    const supports = (supportRows ?? []) as SupportTicketRow[];

    const orderIds = [
      ...new Set(
        [
          ...refunds.map((r) => r.order_id),
          ...supports.map((s) => s.order_id).filter(Boolean),
        ] as string[]
      ),
    ];

    const orderMap = new Map<string, Record<string, unknown>>();
    const userIds = [
      ...new Set([
        ...refunds.map((r) => r.customer_id),
        ...supports.map((s) => s.user_id),
      ]),
    ];

    if (orderIds.length > 0) {
      const { data: orderRows } = await admin
        .from("orders")
        .select(
          "id, order_code, customer_id, restaurant_id, driver_id, status, total_paise, food_subtotal_paise, delivery_fee_paise, pickup_bill_photo_url, pickup_photo_meta, handover_photo_url, handover_photo_meta, dispute_open_bag_photo_url, dispute_open_bag_photo_meta, all_items_confirmed, handover_mode, otp_unlocked_at, otp_verified_at, doorstep_dispute_json, deadlock_escalated_at, driver_arrived_at, delivered_at, created_at"
        )
        .in("id", orderIds);

      for (const o of (orderRows ?? []) as Array<Record<string, unknown>>) {
        const signed = await signOrderEvidencePhotos(admin, {
          ...o,
          pickup_bill_photo_url:
            (o.pickup_bill_photo_url as string | null | undefined) ?? null,
          handover_photo_url:
            (o.handover_photo_url as string | null | undefined) ?? null,
          dispute_open_bag_photo_url:
            (o.dispute_open_bag_photo_url as string | null | undefined) ?? null,
        });
        orderMap.set(String(o.id), signed);
        if (typeof o.customer_id === "string") userIds.push(o.customer_id);
        if (typeof o.driver_id === "string") userIds.push(o.driver_id);
      }
    }

    const uniqueUserIds = [...new Set(userIds)];
    const userMap = new Map<
      string,
      { id: string; full_name: string | null; phone: string; role?: string }
    >();
    if (uniqueUserIds.length > 0) {
      const { data: userRows } = await admin
        .from("users")
        .select("id, full_name, phone, role")
        .in("id", uniqueUserIds);
      for (const u of (userRows ?? []) as Array<{
        id: string;
        full_name: string | null;
        phone: string;
        role?: string;
      }>) {
        userMap.set(u.id, u);
      }
    }

    const enrichedRefunds = await Promise.all(
      refunds.map(async (t) => {
        const signedTicket = await signRefundTicketPhoto(admin, t);
        const order = orderMap.get(t.order_id) ?? null;
        return {
          ...signedTicket,
          order,
          customer: userMap.get(t.customer_id) ?? null,
          driver:
            order && typeof order.driver_id === "string"
              ? (userMap.get(order.driver_id) ?? null)
              : null,
        };
      })
    );

    const enrichedSupport = supports.map((t) => {
      const order = t.order_id ? (orderMap.get(t.order_id) ?? null) : null;
      return {
        ...t,
        order,
        reporter: userMap.get(t.user_id) ?? null,
        driver:
          order && typeof order.driver_id === "string"
            ? (userMap.get(order.driver_id) ?? null)
            : null,
      };
    });

    const deadlockAlerts = enrichedSupport.filter(
      (s) =>
        s.category === "OTP_DEADLOCK" &&
        (s.status === "OPEN" || s.status === "IN_PROGRESS")
    );

    return NextResponse.json({
      refund_tickets: enrichedRefunds,
      support_tickets: enrichedSupport,
      deadlock_alerts: deadlockAlerts,
      ordering_hours: orderingHours,
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
