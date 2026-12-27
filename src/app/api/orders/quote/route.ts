import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import {
  buildAuthoritativeQuote,
  MAX_ITEM_QTY,
  MAX_QUOTE_ITEMS,
  PricingError,
} from "@/lib/pricing";

// Strictly validates IDs, quantities, and coords.
// Unknown/client-supplied price fields are stripped and never trusted.
const quoteRequestSchema = z.object({
  restaurant_id: z.string().uuid(),
  items: z
    .array(
      z.object({
        menu_item_id: z.string().uuid(),
        qty: z.number().int().min(1).max(MAX_ITEM_QTY),
      })
    )
    .min(1)
    .max(MAX_QUOTE_ITEMS),
  delivery_lat: z.number().finite().min(-90).max(90),
  delivery_lng: z.number().finite().min(-180).max(180),
});

export async function POST(request: Request) {
  try {
    await requireRole(request, ["customer", "admin"]);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body.", code: "INVALID_JSON" },
        { status: 400 }
      );
    }

    const parsed = quoteRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid quote request.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const quote = await buildAuthoritativeQuote({
      restaurantId: parsed.data.restaurant_id,
      items: parsed.data.items,
      deliveryLat: parsed.data.delivery_lat,
      deliveryLng: parsed.data.delivery_lng,
    });

    return NextResponse.json({ quote }, { status: 200 });
  } catch (error) {
    if (error instanceof PricingError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    return authErrorResponse(error);
  }
}
