import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { verifyHandoverAndCompleteOrder } from "@/lib/orders/verify-handover-otp";

const uuidSchema = z.string().uuid();
const completeSchema = z.object({
  delivery_otp: z
    .string()
    .trim()
    .regex(/^\d{4}$/, "Delivery OTP must be exactly 4 digits.")
    .optional(),
  gate_drop_complete: z.boolean().optional(),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const user = await requireRole(request, ["driver"]);

    const { id } = await context.params;
    const validId = uuidSchema.safeParse(id);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid order ID (must be UUID).", code: "INVALID_ID" },
        { status: 400 }
      );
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

    const parsed = completeSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Delivery OTP must be exactly 4 digits.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    return verifyHandoverAndCompleteOrder({
      orderId: validId.data,
      driverId: user.id,
      deliveryOtp: parsed.data.delivery_otp ?? null,
      gateDropComplete: Boolean(parsed.data.gate_drop_complete),
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
