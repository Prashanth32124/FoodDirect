import { NextResponse } from "next/server";
import { authErrorResponse, requireRole } from "@/lib/auth";
import {
  computeDailyReconciliation,
  computeWalletIntegrity,
  getTodayIstDateString,
  isValidIstDateString,
  type EnrichedPayoutTransfer,
} from "@/lib/finance/reconciliation";
import { STALE_INITIATED_MS } from "@/lib/payments/retry";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OrderStatus, PayoutStatus } from "@/types/database";

interface RawUrgentTransfer {
  id: string;
  order_id: string;
  recipient_type: string;
  recipient_id: string;
  amount_paise: number;
  pg_transfer_ref: string | null;
  status: PayoutStatus;
  retry_count: number;
  last_error: string | null;
  idempotency_key: string;
  created_at: string;
  updated_at: string;
}

export interface UrgentPayoutTransfer extends EnrichedPayoutTransfer {
  is_stale_initiated?: boolean;
}

export async function GET(request: Request) {
  try {
    await requireRole(request, ["admin"]);

    const url = new URL(request.url);
    const dateParam = url.searchParams.get("date")?.trim();
    const dateIst = dateParam && dateParam.length > 0 ? dateParam : getTodayIstDateString();

    if (!isValidIstDateString(dateIst)) {
      return NextResponse.json(
        { error: "Invalid date parameter (expected YYYY-MM-DD in IST).", code: "INVALID_DATE" },
        { status: 400 }
      );
    }

    const [{ reconciliation, day_payouts }, wallet_integrity] = await Promise.all([
      computeDailyReconciliation(dateIst),
      computeWalletIntegrity(),
    ]);

    // Fetch ALL unresolved RETRY/FAILED payout transfers AND stale INITIATED (>5m) across ALL dates
    const admin = createAdminClient();
    const nowMs = Date.now();
    const staleCutoffIso = new Date(nowMs - STALE_INITIATED_MS).toISOString();

    const [{ data: urgentData, error: urgentError }, { data: initiatedData, error: initError }] =
      await Promise.all([
        admin
          .from("payout_transfers")
          .select(
            "id, order_id, recipient_type, recipient_id, amount_paise, pg_transfer_ref, status, retry_count, last_error, idempotency_key, created_at, updated_at"
          )
          .in("status", ["RETRY", "FAILED"])
          .order("updated_at", { ascending: true }),
        admin
          .from("payout_transfers")
          .select(
            "id, order_id, recipient_type, recipient_id, amount_paise, pg_transfer_ref, status, retry_count, last_error, idempotency_key, created_at, updated_at"
          )
          .eq("status", "INITIATED")
          .lt("updated_at", staleCutoffIso)
          .order("updated_at", { ascending: true }),
      ]);

    if (urgentError || initError) {
      return NextResponse.json(
        {
          error: (urgentError ?? initError)?.message ?? "Failed to query urgent payouts.",
          code: "DB_ERROR",
        },
        { status: 500 }
      );
    }

    const staleInitiatedRows = ((initiatedData ?? []) as RawUrgentTransfer[]).filter(
      (t) => {
        const ms = Date.parse(t.updated_at);
        return Number.isFinite(ms) && ms < nowMs - STALE_INITIATED_MS;
      }
    );

    const seenIds = new Set<string>();
    const rawUrgent: RawUrgentTransfer[] = [];
    for (const row of [...((urgentData ?? []) as RawUrgentTransfer[]), ...staleInitiatedRows]) {
      if (!seenIds.has(row.id)) {
        seenIds.add(row.id);
        rawUrgent.push(row);
      }
    }

    const orderMap = new Map<
      string,
      { id: string; order_code: string; status: OrderStatus; restaurant_id: string }
    >();
    const restaurantMap = new Map<string, string>();

    if (rawUrgent.length > 0) {
      const orderIds = [...new Set(rawUrgent.map((t) => t.order_id))];
      const { data: orderRows } = await admin
        .from("orders")
        .select("id, order_code, status, restaurant_id")
        .in("id", orderIds);

      for (const o of (orderRows ?? []) as Array<{
        id: string;
        order_code: string;
        status: OrderStatus;
        restaurant_id: string;
      }>) {
        orderMap.set(o.id, o);
      }

      const restIds = [
        ...new Set(
          rawUrgent.map((t) => orderMap.get(t.order_id)?.restaurant_id ?? t.recipient_id)
        ),
      ];
      if (restIds.length > 0) {
        const { data: restRows } = await admin
          .from("restaurants")
          .select("id, name")
          .in("id", restIds);
        for (const r of (restRows ?? []) as Array<{ id: string; name: string }>) {
          restaurantMap.set(r.id, r.name);
        }
      }
    }

    const urgent_payouts: UrgentPayoutTransfer[] = rawUrgent.map((t) => {
      const ord = orderMap.get(t.order_id);
      const restId = ord?.restaurant_id ?? t.recipient_id;
      const isStaleInitiated =
        t.status === "INITIATED" &&
        Date.parse(t.updated_at) < nowMs - STALE_INITIATED_MS;
      return {
        id: t.id,
        order_id: t.order_id,
        order_code: ord?.order_code ?? t.order_id.slice(0, 8),
        order_status: ord?.status ?? null,
        restaurant_id: restId,
        restaurant_name: restaurantMap.get(restId) ?? "Restaurant",
        recipient_type: t.recipient_type,
        amount_paise: t.amount_paise,
        pg_transfer_ref: t.pg_transfer_ref,
        status: t.status,
        retry_count: t.retry_count,
        last_error: t.last_error,
        idempotency_key: t.idempotency_key,
        created_at: t.created_at,
        updated_at: t.updated_at,
        ...(isStaleInitiated ? { is_stale_initiated: true } : {}),
      };
    });

    const urgent_total_paise = urgent_payouts.reduce(
      (sum, t) => sum + t.amount_paise,
      0
    );

    return NextResponse.json({
      reconciliation,
      urgent_payouts,
      urgent_total_paise,
      wallet_integrity,
      day_payouts,
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
