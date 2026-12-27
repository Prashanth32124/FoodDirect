import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { generateQrDataUrl } from "@/lib/qr";
import { createAdminClient } from "@/lib/supabase/admin";

const uuidSchema = z.string().uuid();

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
    const { data: restaurant, error } = await admin
      .from("restaurants")
      .select("id, name, area, qr_secret_token")
      .eq("id", validId.data)
      .maybeSingle();

    if (error) {
      return NextResponse.json(
        { error: error.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    if (!restaurant) {
      return NextResponse.json(
        { error: "Restaurant not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    const qrDataUrl = await generateQrDataUrl(restaurant.qr_secret_token as string);

    return NextResponse.json({
      restaurant_id: restaurant.id,
      restaurant_name: restaurant.name,
      area: restaurant.area,
      qr_payload: restaurant.qr_secret_token,
      qr_data_url: qrDataUrl,
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
