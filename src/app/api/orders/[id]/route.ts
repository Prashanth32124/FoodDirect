import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { isAdminRole } from "@/lib/partner-access";
import { computeCancelPolicy } from "@/lib/orders/cancel-policy";
import { checkAndReassignStaleDriver } from "@/lib/orders/delay-protection";
import {
  expireUnconfirmedOrders,
  UNPAID_ORDER_EXPIRY_MS,
} from "@/lib/orders/expire";
import { canRevealDeliveryOtpToCustomer } from "@/lib/orders/otp-gate";
import {
  canExposeDriverContactToCustomer,
  LIVE_TRACKING_STATUSES,
} from "@/lib/orders/privacy";
import { buildPostDeliveryClaimPolicySummary } from "@/lib/orders/refund-policy";
import {
  signOrderEvidencePhotos,
  signRefundTicketPhoto,
} from "@/lib/storage/evidence";
import {
  buildTaxInvoice,
  type TaxInvoiceItemInput,
  type TaxInvoiceRestaurantInput,
} from "@/lib/orders/tax-invoice";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OrderRow } from "@/types/database";

const uuidSchema = z.string().uuid();

const STALE_GPS_MS = 60_000;

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(request: Request, context: RouteContext) {
  try {
    const user = await requireRole(request, ["customer", "admin"]);

    const { id } = await context.params;
    const validId = uuidSchema.safeParse(id);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid order ID (must be UUID).", code: "INVALID_ID" },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const orderSelectCols =
      "id, order_code, customer_id, restaurant_id, driver_id, status, delivery_address, delivery_lat, delivery_lng, house_flat_no, building_street, landmark, area_locality, city, pincode, delivery_accuracy_m, location_source, distance_meters, food_base_paise, food_gst_paise, food_subtotal_paise, delivery_base_paise, delivery_gst_paise, delivery_fee_paise, platform_fee_paise, tip_paise, wallet_used_paise, upi_paid_paise, total_paise, qr_scanned_at, delivered_at, merchant_deadline_at, merchant_ready_at, driver_arrived_at, accepted_at, driver_assigned_at, deadlock_escalated_at, pickup_bill_photo_url, pickup_photo_meta, handover_photo_url, handover_photo_meta, dispute_open_bag_photo_url, dispute_open_bag_photo_meta, all_items_confirmed, handover_mode, otp_unlocked_at, otp_verified_at, doorstep_dispute_json, cancel_stage, created_at, updated_at";

    const { data: orderData, error } = await admin
      .from("orders")
      .select(orderSelectCols)
      .eq("id", validId.data)
      .maybeSingle();

    if (error) {
      return NextResponse.json(
        { error: error.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    let order = orderData as OrderRow | null;
    if (!order) {
      return NextResponse.json(
        { error: "Order not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    if (!isAdminRole(user.admin_role) && user.role !== "admin" && order.customer_id !== user.id) {
      return NextResponse.json(
        { error: "Order not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    // Lazy expiry for overdue PAID_ESCROW or stale CREATED orders (>15m)
    const nowMs = Date.now();
    const isOverduePaid =
      order.status === "PAID_ESCROW" &&
      Boolean(order.merchant_deadline_at) &&
      Date.parse(order.merchant_deadline_at as string) < nowMs;
    const isStaleCreated =
      order.status === "CREATED" &&
      Date.parse(order.created_at) < nowMs - UNPAID_ORDER_EXPIRY_MS;

    if (isOverduePaid || isStaleCreated) {
      await expireUnconfirmedOrders({ orderId: order.id }).catch((err) => {
        console.warn("[FoodDirect][OrderDetail] lazy expire error:", err);
      });
      const { data: refreshedOrder } = await admin
        .from("orders")
        .select(orderSelectCols)
        .eq("id", order.id)
        .maybeSingle();
      if (refreshedOrder) {
        order = refreshedOrder as OrderRow;
      }
    }

    // Rule 5: lazy 15-min no-movement driver auto-reassignment check
    if (order.status === "DRIVER_ASSIGNED" && order.driver_id) {
      const reassignRes = await checkAndReassignStaleDriver(admin, {
        orderId: order.id,
        nowMs,
      });
      if (reassignRes.reassigned_order_ids.includes(order.id)) {
        const { data: refreshedOrder } = await admin
          .from("orders")
          .select(orderSelectCols)
          .eq("id", order.id)
          .maybeSingle();
        if (refreshedOrder) {
          order = refreshedOrder as OrderRow;
        }
      }
    }

    // Strictly expose live driver coordinates ONLY when:
    // 1. Caller owns the order or is admin (verified above)
    // 2. A driver is assigned
    // 3. Order is in an active pre-delivery tracking status
    const shouldFetchDriverLocation = Boolean(
      order.driver_id && LIVE_TRACKING_STATUSES.has(order.status)
    );
    // STRICT SECURITY RULE: withhold delivery_otp until otp_unlocked_at is set via Path 1 or Path 2
    const showOtp = canRevealDeliveryOtpToCustomer(order, user.id);
    // Privacy gate: expose driver contact ONLY to the owning customer during active driver states
    const shouldFetchDriverContact = Boolean(
      order.driver_id &&
        canExposeDriverContactToCustomer(
          order.status,
          order.customer_id === user.id,
          true
        )
    );

    const safeTicketQuery = async (table: "refund_tickets" | "support_tickets") => {
      try {
        const { data } = await admin
          .from(table)
          .select("*")
          .eq("order_id", order.id)
          .order("created_at", { ascending: false });
        return data ?? [];
      } catch {
        // Optional in legacy mocked unit tests
        return [];
      }
    };

    const [
      { data: items },
      { data: restaurant },
      driverProfileRes,
      otpRowRes,
      refundTickets,
      supportTickets,
      driverUserRes,
    ] = await Promise.all([
      admin
        .from("order_items")
        .select(
          "id, order_id, menu_item_id, item_name_snapshot, qty, unit_base_price_paise, unit_gst_paise, unit_price_paise"
        )
        .eq("order_id", order.id),
      admin
        .from("restaurants")
        .select("id, name, area, address, lat, lng")
        .eq("id", order.restaurant_id)
        .maybeSingle(),
      shouldFetchDriverLocation
        ? admin
            .from("driver_profiles")
            .select(
              "current_lat, current_lng, current_heading, location_updated_at, last_ping_at"
            )
            .eq("user_id", order.driver_id as string)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      showOtp
        ? admin
            .from("order_delivery_otps")
            .select("otp_code, otp_type")
            .eq("order_id", order.id)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      safeTicketQuery("refund_tickets"),
      safeTicketQuery("support_tickets"),
      shouldFetchDriverContact
        ? admin
            .from("users")
            .select("full_name, phone")
            .eq("id", order.driver_id as string)
            .maybeSingle()
        : Promise.resolve({ data: null }),
    ]);

    let driver_location: {
      lat: number;
      lng: number;
      heading: number | null;
      updated_at: string | null;
      is_stale: boolean;
    } | null = null;

    const driverProfile = driverProfileRes.data;
    if (
      driverProfile &&
      typeof driverProfile.current_lat === "number" &&
      typeof driverProfile.current_lng === "number"
    ) {
      const updatedAt =
        (driverProfile.location_updated_at as string | null) ??
        (driverProfile.last_ping_at as string | null) ??
        null;
      const updatedMs = updatedAt ? Date.parse(updatedAt) : Number.NaN;
      const isStale =
        !updatedAt ||
        Number.isNaN(updatedMs) ||
        Date.now() - updatedMs > STALE_GPS_MS;

      driver_location = {
        lat: driverProfile.current_lat,
        lng: driverProfile.current_lng,
        heading:
          typeof driverProfile.current_heading === "number"
            ? driverProfile.current_heading
            : null,
        updated_at: updatedAt,
        is_stale: isStale,
      };
    }

    const otpRow = otpRowRes.data as {
      otp_code?: string;
      otp_type?: string | null;
    } | null;
    const deliveryOtp: string | null = showOtp ? (otpRow?.otp_code ?? null) : null;
    const otpType: string | null = showOtp
      ? (otpRow?.otp_type ?? "DELIVERY")
      : null;

    const driverUser = driverUserRes.data as {
      full_name?: string | null;
      phone?: string | null;
    } | null;
    const driverName: string | null = driverUser?.full_name ?? null;
    const driverPhone: string | null = driverUser?.phone ?? null;

    const cancel_policy = computeCancelPolicy(order);
    const post_delivery_claim_policy = buildPostDeliveryClaimPolicySummary(order);
    const showInvoice =
      order.status !== "CREATED" && order.status !== "CANCELLED_FREE";
    const tax_invoice = showInvoice
      ? buildTaxInvoice(
          order,
          (items ?? []) as TaxInvoiceItemInput[],
          (restaurant ?? null) as TaxInvoiceRestaurantInput | null
        )
      : null;

    const [signedOrder, signedRefundTickets] = await Promise.all([
      signOrderEvidencePhotos(admin, {
        ...order,
        driver_arrived_at: order.driver_arrived_at ?? null,
        pickup_bill_photo_url: order.pickup_bill_photo_url ?? null,
        pickup_photo_meta: order.pickup_photo_meta ?? null,
        handover_photo_url: order.handover_photo_url ?? null,
        handover_photo_meta: order.handover_photo_meta ?? null,
        dispute_open_bag_photo_url: order.dispute_open_bag_photo_url ?? null,
        dispute_open_bag_photo_meta: order.dispute_open_bag_photo_meta ?? null,
        all_items_confirmed: Boolean(order.all_items_confirmed),
        handover_mode: order.handover_mode ?? null,
        otp_unlocked_at: order.otp_unlocked_at ?? null,
        otp_verified_at: order.otp_verified_at ?? null,
        doorstep_dispute_json: order.doorstep_dispute_json ?? null,
        deadlock_escalated_at: order.deadlock_escalated_at ?? null,
        driver_name: driverName,
        driver_phone: driverPhone,
        delivery_otp: deliveryOtp,
        otp_type: otpType,
      }),
      Promise.all(
        (refundTickets as Array<{ claim_photo_url?: string | null }>).map((t) =>
          signRefundTicketPhoto(admin, t)
        )
      ),
    ]);

    return NextResponse.json({
      order: signedOrder,
      items: items ?? [],
      restaurant: restaurant ?? null,
      driver_location,
      cancel_policy,
      post_delivery_claim_policy,
      refund_tickets: signedRefundTickets,
      support_tickets: supportTickets,
      tax_invoice,
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
