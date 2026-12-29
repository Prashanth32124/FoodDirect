import { NextResponse } from "next/server";
import { z } from "zod";
import { verifyPinMatchesAddress } from "@/lib/address-verification";
import { authErrorResponse, requireRole } from "@/lib/auth";
import {
  isNullIsland,
  validateStructuredDeliveryAddress,
} from "@/lib/delivery-address";
import {
  buildAuthoritativeQuote,
  MAX_ITEM_QTY,
  MAX_QUOTE_ITEMS,
  PricingError,
} from "@/lib/pricing";

// Strictly validates IDs, quantities, and coords.
// Unknown/client-supplied price fields are stripped and never trusted.
const quoteRequestSchema = z
  .object({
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
  })
  .superRefine((data, ctx) => {
    if (isNullIsland(data.delivery_lat, data.delivery_lng)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["delivery_lat"],
        message: "Please pin your real delivery location on the map (cannot be 0, 0).",
      });
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["delivery_lng"],
        message: "Please pin your real delivery location on the map (cannot be 0, 0).",
      });
    }
  });

const ADDRESS_FIELD_KEYS = [
  "house_flat_no",
  "building_street",
  "landmark",
  "area_locality",
  "city",
  "pincode",
  "delivery_address",
  "location_source",
  "delivery_accuracy_m",
] as const;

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
      const fieldErrors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] ? String(issue.path[0]) : "request";
        if (!fieldErrors[key]) fieldErrors[key] = issue.message;
      }
      return NextResponse.json(
        {
          error: Object.values(fieldErrors)[0] ?? "Invalid quote request.",
          code: "VALIDATION_ERROR",
          field_errors: fieldErrors,
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const bodyRecord =
      rawBody && typeof rawBody === "object"
        ? (rawBody as Record<string, unknown>)
        : {};
    const hasAnyAddressField = ADDRESS_FIELD_KEYS.some(
      (k) => bodyRecord[k] !== undefined
    );

    let addressVerification = null;
    if (hasAnyAddressField) {
      const validation = validateStructuredDeliveryAddress(bodyRecord);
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

      addressVerification = await verifyPinMatchesAddress(validation.data);
      if (addressVerification.match_status === "MISMATCH_BLOCKED") {
        return NextResponse.json(
          {
            error: addressVerification.message,
            code: addressVerification.code ?? "PIN_ADDRESS_MISMATCH",
            field_errors: addressVerification.field_errors,
            verification: addressVerification,
          },
          { status: 400 }
        );
      }
    }

    const quote = await buildAuthoritativeQuote({
      restaurantId: parsed.data.restaurant_id,
      items: parsed.data.items,
      deliveryLat: parsed.data.delivery_lat,
      deliveryLng: parsed.data.delivery_lng,
    });

    return NextResponse.json(
      {
        quote,
        ...(addressVerification ? { address_verification: addressVerification } : {}),
      },
      { status: 200 }
    );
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
