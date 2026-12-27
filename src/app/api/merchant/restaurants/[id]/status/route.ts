import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";

const uuidSchema = z.string().uuid();
const statusSchema = z.object({
  is_open: z.boolean(),
});

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const user = await requireRole(request, ["merchant"]);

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

    const parsed = statusSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid status payload.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: restaurant } = await admin
      .from("restaurants")
      .select("id, owner_user_id")
      .eq("id", validId.data)
      .maybeSingle();

    if (!restaurant) {
      return NextResponse.json(
        { error: "Restaurant not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    if (restaurant.owner_user_id !== user.id) {
      return NextResponse.json(
        { error: "Restaurant does not belong to your account.", code: "FORBIDDEN" },
        { status: 403 }
      );
    }

    const { data: updated, error } = await admin
      .from("restaurants")
      .update({ is_open: parsed.data.is_open })
      .eq("id", validId.data)
      .select("id, name, area, is_open")
      .single();

    if (error) {
      return NextResponse.json(
        { error: error.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    return NextResponse.json({ restaurant: updated });
  } catch (error) {
    return authErrorResponse(error);
  }
}
