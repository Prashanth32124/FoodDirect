import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { assertPositiveInt } from "@/lib/money";
import { createAdminClient } from "@/lib/supabase/admin";

const uuidSchema = z.string().uuid();

const createMenuItemSchema = z.object({
  name: z.string().trim().min(2).max(120),
  category: z.string().trim().min(2).max(80),
  is_veg: z.boolean().optional().default(true),
  dine_in_price_paise: z.number(),
  is_available: z.boolean().optional().default(true),
  menu_proof_photo_url: z.string().trim().url().nullable().optional(),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(request: Request, context: RouteContext) {
  try {
    await requireRole(request, ["admin"]);

    const { id } = await context.params;
    const validId = uuidSchema.safeParse(id);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid restaurant ID (must be UUID).", code: "INVALID_ID" },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: restaurant } = await admin
      .from("restaurants")
      .select("id")
      .eq("id", validId.data)
      .maybeSingle();

    if (!restaurant) {
      return NextResponse.json(
        { error: "Restaurant not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    const { data: items, error } = await admin
      .from("menu_items")
      .select(
        "id, restaurant_id, name, category, is_veg, dine_in_price_paise, is_available, menu_proof_photo_url, created_at"
      )
      .eq("restaurant_id", validId.data)
      .order("category", { ascending: true })
      .order("name", { ascending: true });

    if (error) {
      return NextResponse.json(
        { error: error.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    return NextResponse.json({ items: items ?? [] });
  } catch (error) {
    return authErrorResponse(error);
  }
}

export async function POST(request: Request, context: RouteContext) {
  try {
    await requireRole(request, ["admin"]);

    const { id } = await context.params;
    const validId = uuidSchema.safeParse(id);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid restaurant ID (must be UUID).", code: "INVALID_ID" },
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

    const parsed = createMenuItemSchema.safeParse(rawBody);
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

    const admin = createAdminClient();
    const { data: restaurant } = await admin
      .from("restaurants")
      .select("id")
      .eq("id", validId.data)
      .maybeSingle();

    if (!restaurant) {
      return NextResponse.json(
        { error: "Restaurant not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    const { data: item, error } = await admin
      .from("menu_items")
      .insert({
        restaurant_id: validId.data,
        name: parsed.data.name,
        category: parsed.data.category,
        is_veg: parsed.data.is_veg,
        dine_in_price_paise: parsed.data.dine_in_price_paise,
        is_available: parsed.data.is_available,
        menu_proof_photo_url: parsed.data.menu_proof_photo_url ?? null,
      })
      .select(
        "id, restaurant_id, name, category, is_veg, dine_in_price_paise, is_available, menu_proof_photo_url, created_at"
      )
      .single();

    if (error) {
      return NextResponse.json(
        { error: error.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    return NextResponse.json({ item }, { status: 201 });
  } catch (error) {
    return authErrorResponse(error);
  }
}
