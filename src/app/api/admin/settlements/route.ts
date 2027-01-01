import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { resolveEffectiveSettlementMode } from "@/lib/settlement-display";
import { createAdminClient } from "@/lib/supabase/admin";

const uuidSchema = z.string().uuid();

export async function GET(request: Request) {
  try {
    await requireRole(request, ["admin"]);
    const admin = createAdminClient();
    const url = new URL(request.url);
    const statusFilter = url.searchParams.get("status")?.trim() || "";
    const restaurantFilter = url.searchParams.get("restaurant_id")?.trim() || "";

    if (restaurantFilter) {
      const validRestId = uuidSchema.safeParse(restaurantFilter);
      if (!validRestId.success) {
        return NextResponse.json(
          { error: "Invalid restaurant_id filter (must be UUID).", code: "INVALID_ID" },
          { status: 400 }
        );
      }
    }

    let query = admin
      .from("order_settlement_splits")
      .select(
        "id, order_id, restaurant_id, driver_id, gross_total_paise, restaurant_amount_paise, driver_delivery_paise, driver_tip_paise, platform_fee_paise, restaurant_status, driver_status, qr_scanned_at, qr_scan_distance_m, qr_proximity_flagged, payu_split_ref, settled_at, settlement_utr, created_at, updated_at"
      )
      .order("updated_at", { ascending: false })
      .limit(200);

    if (statusFilter && statusFilter !== "ALL") {
      query = query.eq("restaurant_status", statusFilter);
    }
    if (restaurantFilter) {
      query = query.eq("restaurant_id", restaurantFilter);
    }

    const { data: rows, error } = await query;
    if (error) {
      return NextResponse.json(
        { error: error.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const splits = rows ?? [];
    const orderIds = [...new Set(splits.map((s) => s.order_id as string))];
    const restIds = [...new Set(splits.map((s) => s.restaurant_id as string))];

    const [ordersRes, restsRes] = await Promise.all([
      orderIds.length > 0
        ? admin
            .from("orders")
            .select("id, order_code, status")
            .in("id", orderIds)
        : Promise.resolve({ data: [] }),
      restIds.length > 0
        ? admin
            .from("restaurants")
            .select(
              "id, name, area, settlement_mode, payout_account_holder, payout_upi_id, payout_bank_last4, payout_ifsc, payu_child_merchant_key"
            )
            .in("id", restIds)
        : Promise.resolve({ data: [] }),
    ]);

    const orderMap = new Map(
      (ordersRes.data ?? []).map((o) => [o.id as string, o])
    );
    const restMap = new Map(
      (restsRes.data ?? []).map((r) => [r.id as string, r])
    );

    return NextResponse.json({
      settlements: splits.map((s) => {
        const ord = orderMap.get(s.order_id as string);
        const rest = restMap.get(s.restaurant_id as string);
        return {
          ...s,
          order_code: ord?.order_code ?? s.order_id,
          order_status: ord?.status ?? null,
          restaurant_name: rest?.name ?? "Restaurant",
          restaurant_area: rest?.area ?? "",
          settlement_mode: resolveEffectiveSettlementMode(rest),
          raw_settlement_mode: rest?.settlement_mode ?? "ledger_manual",
          has_payu_child_merchant_key: Boolean(
            typeof rest?.payu_child_merchant_key === "string" &&
              rest.payu_child_merchant_key.trim()
          ),
          payout_upi_id: rest?.payout_upi_id ?? null,
          payout_bank_last4: rest?.payout_bank_last4 ?? null,
          payout_ifsc: rest?.payout_ifsc ?? null,
          payout_account_holder: rest?.payout_account_holder ?? null,
        };
      }),
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
