import "server-only";

import {
  fetchPayuSettlementDetails,
  type NormalizedPayuSettlementRecord,
  type PayuSettlementFetchResult,
} from "@/lib/payments/payu";
import { getPayuChildMid } from "@/lib/payments/payu-split";
import { createAdminClient } from "@/lib/supabase/admin";
import type {
  PayuSettlementScope,
  PayuSettlementSyncRunRow,
  PayuSettlementSyncRunStatus,
  PayuSettlementSyncSource,
} from "@/types/database";

export interface PayuSettlementSyncSummary {
  last_run: PayuSettlementSyncRunRow | null;
  api_configured: boolean;
  flagged_customer_ref_count: number;
}

export interface RunPayuSettlementSyncResult {
  ok: boolean;
  run: PayuSettlementSyncRunRow | null;
  status: PayuSettlementSyncRunStatus;
  date_ist: string;
  fetched_count: number;
  matched_orders_count: number;
  gateway_utrs_recorded: number;
  merchant_utrs_recorded: number;
  http_status: number | null;
  message: string;
}

const IST_DATE_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function formatIstDate(date: Date): string {
  return IST_DATE_FORMATTER.format(date);
}

function getDefaultSyncDatesIst(now: Date = new Date()): string[] {
  const today = formatIstDate(now);
  const yesterday = formatIstDate(new Date(now.getTime() - 24 * 60 * 60 * 1000));
  return today === yesterday ? [today] : [today, yesterday];
}

function isPayuSettlementApiConfigured(): boolean {
  const mode = process.env.PAYMENT_MODE?.trim().toLowerCase();
  if (mode === "mock") return false;
  return Boolean(
    process.env.PAYU_MERCHANT_KEY?.trim() &&
      process.env.PAYU_MERCHANT_SALT?.trim()
  );
}

function buildSettlementIdempotencyKey(
  scope: PayuSettlementScope,
  record: NormalizedPayuSettlementRecord,
  orderId: string | null
): string {
  const mid = (record.merchant_mid ?? "main").trim() || "main";
  const ref =
    (record.payu_settlement_id ?? record.utr_number ?? "pending").trim() ||
    "pending";
  const txnKey =
    (record.mihpayid ?? record.txnid ?? orderId ?? "unknown").trim() ||
    "unknown";
  return `payu_settle:${scope}:${mid}:${ref}:${txnKey}`;
}

interface MatchedOrder {
  id: string;
  pg_payment_id: string | null;
  pg_payment_session_id: string | null;
  restaurant_id: string;
}

interface MatchedSplit {
  id: string;
  order_id: string;
  restaurant_id: string;
  restaurant_status: string;
  payu_split_ref: string | null;
  settlement_utr: string | null;
  gateway_settlement_utr: string | null;
}

interface MatchedRestaurant {
  id: string;
  settlement_mode: string | null;
  payu_child_merchant_key: string | null;
}

async function persistSyncRun(
  admin: ReturnType<typeof createAdminClient>,
  row: Omit<PayuSettlementSyncRunRow, "id">
): Promise<PayuSettlementSyncRunRow | null> {
  try {
    const { data } = await admin
      .from("payu_settlement_sync_runs")
      .insert(row)
      .select("*")
      .maybeSingle();
    return (data as PayuSettlementSyncRunRow | null) ?? null;
  } catch {
    return null;
  }
}

