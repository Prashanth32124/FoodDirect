import { NextResponse } from "next/server";
import { processSignedCashfreeWebhook } from "@/lib/payments/webhook-handler";

export async function POST(request: Request) {
  const rawBody = await request.text();
  const timestamp = request.headers.get("x-webhook-timestamp");
  const signature = request.headers.get("x-webhook-signature");

  const result = await processSignedCashfreeWebhook({
    rawBody,
    timestamp,
    signature,
  });

  return NextResponse.json(result.body, { status: result.status });
}
