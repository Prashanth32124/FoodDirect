import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { generateQrNonce, generateSignedQrPayload } from "@/lib/qr";
import { openingHoursIstSchema } from "@/lib/restaurant-hours";
import { createAdminClient } from "@/lib/supabase/admin";

const uuidSchema = z.string().uuid();

const updateRestaurantSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  area: z.string().trim().min(2).max(100).optional(),
  address: z.string().trim().min(5).max(300).optional(),
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
  is_open: z.boolean().optional(),
  opening_hours_ist: openingHoursIstSchema.nullable().optional(),
  avg_prep_mins: z.number().int().min(5).max(120).optional(),
  pg_beneficiary_id: z.string().trim().min(2).max(100).nullable().optional(),
  payu_child_merchant_key: z.string().trim().max(120).nullable().optional(),
  payout_account_holder: z.string().trim().max(120).nullable().optional(),
  payout_upi_id: z.string().trim().max(120).nullable().optional(),
  payout_bank_account: z
    .string()
    .trim()
    .regex(/^\d{9,18}$/, "Bank account number must be 9 to 18 digits.")
    .nullable()
    .optional(),
  payout_ifsc: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{4}0[A-Za-z0-9]{6}$/, "Enter a valid 11-character Indian IFSC code.")
    .nullable()
    .optional(),
  settlement_mode: z.enum(["ledger_manual", "payu_split"]).optional(),
  regenerate_qr: z.boolean().optional(),
  rotate_pickup_qr: z.boolean().optional(),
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
    const { data: restaurant, error } = await admin
      .from("restaurants")
      .select(
        "id, owner_user_id, name, area, address, lat, lng, pg_beneficiary_id, qr_token_version, payu_child_merchant_key, payout_account_holder, payout_upi_id, payout_bank_last4, payout_ifsc, settlement_mode, is_open, opening_hours_ist, avg_prep_mins, created_at"
      )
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

    const { count } = await admin
      .from("menu_items")
      .select("id", { count: "exact", head: true })
      .eq("restaurant_id", validId.data);

    return NextResponse.json({
      restaurant: {
        ...restaurant,
        menu_item_count: count ?? 0,
      },
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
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

    const parsed = updateRestaurantSchema.safeParse(rawBody);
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
    if (parsed.data.area !== undefined) updates.area = parsed.data.area;
    if (parsed.data.address !== undefined) updates.address = parsed.data.address;
    if (parsed.data.lat !== undefined) updates.lat = parsed.data.lat;
    if (parsed.data.lng !== undefined) updates.lng = parsed.data.lng;
    if (parsed.data.is_open !== undefined) updates.is_open = parsed.data.is_open;
    if (parsed.data.opening_hours_ist !== undefined) {
      updates.opening_hours_ist = parsed.data.opening_hours_ist;
    }
    if (parsed.data.avg_prep_mins !== undefined) {
      updates.avg_prep_mins = parsed.data.avg_prep_mins;
    }
    if (parsed.data.pg_beneficiary_id !== undefined) {
      updates.pg_beneficiary_id = parsed.data.pg_beneficiary_id;
    }
    if (parsed.data.payu_child_merchant_key !== undefined) {
      updates.payu_child_merchant_key =
        parsed.data.payu_child_merchant_key?.trim() || null;
    }
    if (parsed.data.payout_account_holder !== undefined) {
      updates.payout_account_holder =
        parsed.data.payout_account_holder?.trim() || null;
    }
    if (parsed.data.payout_upi_id !== undefined) {
      updates.payout_upi_id = parsed.data.payout_upi_id?.trim() || null;
    }
    if (parsed.data.payout_ifsc !== undefined) {
      updates.payout_ifsc = parsed.data.payout_ifsc
        ? parsed.data.payout_ifsc.trim().toUpperCase()
        : null;
    }
    if (parsed.data.settlement_mode !== undefined) {
      updates.settlement_mode = parsed.data.settlement_mode;
    }
    if (parsed.data.payout_bank_account !== undefined) {
      updates.payout_bank_last4 = parsed.data.payout_bank_account
        ? parsed.data.payout_bank_account.slice(-4)
        : null;
    }
    if (parsed.data.regenerate_qr) {
      updates.qr_secret_token = generateSignedQrPayload(
        validId.data,
        generateQrNonce()
      );
    }

    const admin = createAdminClient();
    if (parsed.data.rotate_pickup_qr) {
      const { data: curr } = await admin
        .from("restaurants")
        .select("qr_token_version")
        .eq("id", validId.data)
        .maybeSingle();
      const nextVer =
        (typeof curr?.qr_token_version === "number" ? curr.qr_token_version : 1) +
        1;
      updates.qr_token_version = nextVer;
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json(
        { error: "No update fields provided.", code: "EMPTY_UPDATE" },
        { status: 400 }
      );
    }

    if (parsed.data.payout_bank_account !== undefined) {
      await admin.from("restaurant_payout_accounts").upsert(
        {
          restaurant_id: validId.data,
          bank_account_number: parsed.data.payout_bank_account || null,
        },
        { onConflict: "restaurant_id" }
      );
    }

    const { data: updated, error } = await admin
      .from("restaurants")
      .update(updates)
      .eq("id", validId.data)
      .select(
        "id, owner_user_id, name, area, address, lat, lng, pg_beneficiary_id, qr_token_version, payu_child_merchant_key, payout_account_holder, payout_upi_id, payout_bank_last4, payout_ifsc, settlement_mode, is_open, opening_hours_ist, avg_prep_mins, created_at"
      )
      .maybeSingle();

    if (error) {
      return NextResponse.json(
        { error: error.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    if (!updated) {
      return NextResponse.json(
        { error: "Restaurant not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    return NextResponse.json({
      restaurant: updated,
      qr_regenerated: Boolean(parsed.data.regenerate_qr),
      pickup_qr_rotated: Boolean(parsed.data.rotate_pickup_qr),
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
