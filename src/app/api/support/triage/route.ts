import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { computeCancelPolicy } from "@/lib/orders/cancel-policy";
import { checkAndReassignStaleDriver } from "@/lib/orders/delay-protection";
import {
  createOrGetRefundTicket,
  evaluatePostDeliveryClaimEligibility,
  executeRefundPayout,
} from "@/lib/orders/refund-policy";
import {
  fetchPaymentOrderStatus,
  getPaymentMode,
} from "@/lib/payments/provider";
import {
  EvidencePhotoError,
  signRefundTicketPhoto,
  uploadEvidencePhotoWithSignedUrl,
} from "@/lib/storage/evidence";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  buildSupportWhatsAppUrl,
  ESCALATION_DESK_PHONE,
  PRIMARY_SUPPORT_PHONE,
} from "@/lib/support-constants";
import type { OrderRow, RefundTicketRow } from "@/types/database";

const triageSchema = z.object({
  order_id: z.string().uuid().optional(),
  category: z.enum([
    "LIVE_DELAY",
    "DELIVERED_NOT_RECEIVED",
    "MISSING_WRONG_ITEM",
    "FOOD_QUALITY",
    "PAYMENT_REFUND",
    "CANCEL_ORDER",
    "GENERAL_QUERY",
  ]),
  issue_subtype: z
    .enum(["MISSING_ITEM", "WRONG_ITEM", "SPILLAGE", "FOOD_QUALITY"])
    .optional(),
  notes: z.string().trim().max(500).optional(),
  claim_photo_data_url: z.string().trim().optional(),
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
});

/**
 * Structured 6-option Customer Support Triage endpoint.
 * Enforces all Zomato/Swiggy liability rules, handover-mode blocks,
 * 2-hour quality claim window + mandatory photo, unverified delivery Priority 1
 * auto-approval, and automatic payment reconciliation.
 */
