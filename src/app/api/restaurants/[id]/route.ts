import { NextResponse } from "next/server";
import { z } from "zod";
import { computeGst5Paise, computeGstInclusivePaise } from "@/lib/gst";
import { getOrderingHoursStatus } from "@/lib/orders/ordering-hours";
import {
  evaluateRestaurantHoursIst,
  type RestaurantOpeningHoursIst,
} from "@/lib/restaurant-hours";
import { createAdminClient } from "@/lib/supabase/admin";

const uuidSchema = z.string().uuid();

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  const validId = uuidSchema.safeParse(id);
  if (!validId.success) {
    return NextResponse.json(
      { error: "Invalid restaurant ID (must be UUID).", code: "INVALID_ID" },
      { status: 400 }
    );
  }

  const admin = createAdminClient();

  // Safe public columns ONLY (no qr_secret_token or pg_beneficiary_id)
  const [{ data: restaurant, error: restError }, globalHours] =
    await Promise.all([
      admin
        .from("restaurants")
        .select(
          "id, name, area, address, lat, lng, is_open, opening_hours_ist, avg_prep_mins, created_at"
        )
        .eq("id", validId.data)
        .maybeSingle(),
      getOrderingHoursStatus(admin),
    ]);

  if (restError) {
    return NextResponse.json(
      { error: restError.message, code: "DB_ERROR" },
      { status: 500 }
    );
  }

  if (!restaurant) {
    return NextResponse.json(
      { error: "Restaurant not found.", code: "NOT_FOUND" },
      { status: 404 }
    );
  }

  const { data: menuItems, error: menuError } = await admin
    .from("menu_items")
    .select(
      "id, restaurant_id, name, category, is_veg, dine_in_price_paise, is_available, menu_proof_photo_url"
    )
    .eq("restaurant_id", validId.data)
    .order("category", { ascending: true })
    .order("name", { ascending: true });

  if (menuError) {
    return NextResponse.json(
      { error: menuError.message, code: "DB_ERROR" },
      { status: 500 }
    );
  }

  const enrichedItems = ((menuItems ?? []) as Array<{
    id: string;
    restaurant_id: string;
    name: string;
    category: string;
    is_veg: boolean;
    dine_in_price_paise: number;
    is_available: boolean;
    menu_proof_photo_url: string | null;
  }>).map((item) => {
    const basePricePaise = item.dine_in_price_paise;
    const gstPaise = computeGst5Paise(basePricePaise);
    return {
      ...item,
      base_price_paise: basePricePaise,
      gst_paise: gstPaise,
      display_price_paise: computeGstInclusivePaise(basePricePaise),
    };
  });

  const restRow = restaurant as {
    id: string;
    name: string;
    area: string;
    address: string;
    lat: number;
    lng: number;
    is_open: boolean;
    opening_hours_ist?: RestaurantOpeningHoursIst | null;
    avg_prep_mins: number;
    created_at: string;
  };
  const hours = evaluateRestaurantHoursIst(restRow, globalHours);

  return NextResponse.json({
    restaurant: {
      ...restRow,
      is_open: hours.isOpen,
      opening_hours_ist: restRow.opening_hours_ist ?? null,
      today_hours_label: hours.todayHoursLabel,
      next_open_label: hours.nextOpenLabel,
      verified_dine_in: true,
    },
    menu_items: enrichedItems,
  });
}
