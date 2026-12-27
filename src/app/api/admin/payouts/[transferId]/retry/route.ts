import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { retryPayoutTransfer } from "@/lib/payments/retry";

const uuidSchema = z.string().uuid();

interface RouteContext {
  params: Promise<{ transferId: string }>;
}

export async function POST(request: Request, context: RouteContext) {
  try {
    await requireRole(request, ["admin"]);

    const { transferId } = await context.params;
    const validId = uuidSchema.safeParse(transferId);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid transferId (must be UUID).", code: "INVALID_ID" },
        { status: 400 }
      );
    }

    const result = await retryPayoutTransfer(validId.data, {
      allowFailedManualRetry: true,
    });

    if (!result.ok) {
      return NextResponse.json(
        {
          error: result.error,
          code: result.code,
          transfer_id: result.transfer_id,
          status: result.status,
          retry_count: result.retry_count,
        },
        { status: result.httpStatus }
      );
    }

    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return authErrorResponse(error);
  }
}
