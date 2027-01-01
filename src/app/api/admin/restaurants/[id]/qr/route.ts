import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { generateQrDataUrl } from "@/lib/qr";
import {
  generateRestaurantPickupQrDataUrl,
  generateRestaurantPickupQrToken,
} from "@/lib/restaurant-qr";
import { resolveEffectiveSettlementMode } from "@/lib/settlement-display";
import { createAdminClient } from "@/lib/supabase/admin";

const uuidSchema = z.string().uuid();

interface RouteContext {
  params: Promise<{ id: string }>;
}

async function buildQrResponsePayload(restaurant: {
  id: string;
  name: string;
  area: string;
  qr_secret_token: string;
  qr_token_version?: number | null;
  settlement_mode?: string | null;
  payu_child_merchant_key?: string | null;
  payout_upi_id?: string | null;
  payout_bank_last4?: string | null;
  payout_ifsc?: string | null;
}) {
  const version =
    typeof restaurant.qr_token_version === "number" &&
    restaurant.qr_token_version >= 1
      ? restaurant.qr_token_version
      : 1;
  const pickupToken = generateRestaurantPickupQrToken(restaurant.id, version);
  const [qrDataUrl, pickupQrDataUrl] = await Promise.all([
    generateQrDataUrl(restaurant.qr_secret_token),
    generateRestaurantPickupQrDataUrl(pickupToken),
  ]);

  return {
    restaurant_id: restaurant.id,
    short_id: restaurant.id.replace(/-/g, "").slice(0, 8).toUpperCase(),
    restaurant_name: restaurant.name,
    area: restaurant.area,
    settlement_mode: resolveEffectiveSettlementMode(restaurant),
    has_payu_child_merchant_key: Boolean(
      typeof restaurant.payu_child_merchant_key === "string" &&
        restaurant.payu_child_merchant_key.trim()
    ),
    payout_upi_id: restaurant.payout_upi_id ?? null,
    payout_bank_last4: restaurant.payout_bank_last4 ?? null,
    payout_ifsc: restaurant.payout_ifsc ?? null,
    qr_payload: restaurant.qr_secret_token,
    qr_data_url: qrDataUrl,
    pickup_qr_token: pickupToken,
    pickup_qr_version: version,
    pickup_qr_data_url: pickupQrDataUrl,
  };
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
        "id, name, area, qr_secret_token, qr_token_version, settlement_mode, payu_child_merchant_key, payout_upi_id, payout_bank_last4, payout_ifsc"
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

    return NextResponse.json(await buildQrResponsePayload(restaurant));
  } catch (error) {
    return authErrorResponse(error);
  }
}

/**
 * POST /api/admin/restaurants/:id/qr
 * Rotates ONLY this restaurant's `qr_token_version` so other restaurants'
 * printed stickers remain valid.
 */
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

    const admin = createAdminClient();
    const { data: restaurant, error } = await admin
      .from("restaurants")
      .select(
        "id, name, area, qr_secret_token, qr_token_version, settlement_mode, payu_child_merchant_key, payout_upi_id, payout_bank_last4, payout_ifsc"
      )
      .eq("id", validId.data)
      .maybeSingle();

    if (error || !restaurant) {
      return NextResponse.json(
        { error: error?.message ?? "Restaurant not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    const nextVersion =
      (typeof restaurant.qr_token_version === "number" &&
      restaurant.qr_token_version >= 1
        ? restaurant.qr_token_version
        : 1) + 1;

    const { data: updated, error: updateErr } = await admin
      .from("restaurants")
      .update({ qr_token_version: nextVersion })
      .eq("id", validId.data)
      .select(
        "id, name, area, qr_secret_token, qr_token_version, settlement_mode, payu_child_merchant_key, payout_upi_id, payout_bank_last4, payout_ifsc"
      )
      .single();

    if (updateErr || !updated) {
      return NextResponse.json(
        { error: updateErr?.message ?? "Failed to rotate QR.", code: "DB_ERROR" },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        rotated: true,
        ...(await buildQrResponsePayload(updated)),
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
