import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import {
  getLatestPayuSettlementSyncSummary,
  runPayuSettlementSync,
} from "@/lib/payments/payu-settlement-sync";

const syncBodySchema = z.object({
  date_ist: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "date_ist must be YYYY-MM-DD.")
    .optional(),
});

function extractCronToken(request: Request): string | null {
  const headerToken = request.headers.get("x-cron-secret");
  if (headerToken && headerToken.trim().length > 0) {
    return headerToken.trim();
  }
  const authHeader = request.headers.get("authorization");
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    return token.length > 0 ? token : null;
  }
  return null;
}

function isValidCronSecret(provided: string | null): boolean {
  const expected = process.env.CRON_SECRET?.trim();
  if (!expected || !provided) {
    return false;
  }
  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(provided, "utf8");
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * GET /api/admin/settlements/sync-payu
 * - Cron (valid CRON_SECRET): runs automated sync for today + yesterday IST.
 * - Admin with `?run=1`: runs manual sync.
 * - Admin without `?run=1`: returns latest sync summary.
 */
export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const dateParam = url.searchParams.get("date_ist")?.trim() || undefined;
    if (dateParam && !/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
      return NextResponse.json(
        { error: "date_ist must be YYYY-MM-DD.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    const cronToken = extractCronToken(request);
    if (isValidCronSecret(cronToken)) {
      const result = await runPayuSettlementSync({
        triggerSource: "CRON",
        dateIst: dateParam ?? null,
      });
      return NextResponse.json(result, { status: 200 });
    }

    const user = await requireRole(request, ["admin"]);
    if (url.searchParams.get("run") === "1") {
      const result = await runPayuSettlementSync({
        triggerSource: "ADMIN",
        dateIst: dateParam ?? null,
        triggeredBy: user.id,
      });
      return NextResponse.json(result, { status: 200 });
    }

    const summary = await getLatestPayuSettlementSyncSummary();
    return NextResponse.json(summary, { status: 200 });
  } catch (error) {
    return authErrorResponse(error);
  }
}

/**
 * POST /api/admin/settlements/sync-payu
 * Triggers an idempotent PayU settlement/UTR sync run (CRON_SECRET or admin role).
 */
export async function POST(request: Request) {
  try {
    let triggerSource: "CRON" | "ADMIN" = "ADMIN";
    let triggeredBy: string | null = null;

    const cronToken = extractCronToken(request);
    if (isValidCronSecret(cronToken)) {
      triggerSource = "CRON";
    } else {
      const user = await requireRole(request, ["admin"]);
      triggerSource = "ADMIN";
      triggeredBy = user.id;
    }

    let dateIst: string | null = null;
    const rawText = await request.text().catch(() => "");
    if (rawText.trim()) {
      let json: unknown;
      try {
        json = JSON.parse(rawText);
      } catch {
        return NextResponse.json(
          { error: "Invalid JSON request body.", code: "INVALID_JSON" },
          { status: 400 }
        );
      }
      const parsed = syncBodySchema.safeParse(json);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error: parsed.error.issues[0]?.message ?? "Invalid request body.",
            code: "VALIDATION_ERROR",
          },
          { status: 400 }
        );
      }
      dateIst = parsed.data.date_ist ?? null;
    }

    const result = await runPayuSettlementSync({
      triggerSource,
      dateIst,
      triggeredBy,
    });
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return authErrorResponse(error);
  }
}
