import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { initiatePayuRefund } from "@/lib/payments/payu";
import { createAdminClient } from "@/lib/supabase/admin";
import { captureWalletHoldAtomic, releaseWalletHoldAtomic } from "@/lib/wallet";
import {
  sanitizeWithdrawalForUser,
  type RawWithdrawalRow,
} from "@/lib/withdrawals";

const uuidSchema = z.string().uuid();

const actionSchema = z.object({
  action: z.enum(["approve_payu_refund", "mark_paid", "reject"]),
  utr_or_ref: z.string().trim().max(120).optional(),
  admin_note: z.string().trim().max(500).optional(),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const adminUser = await requireRole(request, ["admin"]);
    const { id } = await context.params;
    const validId = uuidSchema.safeParse(id);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid withdrawal ID.", code: "INVALID_ID" },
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

    const parsed = actionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid action payload.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: existingData, error: fetchErr } = await admin
      .from("withdrawal_requests")
      .select("*")
      .eq("id", validId.data)
      .maybeSingle();

    if (fetchErr) {
      return NextResponse.json(
        { error: fetchErr.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }
    const existing = existingData as RawWithdrawalRow | null;
    if (!existing) {
      return NextResponse.json(
        { error: "Withdrawal request not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }
    if (
      existing.status !== "PENDING" &&
      existing.status !== "APPROVED_PROCESSING"
    ) {
      return NextResponse.json(
        {
          error: `Cannot process request in status ${existing.status}.`,
          code: "INVALID_STATE",
        },
        { status: 409 }
      );
    }

    const nowIso = new Date().toISOString();

    if (parsed.data.action === "approve_payu_refund") {
      if (
        existing.request_type !== "order_source_refund" ||
        !existing.source_order_id
      ) {
        return NextResponse.json(
          {
            error: "Automated PayU refund is only available for order source refunds.",
            code: "NOT_SOURCE_REFUND",
          },
          { status: 400 }
        );
      }

      const { data: sourceOrder } = await admin
        .from("orders")
        .select("id, order_code, pg_payment_id, upi_paid_paise")
        .eq("id", existing.source_order_id)
        .maybeSingle();

      const mihpayid = (sourceOrder?.pg_payment_id as string | null)?.trim() ?? "";
      if (!mihpayid) {
        return NextResponse.json(
          {
            error:
              "Source order has no PayU mihpayid recorded. Process manually with a bank UTR.",
            code: "MISSING_MIHPAYID",
          },
          { status: 400 }
        );
      }

      const refundToken = `fdr_${existing.id.replace(/-/g, "").slice(0, 24)}`;
      const refundRes = await initiatePayuRefund({
        mihpayid,
        refundToken,
        amountPaise: existing.amount_paise,
      });

      if (!refundRes.ok) {
        return NextResponse.json(
          {
            error:
              refundRes.error ??
              "PayU refund API did not accept the request. Retry or enter a manual UTR.",
            code: "PAYU_REFUND_FAILED",
          },
          { status: 502 }
        );
      }

      const ref = refundRes.bank_ref_num || refundRes.request_id || refundToken;
      const { data: locked } = await admin
        .from("withdrawal_requests")
        .update({
          status: "PAID",
          utr_or_ref: ref,
          admin_note: parsed.data.admin_note?.trim() || refundRes.raw_msg,
          processed_at: nowIso,
          processed_by: adminUser.id,
        })
        .eq("id", existing.id)
        .in("status", ["PENDING", "APPROVED_PROCESSING"])
        .select("*")
        .maybeSingle();

      if (!locked) {
        return NextResponse.json(
          { error: "Request state changed concurrently.", code: "INVALID_STATE" },
          { status: 409 }
        );
      }

      const debitRow = await captureWalletHoldAtomic({
        userId: existing.user_id,
        amountPaise: existing.amount_paise,
        orderId: existing.source_order_id,
        note: `PayU source refund completed (${ref})`,
        idempotencyKey: `wd_debit_${existing.id}`,
      });

      const { data: finalRow } = await admin
        .from("withdrawal_requests")
        .update({ settlement_ledger_entry_id: debitRow.id })
        .eq("id", existing.id)
        .select("*")
        .single();

      return NextResponse.json({
        withdrawal: sanitizeWithdrawalForUser(
          (finalRow ?? locked) as RawWithdrawalRow
        ),
        payu_refund: refundRes,
      });
    }

    if (parsed.data.action === "mark_paid") {
      const utr = parsed.data.utr_or_ref?.trim() ?? "";
      if (utr.length < 4) {
        return NextResponse.json(
          {
            error: "A real UTR / reference number (min 4 characters) is required.",
            code: "UTR_REQUIRED",
          },
          { status: 400 }
        );
      }

      const { data: locked } = await admin
        .from("withdrawal_requests")
        .update({
          status: "PAID",
          utr_or_ref: utr,
          admin_note: parsed.data.admin_note?.trim() || null,
          processed_at: nowIso,
          processed_by: adminUser.id,
        })
        .eq("id", existing.id)
        .in("status", ["PENDING", "APPROVED_PROCESSING"])
        .select("*")
        .maybeSingle();

      if (!locked) {
        return NextResponse.json(
          { error: "Request state changed concurrently.", code: "INVALID_STATE" },
          { status: 409 }
        );
      }

      const debitRow = await captureWalletHoldAtomic({
        userId: existing.user_id,
        amountPaise: existing.amount_paise,
        orderId: existing.source_order_id ?? null,
        note: `Withdrawal paid (UTR: ${utr})`,
        idempotencyKey: `wd_debit_${existing.id}`,
      });

      const { data: finalRow } = await admin
        .from("withdrawal_requests")
        .update({ settlement_ledger_entry_id: debitRow.id })
        .eq("id", existing.id)
        .select("*")
        .single();

      return NextResponse.json({
        withdrawal: sanitizeWithdrawalForUser(
          (finalRow ?? locked) as RawWithdrawalRow
        ),
      });
    }

    // reject: require admin note and atomically RELEASE hold back to available balance
    const note = parsed.data.admin_note?.trim() ?? "";
    if (note.length < 3) {
      return NextResponse.json(
        {
          error: "Please enter a brief rejection reason.",
          code: "REASON_REQUIRED",
        },
        { status: 400 }
      );
    }

    const { data: locked } = await admin
      .from("withdrawal_requests")
      .update({
        status: "REJECTED",
        admin_note: note,
        processed_at: nowIso,
        processed_by: adminUser.id,
      })
      .eq("id", existing.id)
      .in("status", ["PENDING", "APPROVED_PROCESSING"])
      .select("*")
      .maybeSingle();

    if (!locked) {
      return NextResponse.json(
        { error: "Request state changed concurrently.", code: "INVALID_STATE" },
        { status: 409 }
      );
    }

    const releaseRow = await releaseWalletHoldAtomic({
      userId: existing.user_id,
      amountPaise: existing.amount_paise,
      orderId: existing.source_order_id ?? null,
      note: `Withdrawal rejected: ${note}`,
      idempotencyKey: `wd_release_${existing.id}`,
    });

    const { data: finalRow } = await admin
      .from("withdrawal_requests")
      .update({ settlement_ledger_entry_id: releaseRow.id })
      .eq("id", existing.id)
      .select("*")
      .single();

    return NextResponse.json({
      withdrawal: sanitizeWithdrawalForUser(
        (finalRow ?? locked) as RawWithdrawalRow
      ),
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
