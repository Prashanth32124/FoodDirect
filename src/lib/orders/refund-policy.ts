import "server-only";

import { initiateGatewayRefund } from "@/lib/payments/provider";
import { createAdminClient } from "@/lib/supabase/admin";
import { creditWalletAtomic } from "@/lib/wallet";
import type {
  DoorstepDisputeAction,
  DoorstepDisputeItem,
  FaultParty,
  HandoverMode,
  OrderStatus,
  PhotoCaptureMeta,
  RefundDestination,
  RefundTicketRow,
  RefundTicketStatus,
} from "@/types/database";

export const QUALITY_CLAIM_WINDOW_MS = 2 * 60 * 60_000;
const REAL_RRN_REGEX = /^[A-Za-z0-9_-]{6,64}$/;

export class RefundPolicyError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 400, code = "REFUND_ERROR") {
    super(message);
    this.name = "RefundPolicyError";
    this.status = status;
    this.code = code;
  }
}

export interface PostDeliveryClaimOrderInput {
  status: OrderStatus | string;
  handover_mode?: HandoverMode | string | null;
  otp_verified_at?: string | null;
  delivered_at?: string | null;
  updated_at?: string | null;
}

export interface ClaimEligibilityResult {
  allowed: boolean;
  requires_photo: boolean;
  auto_approve_full_refund: boolean;
  priority: 1 | 2 | 3;
  code: string;
  reason: string;
}

export interface PostDeliveryClaimPolicySummary {
  missing_wrong_spillage_allowed: boolean;
  missing_wrong_spillage_reason: string;
  quality_claim_allowed: boolean;
  quality_claim_deadline_at: string | null;
  quality_claim_reason: string;
  unverified_delivery_auto_refund: boolean;
}

export function evaluatePostDeliveryClaimEligibility(
  order: PostDeliveryClaimOrderInput,
  issueType:
    | "MISSING_ITEM"
    | "WRONG_ITEM"
    | "SPILLAGE"
    | "FOOD_QUALITY"
    | "DELIVERED_NOT_RECEIVED",
  nowMs: number = Date.now()
): ClaimEligibilityResult {
  const mode = order.handover_mode ?? null;

  if (
    order.status === "DELIVERED" &&
    !order.otp_verified_at &&
    mode !== "GATE_DROP_WAIVED" &&
    mode !== "ADMIN_FORCE_CLOSED"
  ) {
    return {
      allowed: true,
      requires_photo: false,
      auto_approve_full_refund: true,
      priority: 1,
      code: "UNVERIFIED_DELIVERY_AUTO_REFUND",
      reason:
        "Order was marked delivered without OTP verification or gate-drop waiver. Flagged Priority 1 with automatic 100% refund approval.",
    };
  }

  if (issueType === "DELIVERED_NOT_RECEIVED") {
    return {
      allowed: true,
      requires_photo: false,
      auto_approve_full_refund: false,
      priority: 1,
      code: "DELIVERED_NOT_RECEIVED_ESCALATION",
      reason:
        "OTP verification log attached. Escalated as Priority 1 for immediate callback.",
    };
  }

  if (issueType === "FOOD_QUALITY") {
    const deliveredIso = order.delivered_at ?? order.updated_at ?? null;
    const deliveredMs = deliveredIso ? Date.parse(deliveredIso) : Number.NaN;
    if (order.status === "DELIVERED" && Number.isFinite(deliveredMs)) {
      if (nowMs - deliveredMs > QUALITY_CLAIM_WINDOW_MS) {
        return {
          allowed: false,
          requires_photo: true,
          auto_approve_full_refund: false,
          priority: 2,
          code: "QUALITY_WINDOW_EXPIRED",
          reason:
            "Food-quality claims (stale, spoiled, or foreign object) must be submitted within 2 hours of delivery.",
        };
      }
    }
    return {
      allowed: true,
      requires_photo: true,
      auto_approve_full_refund: false,
      priority: 2,
      code: "QUALITY_CLAIM_ELIGIBLE",
      reason:
        "Food-quality claim is eligible within 2 hours of delivery. A clear photo is mandatory.",
    };
  }

  if (mode === "ALL_ITEMS_CONFIRMED" || mode === "GATE_DROP_WAIVED") {
    return {
      allowed: false,
      requires_photo: false,
      auto_approve_full_refund: false,
      priority: 3,
      code:
        mode === "GATE_DROP_WAIVED"
          ? "BLOCKED_BY_GATE_DROP_WAIVER"
          : "BLOCKED_BY_ALL_ITEMS_CONFIRMED",
      reason:
        mode === "GATE_DROP_WAIVED"
          ? "Missing-item, wrong-item, and spillage refund claims do not apply after a Gate Drop waiver."
          : "Missing-item, wrong-item, and spillage refund claims are closed because all items were confirmed received at handover. Food-quality claims remain open for 2 hours with a photo.",
    };
  }

  return {
    allowed: true,
    requires_photo: true,
    auto_approve_full_refund: false,
    priority: 2,
    code: "CLAIM_ELIGIBLE",
    reason: "Claim is eligible for review.",
  };
}

