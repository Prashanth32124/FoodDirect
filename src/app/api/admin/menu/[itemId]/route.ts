import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { assertPositiveInt } from "@/lib/money";
import { createAdminClient } from "@/lib/supabase/admin";

const uuidSchema = z.string().uuid();

const updateMenuItemSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  category: z.string().trim().min(2).max(80).optional(),
  is_veg: z.boolean().optional(),
  dine_in_price_paise: z.number().optional(),
  is_available: z.boolean().optional(),
  menu_proof_photo_url: z.string().trim().url().nullable().optional(),
});

interface RouteContext {
  params: Promise<{ itemId: string }>;
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    await requireRole(request, ["admin"]);

    const { itemId } = await context.params;
    const validId = uuidSchema.safeParse(itemId);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid menu item ID (must be UUID).", code: "INVALID_ID" },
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

    const parsed = updateMenuItemSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Validation failed.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const updates: Record<string, unknown> = {};
    if (parsed.data.name !== undefined) updates.name = parsed.data.name;
    if (parsed.data.category !== undefined) updates.category = parsed.data.category;
    if (parsed.data.is_veg !== undefined) updates.is_veg = parsed.data.is_veg;
    if (parsed.data.is_available !== undefined) {
      updates.is_available = parsed.data.is_available;
    }
    if (parsed.data.menu_proof_photo_url !== undefined) {
      updates.menu_proof_photo_url = parsed.data.menu_proof_photo_url;
    }
    if (parsed.data.dine_in_price_paise !== undefined) {
      try {
        assertPositiveInt(parsed.data.dine_in_price_paise, "dine_in_price_paise");
      } catch (err) {
        return NextResponse.json(
          {
            error:
              err instanceof Error
                ? err.message
                : "dine_in_price_paise must be a positive integer.",
            code: "INVALID_PRICE",
          },
          { status: 400 }
        );
      }
      updates.dine_in_price_paise = parsed.data.dine_in_price_paise;
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json(
        { error: "No update fields provided.", code: "EMPTY_UPDATE" },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: item, error } = await admin
      .from("menu_items")
      .update(updates)
      .eq("id", validId.data)
      .select(
        "id, restaurant_id, name, category, is_veg, dine_in_price_paise, is_available, menu_proof_photo_url, created_at"
      )
      .maybeSingle();

    if (error) {
      return NextResponse.json(
        { error: error.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    if (!item) {
      return NextResponse.json(
        { error: "Menu item not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    return NextResponse.json({ item });
  } catch (error) {
    return authErrorResponse(error);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  try {
    await requireRole(request, ["admin"]);

    const { itemId } = await context.params;
    const validId = uuidSchema.safeParse(itemId);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid menu item ID (must be UUID).", code: "INVALID_ID" },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: deleted, error } = await admin
      .from("menu_items")
      .delete()
      .eq("id", validId.data)
      .select("id")
      .maybeSingle();

    if (error) {
      return NextResponse.json(
        { error: error.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    if (!deleted) {
      return NextResponse.json(
        { error: "Menu item not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    return NextResponse.json({ deleted: true, id: validId.data });
  } catch (error) {
    return authErrorResponse(error);
  }
}
