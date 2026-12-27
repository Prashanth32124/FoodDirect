import { NextResponse } from "next/server";
import { getOrderingHoursStatus } from "@/lib/orders/ordering-hours";
import { createAdminClient } from "@/lib/supabase/admin";

export async function GET() {
  try {
    const admin = createAdminClient();
    const status = await getOrderingHoursStatus(admin);
    return NextResponse.json(status, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "Failed to load ordering hours.",
        code: "SETTINGS_ERROR",
      },
      { status: 500 }
    );
  }
}