export function buildPostDeliveryClaimPolicySummary(
  order: PostDeliveryClaimOrderInput,
  nowMs: number = Date.now()
): PostDeliveryClaimPolicySummary {
  const missingCheck = evaluatePostDeliveryClaimEligibility(
    order,
    "MISSING_ITEM",
    nowMs
  );
  const qualityCheck = evaluatePostDeliveryClaimEligibility(
    order,
    "FOOD_QUALITY",
    nowMs
  );
  const deliveredIso = order.delivered_at ?? order.updated_at ?? null;
  const deliveredMs = deliveredIso ? Date.parse(deliveredIso) : Number.NaN;
  const deadlineIso =
    order.status === "DELIVERED" && Number.isFinite(deliveredMs)
      ? new Date(deliveredMs + QUALITY_CLAIM_WINDOW_MS).toISOString()
      : null;

  return {
    missing_wrong_spillage_allowed: missingCheck.allowed,
    missing_wrong_spillage_reason: missingCheck.reason,
    quality_claim_allowed: qualityCheck.allowed,
    quality_claim_deadline_at: deadlineIso,
    quality_claim_reason: qualityCheck.reason,
    unverified_delivery_auto_refund: missingCheck.auto_approve_full_refund,
  };
}

export function calculateAffectedItemsRefundPaise(params: {
  action: DoorstepDisputeAction;
  totalPaise: number;
  foodSubtotalPaise: number;
  platformFeePaise: number;
  affectedItems: DoorstepDisputeItem[];
}): number {
  if (params.action === "FULL_REJECT") {
    return Math.max(0, Math.round(params.totalPaise));
  }

  const selectedFoodPaise = params.affectedItems.reduce((sum, item) => {
    const qty = Math.max(0, Math.round(item.qty));
    const unit = Math.max(0, Math.round(item.unit_price_paise));
    return sum + qty * unit;
  }, 0);

  if (selectedFoodPaise <= 0) {
    return 0;
  }

  const proportionatePlatformPaise =
    params.foodSubtotalPaise > 0 && params.platformFeePaise > 0
      ? Math.round(
          (selectedFoodPaise * params.platformFeePaise) /
            params.foodSubtotalPaise
        )
      : 0;

  return Math.min(
    Math.max(0, Math.round(params.totalPaise)),
    selectedFoodPaise + proportionatePlatformPaise
  );
}

