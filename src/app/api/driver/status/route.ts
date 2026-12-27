import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OrderStatus } from "@/types/database";

const ACTIVE_DRIVER_ORDER_STATUSES: OrderStatus[] = [
  "CONFIRMED",
  "DRIVER_ASSIGNED",
  "DRIVER_AT_RESTAURANT",
  "QR_SCANNED_PAID",
  "OUT_FOR_DELIVERY",
];

const driverStatusSchema = z.object({
  is_online: z.boolean(),
  current_lat: z.number().finite().min(-90).max(90).optional(),
  current_lng: z.number().finite().min(-180).max(180).optional(),
});

export async function POST(request: Request) {
  try {
    const user = await requireRole(request, ["driver"]);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body.", code: "INVALID_JSON" },
        { status: 400 }
      );
    }

    const parsed = driverStatusSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid driver status payload.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const admin = createAdminClient();

    // Prevent drivers from going offline while an assigned order is in progress
    if (!parsed.data.is_online) {
      const { data: activeOrders, error: activeError } = await admin
        .from("orders")
        .select("id, order_code, status")
        .eq("driver_id", user.id)
        .in("status", ACTIVE_DRIVER_ORDER_STATUSES)
        .limit(1);

      if (activeError) {
        return NextResponse.json(
          { error: activeError.message, code: "DB_ERROR" },
          { status: 500 }
        );
      }

      const activeOrder = (
        (activeOrders ?? []) as Array<{
          id: string;
          order_code: string;
          status: OrderStatus;
        }>
      )[0];

      if (activeOrder) {
        return NextResponse.json(
          {
            error: "Complete your active delivery before going offline",
            code: "ACTIVE_ORDER_IN_PROGRESS",
            active_order_id: activeOrder.id,
            active_order_code: activeOrder.order_code,
          },
          { status: 409 }
        );
      }
    }

    const upsertRow: Record<string, unknown> = {
      user_id: user.id,
      is_online: parsed.data.is_online,
      last_ping_at: new Date().toISOString(),
    };
    if (parsed.data.current_lat !== undefined) {
      upsertRow.current_lat = parsed.data.current_lat;
    }
    if (parsed.data.current_lng !== undefined) {
      upsertRow.current_lng = parsed.data.current_lng;
    }

    const { data: profile, error } = await admin
      .from("driver_profiles")
      .upsert(upsertRow, { onConflict: "user_id" })
      .select(
        "user_id, vehicle_number, is_online, current_lat, current_lng, last_ping_at"
      )
      .single();

    if (error) {
      return NextResponse.json(
        { error: error.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    return NextResponse.json({ profile }, { status: 200 });
  } catch (error) {
    return authErrorResponse(error);
  }
}
