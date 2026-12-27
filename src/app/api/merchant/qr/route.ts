import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { generateQrDataUrl } from "@/lib/qr";
import { createAdminClient } from "@/lib/supabase/admin";

const uuidSchema = z.string().uuid();

interface MerchantRestaurantRow {
  id: string;
  name: string;
  area: string;
  address: string;
  is_open: boolean;
  avg_prep_mins: number;
  qr_secret_token: string;
}

export async function GET(request: Request) {
  try {
    const user = await requireRole(request, ["merchant"]);

    const url = new URL(request.url);
    const requestedRestaurantId =
      url.searchParams.get("restaurant_id") ??
      url.searchParams.get("restaurantId");
    if (requestedRestaurantId !== null) {
      const validId = uuidSchema.safeParse(requestedRestaurantId);
      if (!validId.success) {
        return NextResponse.json(
          { error: "Invalid restaurant_id query parameter.", code: "INVALID_ID" },
          { status: 400 }
        );
      }
    }

    const admin = createAdminClient();
    const { data, error } = await admin
      .from("restaurants")
      .select("id, name, area, address, is_open, avg_prep_mins, qr_secret_token")
      .eq("owner_user_id", user.id)
      .order("created_at", { ascending: true });

    if (error) {
      return NextResponse.json(
        { error: error.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const ownedRestaurants = (data ?? []) as MerchantRestaurantRow[];
    if (ownedRestaurants.length === 0) {
      return NextResponse.json(
        {
          error: "No restaurant is linked to this merchant account.",
          code: "RESTAURANT_NOT_FOUND",
        },
        { status: 404 }
      );
    }

    const selected = requestedRestaurantId
      ? ownedRestaurants.find((r) => r.id === requestedRestaurantId)
      : ownedRestaurants[0];

    if (!selected) {
      // Distinguish cross-merchant access attempt (403) from missing ID (404)
      const { data: otherRestaurant } = await admin
        .from("restaurants")
        .select("id, owner_user_id")
        .eq("id", requestedRestaurantId!)
        .maybeSingle();

      if (otherRestaurant && otherRestaurant.owner_user_id !== user.id) {
        return NextResponse.json(
          {
            error: "Restaurant does not belong to your account.",
            code: "FORBIDDEN",
          },
          { status: 403 }
        );
      }

      return NextResponse.json(
        {
          error: "Requested restaurant was not found for this merchant.",
          code: "RESTAURANT_NOT_FOUND",
        },
        { status: 404 }
      );
    }

    const qrDataUrl = await generateQrDataUrl(selected.qr_secret_token);

    return NextResponse.json({
      restaurant_id: selected.id,
      restaurant_name: selected.name,
      area: selected.area,
      address: selected.address,
      is_open: selected.is_open,
      avg_prep_mins: selected.avg_prep_mins,
      qr_payload: selected.qr_secret_token,
      qr_data_url: qrDataUrl,
      restaurants: ownedRestaurants.map((r) => ({
        id: r.id,
        name: r.name,
        area: r.area,
        is_open: r.is_open,
      })),
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
