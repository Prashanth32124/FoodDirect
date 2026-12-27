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
const destinationSchema = z.object({
  destination: z.enum(["WALLET", "ORIGINAL_SOURCE"]),
});

interface RouteContext {
  params: Promise<{ ticketId: string }>;
}

/**
 * Customer selects refund destination on an approved refund ticket:
 * - `WALLET`: Instant In-App Wallet Refund (recommended, credited immediately)
 * - `ORIGINAL_SOURCE`: Reversal to original source with visible RRN reference
 */
export async function POST(request: Request, context: RouteContext) {
  try {
    const user = await requireRole(request, ["customer"]);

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

    const parsed = destinationSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Destination must be WALLET or ORIGINAL_SOURCE.",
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

    if (ticket.customer_id !== user.id) {
      return NextResponse.json(
        { error: "Refund ticket not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    if (ticket.status === "REJECTED") {
      return NextResponse.json(
        { error: "This refund ticket was rejected.", code: "TICKET_REJECTED" },
        { status: 409 }
      );
    }

    if (ticket.status === "CREDITED") {
      return NextResponse.json(
        { refund_ticket: ticket, already_credited: true },
        { status: 200 }
      );
    }

    if (ticket.status !== "APPROVED" && ticket.status !== "INITIATED") {
      return NextResponse.json(
        {
          error:
            "Refund destination can be selected once the refund ticket is APPROVED.",
          code: "REFUND_NOT_APPROVED",
        },
        { status: 409 }
      );
    }

    const updated = await executeRefundPayout(
      admin,
      ticket,
      parsed.data.destination
    );

    return NextResponse.json(
      { refund_ticket: updated, already_credited: false },
      { status: 200 }
    );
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
