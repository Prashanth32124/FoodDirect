import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";

const uuidSchema = z.string().uuid();
const patchBodySchema = z.object({
  is_available: z.boolean(),
});

interface RouteContext {
  params: Promise<{ itemId: string }>;
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const user = await requireRole(request, ["merchant"]);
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
        { error: "Invalid JSON body.", code: "INVALID_BODY" },
        { status: 400 }
      );
    }

    const parsedBody = patchBodySchema.safeParse(rawBody);
    if (!parsedBody.success) {
      return NextResponse.json(
        { error: "Provide boolean is_available.", code: "INVALID_BODY" },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: item, error: itemError } = await admin
      .from("menu_items")
      .select(
        "id, restaurant_id, name, category, is_veg, dine_in_price_paise, is_available"
      )
      .eq("id", validId.data)
      .maybeSingle();

    if (itemError) {
      return NextResponse.json(
        { error: itemError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    if (!item) {
      return NextResponse.json(
        { error: "Menu item not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    const { data: restaurant, error: restError } = await admin
      .from("restaurants")
      .select("id, owner_user_id")
      .eq("id", item.restaurant_id)
      .maybeSingle();

    if (restError) {
      return NextResponse.json(
        { error: restError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    if (!restaurant || restaurant.owner_user_id !== user.id) {
      return NextResponse.json(
        {
          error: "Menu item does not belong to your restaurant.",
          code: "FORBIDDEN",
        },
        { status: 403 }
      );
    }

    const { data: updated, error: updateError } = await admin
      .from("menu_items")
      .update({ is_available: parsedBody.data.is_available })
      .eq("id", validId.data)
      .select(
        "id, restaurant_id, name, category, is_veg, dine_in_price_paise, is_available"
      )
      .single();

    if (updateError) {
      return NextResponse.json(
        { error: updateError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    return NextResponse.json({ item: updated });
  } catch (error) {
    return authErrorResponse(error);
  }
}
