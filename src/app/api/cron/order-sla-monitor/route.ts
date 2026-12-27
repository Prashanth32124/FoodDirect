import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { expireUnconfirmedOrders } from "@/lib/orders/expire";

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
 * Unified Order SLA Monitor (CRON_SECRET or Admin protected):
 * 1. Expires 3-minute restaurant confirmation timeouts (+ 100% auto-refund)
 * 2. Auto-reassigns drivers with 15+ mins no movement toward restaurant
 * 3. Flags active orders exceeding 90 minutes (100% penalty-free cancel unlocked)
 */
async function handleOrderSlaMonitor(request: Request) {
  try {
    const cronToken = extractCronToken(request);
    if (!isValidCronSecret(cronToken)) {
      await requireRole(request, ["admin"]);
    }

    const result = await expireUnconfirmedOrders();
    return NextResponse.json(
      {
        ok: true,
        ran_at: new Date().toISOString(),
        ...result,
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}

export async function GET(request: Request) {
  return handleOrderSlaMonitor(request);
}

export async function POST(request: Request) {
  return handleOrderSlaMonitor(request);
}
