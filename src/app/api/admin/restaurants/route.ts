import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { generateSignedQrPayload } from "@/lib/qr";
import { createAdminClient } from "@/lib/supabase/admin";
import type { RestaurantRow, UserRow } from "@/types/database";

const createRestaurantSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    area: z.string().trim().min(2).max(100),
    address: z.string().trim().min(5).max(300),
    lat: z.number().finite().min(-90).max(90),
    lng: z.number().finite().min(-180).max(180),
    avg_prep_mins: z.number().int().min(5).max(120).optional().default(20),
    is_open: z.boolean().optional().default(true),
    owner_user_id: z.string().uuid().optional(),
    owner_phone: z.string().trim().min(10).max(20).optional(),
  })
  .refine((data) => Boolean(data.owner_user_id || data.owner_phone), {
    message: "Provide either owner_user_id or owner_phone.",
  });

function normalizeIndianPhone(input: string): string {
  const digits = input.replace(/\D/g, "");
  if (digits.length === 10) {
    return `+91${digits}`;
  }
  if (digits.length === 12 && digits.startsWith("91")) {
    return `+${digits}`;
  }
  return input.trim();
}

export async function GET(request: Request) {
  try {
    await requireRole(request, ["admin"]);

    const admin = createAdminClient();
    const { data: restaurants, error: restError } = await admin
      .from("restaurants")
      .select(
        "id, owner_user_id, name, area, address, lat, lng, pg_beneficiary_id, qr_token_version, settlement_mode, payu_child_merchant_key, payout_account_holder, payout_upi_id, payout_bank_last4, payout_ifsc, is_open, avg_prep_mins, created_at"
      )
      .order("created_at", { ascending: false });

    if (restError) {
      return NextResponse.json(
        { error: restError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const list = (restaurants ?? []) as Omit<RestaurantRow, "qr_secret_token">[];

    const { data: menuRows } = await admin
      .from("menu_items")
      .select("restaurant_id");

    const menuCounts = new Map<string, number>();
    for (const row of (menuRows ?? []) as { restaurant_id: string }[]) {
      menuCounts.set(row.restaurant_id, (menuCounts.get(row.restaurant_id) ?? 0) + 1);
    }

    const ownerIds = [...new Set(list.map((r) => r.owner_user_id))];
    const ownerMap = new Map<string, Pick<UserRow, "id" | "phone" | "full_name">>();

    if (ownerIds.length > 0) {
      const { data: owners } = await admin
        .from("users")
        .select("id, phone, full_name")
        .in("id", ownerIds);

      for (const owner of (owners ?? []) as Pick<UserRow, "id" | "phone" | "full_name">[]) {
        ownerMap.set(owner.id, owner);
      }
    }

    return NextResponse.json({
      restaurants: list.map((restaurant) => ({
        ...restaurant,
        menu_item_count: menuCounts.get(restaurant.id) ?? 0,
        owner: ownerMap.get(restaurant.owner_user_id) ?? null,
      })),
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    await requireRole(request, ["admin"]);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body.", code: "INVALID_JSON" },
        { status: 400 }
      );
    }

    const parsed = createRestaurantSchema.safeParse(rawBody);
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

    const admin = createAdminClient();
    let ownerUserId = parsed.data.owner_user_id;

    if (!ownerUserId && parsed.data.owner_phone) {
      const normalizedPhone = normalizeIndianPhone(parsed.data.owner_phone);
      const { data: owner, error: ownerErr } = await admin
        .from("users")
        .select("id")
        .eq("phone", normalizedPhone)
        .maybeSingle();

      if (ownerErr) {
        return NextResponse.json(
          { error: ownerErr.message, code: "DB_ERROR" },
          { status: 500 }
        );
      }

      if (!owner) {
        return NextResponse.json(
          {
            error: `No user found with phone ${normalizedPhone}.`,
            code: "OWNER_NOT_FOUND",
          },
          { status: 404 }
        );
      }

      ownerUserId = (owner as { id: string }).id;
    }

    const id = crypto.randomUUID();
    const qrSecretToken = generateSignedQrPayload(id);
    const pgBeneficiaryId = `ben_vja_${id.replace(/-/g, "").slice(0, 8)}`;

    const { data: created, error: insertError } = await admin
      .from("restaurants")
      .insert({
        id,
        owner_user_id: ownerUserId,
        name: parsed.data.name,
        area: parsed.data.area,
        address: parsed.data.address,
        lat: parsed.data.lat,
        lng: parsed.data.lng,
        qr_secret_token: qrSecretToken,
        qr_token_version: 1,
        settlement_mode: "ledger_manual",
        payu_child_merchant_key: null,
        pg_beneficiary_id: pgBeneficiaryId,
        is_open: parsed.data.is_open,
        avg_prep_mins: parsed.data.avg_prep_mins,
      })
      .select(
        "id, owner_user_id, name, area, address, lat, lng, pg_beneficiary_id, qr_token_version, settlement_mode, payu_child_merchant_key, payout_account_holder, payout_upi_id, payout_bank_last4, payout_ifsc, is_open, avg_prep_mins, created_at"
      )
      .single();

    if (insertError) {
      return NextResponse.json(
        { error: insertError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        restaurant: {
          ...created,
          menu_item_count: 0,
        },
      },
      { status: 201 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
