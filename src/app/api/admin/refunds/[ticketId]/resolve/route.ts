import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import {
  executeRefundPayout,
  RefundPolicyError,
} from "@/lib/orders/refund-policy";
import { createAdminClient } from "@/lib/supabase/admin";
import type { RefundTicketRow } from "@/types/database";

const uuidSchema = z.string().uuid();
const resolveSchema = z.object({
  fault_party: z
    .enum(["RESTAURANT", "RIDER", "PLATFORM", "CUSTOMER"])
    .optional(),
  action: z.enum([
    "ASSIGN_FAULT_ONLY",
    "APPROVE",
    "REFUND_WALLET",
    "REFUND_SOURCE",
    "MARK_CREDITED",
    "REJECT",
  ]),
  refund_amount_paise: z.number().int().min(0).optional(),
  rrn_number: z.string().trim().max(64).optional(),
  notes: z.string().trim().max(400).optional(),
});

interface RouteContext {
  params: Promise<{ ticketId: string }>;
}

/**
 * Admin 1-Click Fault & Refund Controls:
 * - Assign fault (`RESTAURANT` | `RIDER` | `PLATFORM` | `CUSTOMER`)
 * - Trigger instant Wallet refund or Original Source refund
 * - Record / sync RRN and mark Credited
 * - Reject ineligible claim
 */
export async function POST(request: Request, context: RouteContext) {
  try {
    const adminUser = await requireRole(request, ["admin"]);

    const { ticketId } = await context.params;
    const validId = uuidSchema.safeParse(ticketId);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid refund ticket ID.", code: "INVALID_ID" },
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

    const parsed = resolveSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid refund resolve payload.",
          code: "VALIDATION_ERROR",
        },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: ticketData, error: fetchError } = await admin
      .from("refund_tickets")
      .select("*")
      .eq("id", validId.data)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json(
        { error: fetchError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const ticket = ticketData as RefundTicketRow | null;
    if (!ticket) {
      return NextResponse.json(
        { error: "Refund ticket not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    // Clamp refund amount to parent order total_paise
    let cappedAmountPaise =
      parsed.data.refund_amount_paise ?? ticket.refund_amount_paise;
    const { data: orderData } = await admin
      .from("orders")
      .select("total_paise")
      .eq("id", ticket.order_id)
      .maybeSingle();
    if (orderData && typeof orderData.total_paise === "number") {
      cappedAmountPaise = Math.min(cappedAmountPaise, orderData.total_paise);
    }

    let updated: RefundTicketRow;

    if (parsed.data.action === "REFUND_WALLET") {
      updated = await executeRefundPayout(admin, ticket, "WALLET", {
        faultParty: parsed.data.fault_party,
        notes: parsed.data.notes,
        amountPaiseOverride: cappedAmountPaise,
      });
    } else if (parsed.data.action === "REFUND_SOURCE") {
      updated = await executeRefundPayout(admin, ticket, "ORIGINAL_SOURCE", {
        rrnOverride: parsed.data.rrn_number,
        requireRrnForManual: true,
        markCreditedImmediately: false,
        faultParty: parsed.data.fault_party,
        notes: parsed.data.notes,
        amountPaiseOverride: cappedAmountPaise,
      });
    } else if (parsed.data.action === "MARK_CREDITED") {
      updated = await executeRefundPayout(
        admin,
        ticket,
        ticket.destination,
        {
          rrnOverride: parsed.data.rrn_number,
          markCreditedImmediately: true,
          faultParty: parsed.data.fault_party,
          notes: parsed.data.notes,
          amountPaiseOverride: cappedAmountPaise,
        }
      );
    } else {
      const patch: Record<string, unknown> = {
        ...(parsed.data.fault_party
          ? { fault_party: parsed.data.fault_party }
          : {}),
        ...(parsed.data.notes !== undefined ? { notes: parsed.data.notes } : {}),
        ...(parsed.data.rrn_number
          ? { rrn_number: parsed.data.rrn_number.trim() }
          : {}),
        ...(parsed.data.refund_amount_paise !== undefined
          ? { refund_amount_paise: cappedAmountPaise }
          : {}),
      };

      if (parsed.data.action === "APPROVE") {
        patch.status = "APPROVED";
      } else if (parsed.data.action === "REJECT") {
        patch.status = "REJECTED";
        patch.resolved_at = new Date().toISOString();
      }

      const { data: patched, error: patchErr } = await admin
        .from("refund_tickets")
        .update(patch)
        .eq("id", ticket.id)
        .select("*")
        .single();

      if (patchErr || !patched) {
        return NextResponse.json(
          { error: patchErr?.message ?? "Update failed.", code: "DB_ERROR" },
          { status: 500 }
        );
      }
      updated = patched as RefundTicketRow;
    }

    // Close linked support ticket when refund reaches terminal state
    if (updated.status === "CREDITED" || updated.status === "REJECTED") {
      await admin
        .from("support_tickets")
        .update({
          status: "RESOLVED",
          resolved_at: new Date().toISOString(),
          resolved_by: adminUser.id,
        })
        .eq("refund_ticket_id", updated.id)
        .in("status", ["OPEN", "IN_PROGRESS"]);
    }

    return NextResponse.json({ refund_ticket: updated }, { status: 200 });
  } catch (error) {
    if (error instanceof RefundPolicyError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    return authErrorResponse(error);
  }
}
