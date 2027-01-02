import { NextResponse } from "next/server";
import {
  normalizePayuSettlementWebhookRecords,
  verifyPayuSettlementWebhookSignature,
} from "@/lib/payments/payu";
import { runPayuSettlementSync } from "@/lib/payments/payu-settlement-sync";

function parseBody(
  rawBody: string,
  contentType: string
): { payload: unknown; fields: Record<string, unknown> | null } | null {
  if (!rawBody.trim()) return null;

  if (contentType.includes("application/json")) {
    try {
      const parsed = JSON.parse(rawBody) as unknown;
      const fields =
        parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : null;
      return { payload: parsed, fields };
    } catch {
      return null;
    }
  }

  try {
    const params = new URLSearchParams(rawBody);
    const out: Record<string, string> = {};
    for (const [k, v] of params.entries()) {
      out[k] = v;
    }
    return { payload: out, fields: out };
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
  const rawBody = await request.text();
  const parsed = parseBody(rawBody, contentType);
  if (!parsed) {
    return NextResponse.json(
      {
        error: "Invalid PayU settlement webhook payload.",
        code: "INVALID_PAYLOAD",
      },
      { status: 400 }
    );
  }

  const valid = verifyPayuSettlementWebhookSignature({
    rawBody,
    headers: request.headers,
    parsedFields: parsed.fields,
  });

  if (!valid) {
    return NextResponse.json(
      {
        error: "Invalid PayU settlement webhook signature.",
        code: "INVALID_SIGNATURE",
      },
      { status: 401 }
    );
  }

  const records = normalizePayuSettlementWebhookRecords(parsed.payload);
  if (records.length === 0) {
    return NextResponse.json(
      {
        ok: true,
        ignored: true,
        message: "No settlement records found in payload.",
      },
      { status: 200 }
    );
  }

  const result = await runPayuSettlementSync({
    triggerSource: "WEBHOOK",
    preFetchedRecords: records,
  });

  return NextResponse.json(
    {
      ok: result.ok,
      kind: "settlement_webhook",
      status: result.status,
      fetched_count: result.fetched_count,
      matched_orders_count: result.matched_orders_count,
      gateway_utrs_recorded: result.gateway_utrs_recorded,
      merchant_utrs_recorded: result.merchant_utrs_recorded,
      message: result.message,
    },
    { status: result.ok ? 200 : 500 }
  );
}