export async function createOrGetRefundTicket(
  admin: ReturnType<typeof createAdminClient>,
  params: {
    orderId: string;
    customerId: string;
    issueType: string;
    refundAmountPaise: number;
    destination?: RefundDestination;
    status?: RefundTicketStatus;
    rrnNumber?: string | null;
    faultParty?: FaultParty | null;
    claimPhotoUrl?: string | null;
    claimPhotoMeta?: PhotoCaptureMeta | null;
    priority?: 1 | 2 | 3;
    notes?: string | null;
    affectedItems?: DoorstepDisputeItem[] | null;
    idempotencyKey?: string | null;
    resolvedAt?: string | null;
  }
): Promise<RefundTicketRow | null> {
  try {
    if (params.idempotencyKey) {
      const { data: existing } = await admin
        .from("refund_tickets")
        .select("*")
        .eq("refund_idempotency_key", params.idempotencyKey)
        .maybeSingle();
      if (existing) {
        return existing as RefundTicketRow;
      }
    }

    const { data, error } = await admin
      .from("refund_tickets")
      .insert({
        order_id: params.orderId,
        customer_id: params.customerId,
        issue_type: params.issueType,
        refund_amount_paise: Math.max(0, Math.round(params.refundAmountPaise)),
        destination: params.destination ?? "WALLET",
        status: params.status ?? "ISSUE_LOGGED",
        rrn_number: params.rrnNumber ?? null,
        fault_party: params.faultParty ?? null,
        claim_photo_url: params.claimPhotoUrl ?? null,
        claim_photo_meta: params.claimPhotoMeta ?? null,
        priority: params.priority ?? 2,
        notes: params.notes ?? null,
        affected_items_json: params.affectedItems ?? null,
        refund_idempotency_key: params.idempotencyKey ?? null,
        resolved_at: params.resolvedAt ?? null,
      })
      .select("*")
      .maybeSingle();

    if (error) {
      if (
        params.idempotencyKey &&
        (error.code === "23505" ||
          error.message.toLowerCase().includes("duplicate"))
      ) {
        const { data: existing } = await admin
          .from("refund_tickets")
          .select("*")
          .eq("refund_idempotency_key", params.idempotencyKey)
          .maybeSingle();
        return (existing as RefundTicketRow | null) ?? null;
      }
      console.warn("[FoodDirect][RefundTicket] insert failed:", error.message);
      return null;
    }

    return (data as RefundTicketRow | null) ?? null;
  } catch (err) {
    console.warn(
      "[FoodDirect][RefundTicket] skipped:",
      err instanceof Error ? err.message : String(err)
    );
    return null;
  }
}

/**
 * Executes a refund payout strictly with real RRN integrity (ZERO fake RRNs):
 * - `WALLET`: Credits customer atomically via `creditWalletAtomic` -> `CREDITED`.
 * - `ORIGINAL_SOURCE`:
 *    1. If a real RRN override is provided by admin, validates format & stores it.
 *    2. Otherwise attempts real gateway refund via `initiateGatewayRefund`.
 *    3. If manual fallback is required:
 *       - Admin (`requireRrnForManual: true`): throws `400 RRN_REQUIRED`.
 *       - Customer (`select-destination`): keeps ticket in `APPROVED` with `rrn_number: null`
 *         awaiting finance desk RRN entry.
 */