async function findOrderForRecord(
  admin: ReturnType<typeof createAdminClient>,
  record: NormalizedPayuSettlementRecord
): Promise<MatchedOrder | null> {
  if (record.mihpayid) {
    try {
      const { data } = await admin
        .from("orders")
        .select("id, pg_payment_id, pg_payment_session_id, restaurant_id")
        .eq("pg_payment_id", record.mihpayid)
        .maybeSingle();
      if (data) return data as MatchedOrder;
    } catch {
      // fall through to txnid lookup
    }
  }
  if (record.txnid) {
    try {
      const { data } = await admin
        .from("orders")
        .select("id, pg_payment_id, pg_payment_session_id, restaurant_id")
        .eq("pg_payment_session_id", record.txnid)
        .maybeSingle();
      if (data) return data as MatchedOrder;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Automated, idempotent PayU settlement / UTR sync engine.
 * Strictly separates inbound customer/gateway settlements (PayU -> Food Direct)
 * from outgoing merchant payouts (Food Direct -> Kitchen):
 * - Outgoing merchant split UTRs are ONLY applied when:
 *   1. Restaurant `settlement_mode === 'payu_split'`
 *   2. Valid `payu_child_merchant_key` maps to a numeric `childMid` in `PAYU_CHILD_MIDS`
 *   3. Split row already has a non-empty `payu_split_ref`
 *   4. `record.merchant_mid === childMid`
 *   5. `record.settlement_status === 'SETTLED'`
 *   6. Non-empty `record.utr_number` differs from `mihpayid`, `orders.pg_payment_id`,
 *      and `gateway_settlement_utr`.
 * - Every other settlement record is classified as `GATEWAY_INBOUND` and updates
 *   ONLY `gateway_*` columns, never overwriting outgoing `settlement_utr` or `settled_at`.
 */
export async function runPayuSettlementSync(options: {
  triggerSource: PayuSettlementSyncSource;
  dateIst?: string | null;
  triggeredBy?: string | null;
  preFetchedRecords?: NormalizedPayuSettlementRecord[];
  maxRetries?: number;
  retryDelayMs?: number;
}): Promise<RunPayuSettlementSyncResult> {
  const admin = createAdminClient();
  const startedAt = new Date().toISOString();
  const explicitDate = options.dateIst?.trim() || null;
  const targetDates = explicitDate ? [explicitDate] : getDefaultSyncDatesIst();
  const dateLabel = targetDates.join(",");

  let records: NormalizedPayuSettlementRecord[] = [];
  let status: PayuSettlementSyncRunStatus = "OK";
  let httpStatus: number | null = null;
  const messages: string[] = [];

  if (options.preFetchedRecords) {
    records = options.preFetchedRecords;
    messages.push(
      `Received ${records.length} settlement record(s) from ${options.triggerSource}.`
    );
  } else if (!isPayuSettlementApiConfigured()) {
    status = "SKIPPED_UNCONFIGURED";
    const message =
      "PayU settlement sync skipped: PAYMENT_MODE is mock or PayU credentials are unset. Manual ledger continues safely.";
    const finishedAt = new Date().toISOString();
    const run = await persistSyncRun(admin, {
      trigger_source: options.triggerSource,
      status,
      date_ist: dateLabel,
      fetched_count: 0,
      matched_orders_count: 0,
      gateway_utrs_recorded: 0,
      merchant_utrs_recorded: 0,
      http_status: null,
      message,
      triggered_by: options.triggeredBy ?? null,
      started_at: startedAt,
      finished_at: finishedAt,
    });
    return {
      ok: true,
      run,
      status,
      date_ist: dateLabel,
      fetched_count: 0,
      matched_orders_count: 0,
      gateway_utrs_recorded: 0,
      merchant_utrs_recorded: 0,
      http_status: null,
      message,
    };
  } else {
    const results: PayuSettlementFetchResult[] = [];
    for (const d of targetDates) {
      const res = await fetchPayuSettlementDetails(d, {
        maxRetries: options.maxRetries,
        retryDelayMs: options.retryDelayMs,
      });
      results.push(res);
      if (res.http_status !== null) httpStatus = res.http_status;
      messages.push(res.message);
      if (res.ok) {
        records.push(...res.records);
      }
    }

    const okCount = results.filter((r) => r.ok).length;
    const unavailCount = results.filter((r) => r.status === "API_UNAVAILABLE").length;

    if (okCount === 0 && unavailCount > 0) {
      status = "API_UNAVAILABLE";
    } else if (okCount === 0) {
      status = "ERROR";
    } else if (okCount < results.length) {
      status = "PARTIAL";
    } else {
      status = "OK";
    }
  }

  let matchedOrdersCount = 0;
  let gatewayUtrsRecorded = 0;
  let merchantUtrsRecorded = 0;
  const matchedOrderIds = new Set<string>();
  const nowIso = new Date().toISOString();

  for (const record of records) {
    const order = await findOrderForRecord(admin, record);
    let split: MatchedSplit | null = null;
    let restaurant: MatchedRestaurant | null = null;

    if (order) {
      if (!matchedOrderIds.has(order.id)) {
        matchedOrderIds.add(order.id);
        matchedOrdersCount += 1;
      }
      try {
        const { data: splitRow } = await admin
          .from("order_settlement_splits")
          .select(
            "id, order_id, restaurant_id, restaurant_status, payu_split_ref, settlement_utr, gateway_settlement_utr"
          )
          .eq("order_id", order.id)
          .maybeSingle();
        split = (splitRow as MatchedSplit | null) ?? null;
      } catch {
        split = null;
      }

      try {
        const { data: restRow } = await admin
          .from("restaurants")
          .select("id, settlement_mode, payu_child_merchant_key")
          .eq("id", order.restaurant_id)
          .maybeSingle();
        restaurant = (restRow as MatchedRestaurant | null) ?? null;
      } catch {
        restaurant = null;
      }
    }

    const childKey = restaurant?.payu_child_merchant_key?.trim() || null;
    const childMid = childKey ? getPayuChildMid(childKey) : null;
    const cleanUtr = record.utr_number?.trim() || null;
    const cleanMihpayid = (record.mihpayid ?? order?.pg_payment_id ?? "").trim();
    const isDistinctFromCustomerRef = Boolean(
      cleanUtr &&
        cleanUtr !== cleanMihpayid &&
        cleanUtr !== (order?.pg_payment_id ?? "").trim()
    );

    const isMerchantSplitOutgoing = Boolean(
      order &&
        split &&
        restaurant?.settlement_mode === "payu_split" &&
        childMid &&
        split.payu_split_ref &&
        split.payu_split_ref.trim() &&
        record.merchant_mid &&
        record.merchant_mid.trim() === childMid &&
        record.settlement_status === "SETTLED" &&
        cleanUtr &&
        isDistinctFromCustomerRef &&
        cleanUtr !== (split.gateway_settlement_utr ?? "").trim()
    );

    const scope: PayuSettlementScope = isMerchantSplitOutgoing
      ? "MERCHANT_SPLIT_OUTGOING"
      : "GATEWAY_INBOUND";

    const idempotencyKey = buildSettlementIdempotencyKey(
      scope,
      record,
      order?.id ?? null
    );

    const safeUtrForRecord =
      cleanUtr && isDistinctFromCustomerRef ? cleanUtr : null;

    try {
      await admin.from("payu_gateway_settlements").upsert(
        {
          idempotency_key: idempotencyKey,
          settlement_scope: scope,
          order_id: order?.id ?? null,
          split_id: split?.id ?? null,
          mihpayid: cleanMihpayid || null,
          txnid: record.txnid ?? order?.pg_payment_session_id ?? null,
          payu_settlement_id: record.payu_settlement_id,
          utr_number: safeUtrForRecord,
          merchant_mid: record.merchant_mid,
          amount_paise: record.amount_paise,
          settlement_status: record.settlement_status,
          settled_at: record.settled_at,
          sync_source: options.triggerSource,
          synced_at: nowIso,
        },
        { onConflict: "idempotency_key" }
      );
    } catch {
      // keep processing remaining records cleanly
    }

    if (!split) continue;

    if (scope === "GATEWAY_INBOUND") {
      const gatewayPatch: Record<string, unknown> = {
        gateway_settlement_status: record.settlement_status,
        gateway_synced_at: nowIso,
        gateway_sync_source: options.triggerSource,
      };
      if (cleanMihpayid) gatewayPatch.gateway_payment_id = cleanMihpayid;
      if (record.payu_settlement_id) {
        gatewayPatch.gateway_settlement_id = record.payu_settlement_id;
      }
      if (safeUtrForRecord) {
        gatewayPatch.gateway_settlement_utr = safeUtrForRecord;
      }
      if (record.settled_at) {
        gatewayPatch.gateway_settled_at = record.settled_at;
      }

      try {
        await admin
          .from("order_settlement_splits")
          .update(gatewayPatch)
          .eq("id", split.id);
        if (
          safeUtrForRecord &&
          safeUtrForRecord !== (split.gateway_settlement_utr ?? "").trim()
        ) {
          gatewayUtrsRecorded += 1;
        }
      } catch {
        // leave historical split untouched on update error
      }
    } else if (
      safeUtrForRecord &&
      (split.restaurant_status === "PAYU_RELEASE_REQUESTED" ||
        split.restaurant_status === "RELEASED_ON_QR_SCAN")
    ) {
      try {
        const { data: updatedSplit } = await admin
          .from("order_settlement_splits")
          .update({
            restaurant_status: "SETTLED",
            settlement_utr: safeUtrForRecord,
            settled_at: record.settled_at ?? nowIso,
            outgoing_utr_source:
              options.triggerSource === "WEBHOOK"
                ? "PAYU_SPLIT_WEBHOOK"
                : "PAYU_SPLIT_SYNC",
            outgoing_utr_matches_customer_ref: false,
          })
          .eq("id", split.id)
          .in("restaurant_status", [
            "PAYU_RELEASE_REQUESTED",
            "RELEASED_ON_QR_SCAN",
          ])
          .select("id")
          .maybeSingle();

        if (updatedSplit?.id) {
          merchantUtrsRecorded += 1;
        }
      } catch {
        // trigger-protected or concurrent update — safe to skip
      }
    }
  }

  const finishedAt = new Date().toISOString();
  const message =
    messages.filter(Boolean).join(" ").slice(0, 400) ||
    `Synced ${records.length} record(s).`;

  const run = await persistSyncRun(admin, {
    trigger_source: options.triggerSource,
    status,
    date_ist: dateLabel,
    fetched_count: records.length,
    matched_orders_count: matchedOrdersCount,
    gateway_utrs_recorded: gatewayUtrsRecorded,
    merchant_utrs_recorded: merchantUtrsRecorded,
    http_status: httpStatus,
    message,
    triggered_by: options.triggeredBy ?? null,
    started_at: startedAt,
    finished_at: finishedAt,
  });

  return {
    ok: status !== "ERROR",
    run,
    status,
    date_ist: dateLabel,
    fetched_count: records.length,
    matched_orders_count: matchedOrdersCount,
    gateway_utrs_recorded: gatewayUtrsRecorded,
    merchant_utrs_recorded: merchantUtrsRecorded,
    http_status: httpStatus,
    message,
  };
}

export async function getLatestPayuSettlementSyncSummary(): Promise<PayuSettlementSyncSummary> {
  const admin = createAdminClient();
  const apiConfigured = isPayuSettlementApiConfigured();
  let lastRun: PayuSettlementSyncRunRow | null = null;
  let flaggedCustomerRefCount = 0;

  try {
    const { data } = await admin
      .from("payu_settlement_sync_runs")
      .select("*")
      .order("finished_at", { ascending: false })
      .limit(1);
    if (Array.isArray(data) && data[0]) {
      lastRun = data[0] as PayuSettlementSyncRunRow;
    }
  } catch {
    lastRun = null;
  }

  try {
    const { data: flagged } = await admin
      .from("order_settlement_splits")
      .select("id")
      .eq("outgoing_utr_matches_customer_ref", true);
    if (Array.isArray(flagged)) {
      flaggedCustomerRefCount = flagged.length;
    }
  } catch {
    flaggedCustomerRefCount = 0;
  }

  return {
    last_run: lastRun,
    api_configured: apiConfigured,
    flagged_customer_ref_count: flaggedCustomerRefCount,
  };
}
