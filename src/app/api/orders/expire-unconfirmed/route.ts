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
  // Safeguard #1: only allow cron secret auth when CRON_SECRET is configured and non-empty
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

async function handleExpireUnconfirmed(request: Request) {
  try {
    const cronToken = extractCronToken(request);
    if (!isValidCronSecret(cronToken)) {
      await requireRole(request, ["admin"]);
    }

    const result = await expireUnconfirmedOrders();
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return authErrorResponse(error);
  }
}

export async function GET(request: Request) {
  return handleExpireUnconfirmed(request);
}

export async function POST(request: Request) {
  return handleExpireUnconfirmed(request);
}
