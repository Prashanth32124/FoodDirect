import { NextResponse } from "next/server";
import { verifyPinMatchesAddress } from "@/lib/address-verification";
import { validateStructuredDeliveryAddress } from "@/lib/delivery-address";
import {
  checkRateLimit,
  getClientIp,
  rateLimitExceededResponse,
} from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const limit = checkRateLimit(`address-validate:${getClientIp(request)}`, {
    maxRequests: 30,
    windowMs: 60_000,
  });
  if (!limit.allowed) {
    return rateLimitExceededResponse(limit.retryAfterSeconds);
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

  const validation = validateStructuredDeliveryAddress(rawBody);
  if (!validation.valid) {
    return NextResponse.json(
      {
        error: validation.message,
        code: "INVALID_ADDRESS",
        field_errors: validation.fieldErrors,
      },
      { status: 400 }
    );
  }

  const verification = await verifyPinMatchesAddress(validation.data);

  if (verification.match_status === "MISMATCH_BLOCKED") {
    return NextResponse.json(
      {
        error: verification.message,
        code: verification.code ?? "PIN_ADDRESS_MISMATCH",
        field_errors: verification.field_errors,
        verification,
      },
      { status: 400 }
    );
  }

  return NextResponse.json(
    {
      valid: verification.ok,
      formatted_address: validation.formattedAddress,
      address: validation.data,
      verification,
    },
    { status: 200 }
  );
}