export async function POST(request: Request) {
  try {
    const user = await requireRole(request, ["customer", "admin"]);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body.", code: "INVALID_JSON" },
        { status: 400 }
      );
    }

    const parsed = triageSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid support triage request.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    let order: OrderRow | null = null;
    if (parsed.data.order_id) {
      const { data: orderData, error: orderErr } = await admin
        .from("orders")
        .select("*")
        .eq("id", parsed.data.order_id)
        .maybeSingle();

      if (orderErr) {
        return NextResponse.json(
          { error: orderErr.message, code: "DB_ERROR" },
          { status: 500 }
        );
      }

      order = orderData as OrderRow | null;
      if (!order) {
        return NextResponse.json(
          { error: "Order not found.", code: "ORDER_NOT_FOUND" },
          { status: 404 }
        );
      }

      if (user.role !== "admin" && order.customer_id !== user.id) {
        return NextResponse.json(
          { error: "Order not found.", code: "NOT_FOUND" },
          { status: 404 }
        );
      }
    }

    const supportLinks = {
      primary_phone: PRIMARY_SUPPORT_PHONE,
      escalation_phone: ESCALATION_DESK_PHONE,
      whatsapp_url: buildSupportWhatsAppUrl(order?.order_code ?? undefined),
    };

    // -------------------------------------------------------------------------
    // 1. Live Order Delay / Rider Not Moving
    // -------------------------------------------------------------------------
    if (parsed.data.category === "LIVE_DELAY") {
      if (!order) {
        return NextResponse.json(
          { error: "Order ID is required for delay triage.", code: "ORDER_REQUIRED" },
          { status: 400 }
        );
      }

      const reassignResult = await checkAndReassignStaleDriver(admin, {
        orderId: order.id,
      });

      const createdMs = Date.parse(order.created_at);
      const elapsedMins = Number.isFinite(createdMs)
        ? Math.round((Date.now() - createdMs) / 60_000)
        : 0;
      const shouldEscalate = elapsedMins >= 45 || reassignResult.reassigned_order_ids.length > 0;
      const priority: 1 | 2 = elapsedMins >= 90 ? 1 : 2;

      const { data: ticket } = await admin
        .from("support_tickets")
        .insert({
          order_id: order.id,
          user_id: user.id,
          reporter_role: user.role,
          category: "LIVE_DELAY",
          priority,
          status: "OPEN",
          summary:
            parsed.data.notes ||
            `Live delay report on ${order.order_code} (${elapsedMins} min elapsed).`,
          metadata_json: {
            elapsed_mins: elapsedMins,
            auto_reassigned: reassignResult.reassigned_order_ids.length > 0,
            escalated: shouldEscalate,
          },
        })
        .select("*")
        .maybeSingle();

      const cancelPolicy = computeCancelPolicy(order);

      return NextResponse.json({
        ok: true,
        category: "LIVE_DELAY",
        elapsed_mins: elapsedMins,
        auto_reassigned: reassignResult.reassigned_order_ids.length > 0,
        cancel_policy: cancelPolicy,
        support_ticket: ticket ?? null,
        support_links: supportLinks,
      });
    }

    // -------------------------------------------------------------------------
    // 2. Order Marked Delivered, Not Received (checks OTP log -> Priority 1)
    // -------------------------------------------------------------------------
    if (parsed.data.category === "DELIVERED_NOT_RECEIVED") {
      if (!order) {
        return NextResponse.json(
          { error: "Order ID is required.", code: "ORDER_REQUIRED" },
          { status: 400 }
        );
      }

      const eligibility = evaluatePostDeliveryClaimEligibility(
        order,
        "DELIVERED_NOT_RECEIVED"
      );

      let refundTicket: RefundTicketRow | null = null;
      if (eligibility.auto_approve_full_refund) {
        refundTicket = await createOrGetRefundTicket(admin, {
          orderId: order.id,
          customerId: order.customer_id,
          issueType: "UNVERIFIED_DELIVERY_AUTO_REFUND",
          refundAmountPaise: order.total_paise,
          destination: "WALLET",
          status: "APPROVED",
          faultParty: "RIDER",
          priority: 1,
          notes: eligibility.reason,
          idempotencyKey: `unverified_deliv_${order.id}`,
        });
      }

      const { data: ticket } = await admin
        .from("support_tickets")
        .insert({
          order_id: order.id,
          user_id: user.id,
          reporter_role: user.role,
          category: "DELIVERED_NOT_RECEIVED",
          priority: 1,
          status: "OPEN",
          refund_ticket_id: refundTicket?.id ?? null,
          summary:
            parsed.data.notes ||
            `Priority 1: Order ${order.order_code} marked delivered but not received. OTP verified: ${Boolean(order.otp_verified_at)}, mode: ${order.handover_mode ?? "NONE"}.`,
          metadata_json: {
            handover_mode: order.handover_mode ?? null,
            otp_verified_at: order.otp_verified_at ?? null,
            auto_refund_approved: eligibility.auto_approve_full_refund,
          },
        })
        .select("*")
        .maybeSingle();

      return NextResponse.json({
        ok: true,
        category: "DELIVERED_NOT_RECEIVED",
        priority: 1,
        eligibility,
        refund_ticket: refundTicket,
        support_ticket: ticket ?? null,
        support_links: supportLinks,
      });
    }

    // -------------------------------------------------------------------------
    // 3. Missing / Wrong Item & 4. Food Quality / Spillage
    // -------------------------------------------------------------------------
    if (
      parsed.data.category === "MISSING_WRONG_ITEM" ||
      parsed.data.category === "FOOD_QUALITY"
    ) {
      if (!order) {
        return NextResponse.json(
          { error: "Order ID is required.", code: "ORDER_REQUIRED" },
          { status: 400 }
        );
      }

      const issueType =
        parsed.data.issue_subtype ??
        (parsed.data.category === "FOOD_QUALITY"
          ? "FOOD_QUALITY"
          : "MISSING_ITEM");

      const eligibility = evaluatePostDeliveryClaimEligibility(order, issueType);
      if (!eligibility.allowed) {
        return NextResponse.json(
          {
            error: eligibility.reason,
            code: eligibility.code,
            eligibility,
            support_links: supportLinks,
          },
          { status: 409 }
        );
      }

      let claimPhotoRef: string | null = null;
      let claimPhotoSignedUrl: string | null = null;
      let claimPhotoMeta = null;
      if (parsed.data.claim_photo_data_url) {
        const uploaded = await uploadEvidencePhotoWithSignedUrl({
          orderId: order.id,
          kind: "quality-claim",
          photoDataUrl: parsed.data.claim_photo_data_url,
        });
        claimPhotoRef = uploaded.storedRef;
        claimPhotoSignedUrl = uploaded.signedUrl;
        claimPhotoMeta = {
          lat: parsed.data.lat ?? order.delivery_lat,
          lng: parsed.data.lng ?? order.delivery_lng,
          captured_at: new Date().toISOString(),
        };
      } else if (eligibility.requires_photo) {
        return NextResponse.json(
          {
            error:
              "A clear photo is mandatory for food-quality, spillage, and missing/wrong-item claims.",
            code: "CLAIM_PHOTO_REQUIRED",
          },
          { status: 400 }
        );
      }

      const refundTicket = await createOrGetRefundTicket(admin, {
        orderId: order.id,
        customerId: order.customer_id,
        issueType,
        refundAmountPaise: eligibility.auto_approve_full_refund
          ? order.total_paise
          : 0,
        destination: "WALLET",
        status: eligibility.auto_approve_full_refund
          ? "APPROVED"
          : "ISSUE_LOGGED",
        faultParty: issueType === "FOOD_QUALITY" ? "RESTAURANT" : null,
        claimPhotoUrl: claimPhotoRef,
        claimPhotoMeta,
        priority: eligibility.priority,
        notes: parsed.data.notes ?? eligibility.reason,
      });

      const { data: ticket } = await admin
        .from("support_tickets")
        .insert({
          order_id: order.id,
          user_id: user.id,
          reporter_role: user.role,
          category: parsed.data.category,
          priority: eligibility.priority,
          status: "OPEN",
          refund_ticket_id: refundTicket?.id ?? null,
          summary:
            parsed.data.notes ||
            `${issueType.replaceAll("_", " ")} claim submitted for ${order.order_code}.`,
          metadata_json: {
            issue_type: issueType,
            handover_mode: order.handover_mode ?? null,
            claim_photo_url: claimPhotoRef,
          },
        })
        .select("*")
        .maybeSingle();

      const signedRefundTicket = refundTicket
        ? {
            ...refundTicket,
            claim_photo_url:
              claimPhotoSignedUrl ??
              (await signRefundTicketPhoto(admin, refundTicket)).claim_photo_url,
          }
        : null;

      return NextResponse.json({
        ok: true,
        category: parsed.data.category,
        eligibility,
        refund_ticket: signedRefundTicket,
        support_ticket: ticket ?? null,
        support_links: supportLinks,
      });
    }

    // -------------------------------------------------------------------------
    // 5. Payment Deducted / Refund Status (auto-reconciles & returns RRN tracker)
    // -------------------------------------------------------------------------
    if (parsed.data.category === "PAYMENT_REFUND") {
      let autoReversalTriggered = false;
      let tickets: RefundTicketRow[] = [];

      if (order) {
        // Rule 4: Auto-reconcile payment status for stuck CREATED / pre-pay cancelled orders
        if (
          order.upi_paid_paise > 0 &&
          (order.status === "CREATED" ||
            order.status === "CANCELLED_FREE") &&
          getPaymentMode() !== "mock" &&
          order.pg_payment_session_id
        ) {
          try {
            const pg = await fetchPaymentOrderStatus(
              order.id,
              order.pg_payment_session_id
            );
            if (
              pg.order_status === "PAID" &&
              order.status === "CANCELLED_FREE"
            ) {
              const reversalTicket = await createOrGetRefundTicket(admin, {
                orderId: order.id,
                customerId: order.customer_id,
                issueType: "PAYMENT_AUTO_REVERSAL",
                refundAmountPaise: order.upi_paid_paise,
                destination: "WALLET",
                status: "APPROVED",
                faultParty: "PLATFORM",
                priority: 1,
                notes:
                  "Payment deducted after order expired/cancelled — auto-reversal initiated.",
                idempotencyKey: `auto_reversal_${order.id}`,
              });
              if (reversalTicket && reversalTicket.status !== "CREDITED") {
                await executeRefundPayout(admin, reversalTicket, "WALLET");
                autoReversalTriggered = true;
              }
            }
          } catch {
            // Non-fatal; return existing refund tickets cleanly
          }
        }

        const { data: ticketRows } = await admin
          .from("refund_tickets")
          .select("*")
          .eq("order_id", order.id)
          .order("created_at", { ascending: false });
        tickets = (ticketRows ?? []) as RefundTicketRow[];
      } else {
        const { data: ticketRows } = await admin
          .from("refund_tickets")
          .select("*")
          .eq("customer_id", user.id)
          .order("created_at", { ascending: false })
          .limit(10);
        tickets = (ticketRows ?? []) as RefundTicketRow[];
      }

      const signedTickets = await Promise.all(
        tickets.map((t) => signRefundTicketPhoto(admin, t))
      );

      return NextResponse.json({
        ok: true,
        category: "PAYMENT_REFUND",
        auto_reversal_triggered: autoReversalTriggered,
        refund_tickets: signedTickets,
        support_links: supportLinks,
      });
    }

    // -------------------------------------------------------------------------
    // 6. General Inquiry (no order required)
    // -------------------------------------------------------------------------
    if (parsed.data.category === "GENERAL_QUERY") {
      const noteText = (parsed.data.notes ?? "").trim();
      if (noteText.length < 5) {
        return NextResponse.json(
          {
            error: "Please enter at least 5 characters describing your question.",
            code: "VALIDATION_ERROR",
          },
          { status: 400 }
        );
      }

      const { data: ticket, error: ticketErr } = await admin
        .from("support_tickets")
        .insert({
          order_id: order?.id ?? null,
          user_id: user.id,
          reporter_role: user.role,
          category: "GENERAL_QUERY",
          priority: 2,
          status: "OPEN",
          summary: noteText,
          metadata_json: {},
        })
        .select("*")
        .maybeSingle();

      if (ticketErr) {
        return NextResponse.json(
          { error: ticketErr.message, code: "DB_ERROR" },
          { status: 500 }
        );
      }

      return NextResponse.json({
        ok: true,
        category: "GENERAL_QUERY",
        support_ticket: ticket ?? null,
        support_links: supportLinks,
      });
    }

    // -------------------------------------------------------------------------
    // 7. Cancel Order preview
    // -------------------------------------------------------------------------
    if (!order) {
      return NextResponse.json(
        { error: "Order ID is required to inspect cancellation policy.", code: "ORDER_REQUIRED" },
        { status: 400 }
      );
    }

    return NextResponse.json({
      ok: true,
      category: "CANCEL_ORDER",
      cancel_policy: computeCancelPolicy(order),
      support_links: supportLinks,
    });
  } catch (error) {
    if (error instanceof EvidencePhotoError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    return authErrorResponse(error);
  }
}