export async function executeRefundPayout(
  admin: ReturnType<typeof createAdminClient>,
  ticket: RefundTicketRow,
  destination: RefundDestination,
  options?: {
    rrnOverride?: string | null;
    markCreditedImmediately?: boolean;
    requireRrnForManual?: boolean;
    faultParty?: FaultParty | null;
    notes?: string | null;
    amountPaiseOverride?: number | null;
  }
): Promise<RefundTicketRow> {
  const nowIso = new Date().toISOString();
  const amountPaise =
    typeof options?.amountPaiseOverride === "number" &&
    options.amountPaiseOverride >= 0
      ? Math.round(options.amountPaiseOverride)
      : ticket.refund_amount_paise;

  const patch: Record<string, unknown> = {
    destination,
    refund_amount_paise: amountPaise,
    ...(options?.faultParty !== undefined
      ? { fault_party: options.faultParty }
      : {}),
    ...(options?.notes !== undefined ? { notes: options.notes } : {}),
  };

  if (destination === "WALLET") {
    if (amountPaise > 0 && ticket.status !== "CREDITED") {
      await creditWalletAtomic({
        userId: ticket.customer_id,
        amountPaise,
        entryType: "CREDIT",
        orderId: ticket.order_id,
        note: `Instant wallet refund (${ticket.issue_type})`,
        idempotencyKey: `refund_ticket_${ticket.id}`,
      });
    }
    patch.status = "CREDITED";
    patch.resolved_at = nowIso;
  } else {
    const providedRrn = options?.rrnOverride?.trim() || "";
    const existingRrn = ticket.rrn_number?.trim() || "";

    if (providedRrn) {
      if (!REAL_RRN_REGEX.test(providedRrn)) {
        throw new RefundPolicyError(
          "RRN must be 6-64 alphanumeric, hyphen, or underscore characters.",
          400,
          "INVALID_RRN"
        );
      }
      patch.rrn_number = providedRrn.toUpperCase();
      patch.status = options?.markCreditedImmediately ? "CREDITED" : "INITIATED";
      if (options?.markCreditedImmediately) {
        patch.resolved_at = nowIso;
      }
    } else if (existingRrn) {
      patch.rrn_number = existingRrn;
      patch.status = options?.markCreditedImmediately ? "CREDITED" : "INITIATED";
      if (options?.markCreditedImmediately) {
        patch.resolved_at = nowIso;
      }
    } else {
      // Attempt real programmatic gateway refund only if order had real PG payment
      let gatewayResult:
        | {
            ok: true;
            provider: string;
            rrn_number: string | null;
            gateway_refund_id: string;
            gateway_status?: string | null;
          }
        | { ok: false; manual_required: true; reason: string } = {
        ok: false,
        manual_required: true,
        reason: "No payment gateway reference available for programmatic refund.",
      };

      if (amountPaise > 0) {
        const { data: orderData } = await admin
          .from("orders")
          .select("id, upi_paid_paise, pg_payment_session_id, pg_payment_id")
          .eq("id", ticket.order_id)
          .maybeSingle();

        const orderRow = orderData as {
          id?: string;
          upi_paid_paise?: number | null;
          pg_payment_session_id?: string | null;
          pg_payment_id?: string | null;
        } | null;

        if (orderRow && (orderRow.upi_paid_paise ?? 0) > 0) {
          gatewayResult = await initiateGatewayRefund({
            orderId: ticket.order_id,
            pgPaymentSessionId: orderRow.pg_payment_session_id ?? null,
            pgPaymentId: orderRow.pg_payment_id ?? null,
            refundTicketId: ticket.id,
            amountPaise: Math.min(amountPaise, orderRow.upi_paid_paise ?? amountPaise),
            idempotencyKey: `refund_src_${ticket.id.replace(/-/g, "")}`,
            reason: `Food Direct refund (${ticket.issue_type})`,
          });
        }
      }

      if (gatewayResult.ok) {
        patch.gateway_refund_id = gatewayResult.gateway_refund_id;
        patch.gateway_refund_meta = {
          provider: gatewayResult.provider,
          gateway_refund_id: gatewayResult.gateway_refund_id,
          status: gatewayResult.gateway_status ?? "pending",
          initiated_at: nowIso,
        };
        if (gatewayResult.rrn_number) {
          patch.rrn_number = gatewayResult.rrn_number;
          patch.status = options?.markCreditedImmediately
            ? "CREDITED"
            : "INITIATED";
          if (options?.markCreditedImmediately) {
            patch.resolved_at = nowIso;
          }
        } else {
          // Razorpay refund initiated without immediate acquirer RRN:
          // NEVER fabricate fake RRN — sync real RRN on `refund.processed` webhook.
          patch.rrn_number = null;
          patch.status = "INITIATED";
          patch.notes =
            options?.notes ??
            `Refund ${gatewayResult.gateway_refund_id} initiated via ${gatewayResult.provider} — awaiting bank RRN on settlement.`;
        }
      } else {
        if (options?.requireRrnForManual) {
          throw new RefundPolicyError(
            "Enter a real bank/gateway RRN before marking this original-source refund as INITIATED.",
            400,
            "RRN_REQUIRED"
          );
        }
        // Manual fallback for customer request: keep ticket APPROVED with NO fake RRN
        patch.rrn_number = null;
        patch.status = "APPROVED";
        patch.notes =
          options?.notes ??
          ticket.notes ??
          "Original source refund requested — awaiting finance desk RRN confirmation.";
      }
    }
  }

  const { data: updated, error } = await admin
    .from("refund_tickets")
    .update(patch)
    .eq("id", ticket.id)
    .select("*")
    .single();

  if (error || !updated) {
    throw new Error(error?.message ?? "Failed to update refund ticket.");
  }

  return updated as RefundTicketRow;
}
