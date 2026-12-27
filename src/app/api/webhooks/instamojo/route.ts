import { NextResponse } from "next/server";
import { processSignedInstamojoWebhook } from "@/lib/payments/instamojo-webhook";

export async function POST(request: Request) {
  const rawFormBody = await request.text();
  const result = await processSignedInstamojoWebhook(rawFormBody);
  return NextResponse.json(result.body, { status: result.status });
}
