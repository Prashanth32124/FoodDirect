import { NextResponse } from "next/server";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { signRefundTicketPhoto } from "@/lib/storage/evidence";
import { createAdminClient } from "@/lib/supabase/admin";
import type { RefundTicketRow } from "@/types/database";

export async function GET(request: Request) {
  try {
    const user = await requireRole(request, ["customer", "driver", "merchant", "admin"]);
    const url = new URL(request.url);
    const orderId = url.searchParams.get("order_id")?.trim() || null;

    const admin = createAdminClient();
    let supportQuery = admin
      .from("support_tickets")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(30);

    let refundQuery = admin
      .from("refund_tickets")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(30);

    if (user.role !== "admin") {
      supportQuery = supportQuery.eq("user_id", user.id);
      refundQuery = refundQuery.eq("customer_id", user.id);
    }

    if (orderId) {
      supportQuery = supportQuery.eq("order_id", orderId);
      refundQuery = refundQuery.eq("order_id", orderId);
    }

    const [{ data: supportTickets }, { data: refundTickets }] = await Promise.all([
      supportQuery,
      refundQuery,
    ]);

    const signedRefundTickets = await Promise.all(
      ((refundTickets ?? []) as RefundTicketRow[]).map((t) =>
        signRefundTicketPhoto(admin, t)
      )
    );

    return NextResponse.json({
      support_tickets: supportTickets ?? [],
      refund_tickets: signedRefundTickets,
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
