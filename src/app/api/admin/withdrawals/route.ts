import { NextResponse } from "next/server";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  sanitizeWithdrawalForUser,
  type RawWithdrawalRow,
} from "@/lib/withdrawals";

export async function GET(request: Request) {
  try {
    await requireRole(request, ["admin"]);
    const admin = createAdminClient();

    const { data: rows, error } = await admin
      .from("withdrawal_requests")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100);

    if (error) {
      return NextResponse.json(
        { error: error.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const rawList = (rows ?? []) as RawWithdrawalRow[];
    const userIds = [...new Set(rawList.map((r) => r.user_id))];
    const orderIds = [
      ...new Set(
        rawList
          .map((r) => r.source_order_id)
          .filter((id): id is string => Boolean(id))
      ),
    ];

    const [usersRes, ordersRes, creditRowsRes] = await Promise.all([
      userIds.length > 0
        ? admin
            .from("users")
            .select("id, full_name, phone, email, role")
            .in("id", userIds)
        : Promise.resolve({ data: [] }),
      orderIds.length > 0
        ? admin
            .from("orders")
            .select("id, order_code, status, cancel_stage, upi_paid_paise, pg_payment_id")
            .in("id", orderIds)
        : Promise.resolve({ data: [] }),
      orderIds.length > 0
        ? admin
            .from("wallet_ledger")
            .select("order_id, created_at")
            .eq("entry_type", "CREDIT")
            .in("order_id", orderIds)
            .order("created_at", { ascending: true })
        : Promise.resolve({ data: [] }),
    ]);

    const creditIssuedMap = new Map<string, string>();
    for (const c of (creditRowsRes.data ?? []) as Array<{
      order_id: string | null;
      created_at: string;
    }>) {
      if (c.order_id && !creditIssuedMap.has(c.order_id)) {
        creditIssuedMap.set(c.order_id, c.created_at);
      }
    }

    const userMap = new Map<
      string,
      { id: string; full_name: string | null; phone: string; email: string | null; role: string }
    >();
    for (const u of (usersRes.data ?? []) as Array<{
      id: string;
      full_name: string | null;
      phone: string;
      email: string | null;
      role: string;
    }>) {
      userMap.set(u.id, u);
    }

    const orderMap = new Map<
      string,
      {
        id: string;
        order_code: string;
        status: string;
        cancel_stage: string | null;
        upi_paid_paise: number;
        pg_payment_id: string | null;
      }
    >();
    for (const o of (ordersRes.data ?? []) as Array<{
      id: string;
      order_code: string;
      status: string;
      cancel_stage: string | null;
      upi_paid_paise: number;
      pg_payment_id: string | null;
    }>) {
      orderMap.set(o.id, o);
    }

    const withdrawals = rawList.map((row) => {
      const sourceOrder = row.source_order_id
        ? orderMap.get(row.source_order_id) ?? null
        : null;
      return {
        ...sanitizeWithdrawalForUser(row),
        credit_issued_at: row.source_order_id
          ? creditIssuedMap.get(row.source_order_id) ?? null
          : null,
        has_payu_payment_id: sourceOrder
          ? Boolean(sourceOrder.pg_payment_id?.trim())
          : true,
        user: userMap.get(row.user_id) ?? null,
        source_order: sourceOrder,
        // Admin modal receives full payout details for manual transfer execution only
        admin_payout_details: {
          upi_id: row.upi_id,
          account_holder_name: row.account_holder_name,
          bank_account_number: row.bank_account_number,
          ifsc_code: row.ifsc_code,
        },
      };
    });

    return NextResponse.json({ withdrawals });
  } catch (error) {
    return authErrorResponse(error);
  }
}
