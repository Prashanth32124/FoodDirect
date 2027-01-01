import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { initiatePayuRefund } from "@/lib/payments/payu";
import { syncWithdrawalWithPayuStatus } from "@/lib/payments/payu-refund-sync";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  captureWalletHoldAtomic,
  creditWalletAtomic,
  releaseWalletHoldAtomic,
} from "@/lib/wallet";
import {
  sanitizeWithdrawalForUser,
  type RawWithdrawalRow,
} from "@/lib/withdrawals";

const uuidSchema = z.string().uuid();

const actionSchema = z.object({
  action: z.enum([
    "approve_payu_refund",
    "refresh_payu_status",
    "mark_paid",
    "reject",
  ]),
  utr_or_ref: z.string().trim().max(120).optional(),
  admin_note: z.string().trim().max(500).optional(),
  amount_paise: z.number().int().positive().optional(),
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

    if (parsed.data.action === "refresh_payu_status") {
      if (existing.status !== "PROCESSING_PAYU" && existing.status !== "FAILED") {
        return NextResponse.json(
          {
            error: `Cannot refresh PayU status while request is ${existing.status}.`,
            code: "INVALID_STATE",
          },
          { status: 409 }
        );
      }

      const syncRes = await syncWithdrawalWithPayuStatus({
        withdrawalId: existing.id,
        actorUserId: adminUser.id,
      });
      if (!syncRes.ok) {
        return NextResponse.json(
          {
            error: syncRes.error ?? "Failed to refresh PayU status.",
            code: syncRes.code ?? "PAYU_STATUS_CHECK_FAILED",
          },
          { status: syncRes.status }
        );
      }
      return NextResponse.json(
        {
          withdrawal: syncRes.withdrawal,
          payu_status: syncRes.payu_status,
          message: syncRes.message,
        },
        { status: 200 }
      );
    }

    const nowIso = new Date().toISOString();

    if (parsed.data.action === "approve_payu_refund") {
      if (
        existing.status !== "PENDING" &&
        existing.status !== "APPROVED_PROCESSING" &&
        existing.status !== "FAILED"
      ) {
        return NextResponse.json(
          {
            error: `Cannot trigger PayU refund in status ${existing.status}.`,
            code: "INVALID_STATE",
          },
          { status: 409 }
        );
      }

      if (
        existing.request_type !== "order_source_refund" ||
        !existing.source_order_id
      ) {
        return NextResponse.json(
          {
            error:
              "Automated PayU refund is only available for order source refunds.",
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

      const retrySuffix =
        existing.status === "FAILED"
          ? `_r${Date.now().toString(36).slice(-5)}`
          : "";
      const refundToken = `fdr_${existing.id.replace(/-/g, "").slice(0, 20)}${retrySuffix}`;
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

      // IMPORTANT: Do NOT mark PAID or capture the wallet hold yet!
      // PayU source refunds take 5–7 business days; hold stays locked until confirmed.
      const payuRequestId = refundRes.request_id?.trim() || null;
      const ref = payuRequestId || refundRes.bank_ref_num || refundToken;
      const { data: locked } = await admin
        .from("withdrawal_requests")
        .update({
          status: "PROCESSING_PAYU",
          payu_request_id: payuRequestId,
          utr_or_ref: ref,
          admin_note: parsed.data.admin_note?.trim() || refundRes.raw_msg,
          processed_at: nowIso,
          processed_by: adminUser.id,
        })
        .eq("id", existing.id)
        .in("status", ["PENDING", "APPROVED_PROCESSING", "FAILED"])
        .select("*")
        .maybeSingle();

      if (!locked) {
        return NextResponse.json(
          { error: "Request state changed concurrently.", code: "INVALID_STATE" },
          { status: 409 }
        );
      }

      return NextResponse.json({
        withdrawal: sanitizeWithdrawalForUser(locked as RawWithdrawalRow),
        payu_refund: refundRes,
        message:
          "Refund initiated with PayU (usually 5–7 business days to reach bank).",
      });
    }

    if (parsed.data.action === "mark_paid") {
      if (
        existing.status !== "PENDING" &&
        existing.status !== "APPROVED_PROCESSING" &&
        existing.status !== "PROCESSING_PAYU" &&
        existing.status !== "FAILED"
      ) {
        return NextResponse.json(
          {
            error: `Cannot mark request PAID in status ${existing.status}.`,
            code: "INVALID_STATE",
          },
          { status: 409 }
        );
      }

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

      const settledAmountPaise = parsed.data.amount_paise ?? existing.amount_paise;
      if (settledAmountPaise > existing.amount_paise) {
        return NextResponse.json(
          {
            error: "Settled refund amount cannot exceed the requested hold amount.",
            code: "AMOUNT_EXCEEDS_REQUESTED",
          },
          { status: 400 }
        );
      }

      const alreadyCaptured = Boolean(
        existing.hold_already_captured || existing.settlement_ledger_entry_id
      );
      if (settledAmountPaise < existing.amount_paise && alreadyCaptured) {
        return NextResponse.json(
          {
            error:
              "Cannot record a partial amount because the full hold was already captured.",
            code: "HOLD_ALREADY_CAPTURED",
          },
          { status: 409 }
        );
      }

      const { data: locked } = await admin
        .from("withdrawal_requests")
        .update({
          status: "PAID",
          amount_paise: settledAmountPaise,
          utr_or_ref: utr,
          admin_note: parsed.data.admin_note?.trim() || null,
          processed_at: nowIso,
          processed_by: adminUser.id,
        })
        .eq("id", existing.id)
        .in("status", [
          "PENDING",
          "APPROVED_PROCESSING",
          "PROCESSING_PAYU",
          "FAILED",
        ])
        .select("*")
        .maybeSingle();

      if (!locked) {
        return NextResponse.json(
          { error: "Request state changed concurrently.", code: "INVALID_STATE" },
          { status: 409 }
        );
      }

      let finalRow = locked;
      if (!alreadyCaptured) {
        const debitRow = await captureWalletHoldAtomic({
          userId: existing.user_id,
          amountPaise: settledAmountPaise,
          orderId: existing.source_order_id ?? null,
          note:
            settledAmountPaise < existing.amount_paise
              ? `Partial withdrawal paid (UTR: ${utr})`
              : `Withdrawal paid (UTR: ${utr})`,
          idempotencyKey: `wd_debit_${existing.id}`,
        });

        const remainderPaise = existing.amount_paise - settledAmountPaise;
        if (remainderPaise > 0) {
          await releaseWalletHoldAtomic({
            userId: existing.user_id,
            amountPaise: remainderPaise,
            orderId: existing.source_order_id ?? null,
            note: `Unused hold released after partial manual refund (UTR: ${utr})`,
            idempotencyKey: `wd_partial_release_${existing.id}`,
          });
        }

        const { data: updatedRow } = await admin
          .from("withdrawal_requests")
          .update({
            settlement_ledger_entry_id: debitRow.id,
            hold_already_captured: true,
          })
          .eq("id", existing.id)
          .select("*")
          .single();
        if (updatedRow) finalRow = updatedRow;
      }

      return NextResponse.json({
        withdrawal: sanitizeWithdrawalForUser(finalRow as RawWithdrawalRow),
      });
    }

    // reject: require admin note and atomically RELEASE hold back to available balance
    if (
      existing.status !== "PENDING" &&
      existing.status !== "APPROVED_PROCESSING" &&
      existing.status !== "FAILED"
    ) {
      return NextResponse.json(
        {
          error: `Cannot reject request in status ${existing.status}.`,
          code: "INVALID_STATE",
        },
        { status: 409 }
      );
    }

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
      .in("status", ["PENDING", "APPROVED_PROCESSING", "FAILED"])
      .select("*")
      .maybeSingle();

    if (!locked) {
      return NextResponse.json(
        { error: "Request state changed concurrently.", code: "INVALID_STATE" },
        { status: 409 }
      );
    }

    const alreadyCaptured = Boolean(
      existing.hold_already_captured || existing.settlement_ledger_entry_id
    );
    const settlementRow = alreadyCaptured
      ? await creditWalletAtomic({
          userId: existing.user_id,
          amountPaise: existing.amount_paise,
          entryType: "CREDIT",
          orderId: existing.source_order_id ?? null,
          note: `Refund credits returned after failed PayU refund: ${note}`,
          idempotencyKey: `wd_refund_back_${existing.id}`,
        })
      : await releaseWalletHoldAtomic({
          userId: existing.user_id,
          amountPaise: existing.amount_paise,
          orderId: existing.source_order_id ?? null,
          note: `Withdrawal rejected: ${note}`,
          idempotencyKey: `wd_release_${existing.id}`,
        });

    const { data: finalRow } = await admin
      .from("withdrawal_requests")
      .update({ settlement_ledger_entry_id: settlementRow.id })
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
