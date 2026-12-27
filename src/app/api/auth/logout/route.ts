import { NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth";
import { DEV_SESSION_COOKIE } from "@/lib/dev-session";
import { findActiveDriverOrder } from "@/lib/orders/driver-arrival";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient as createServerSupabaseClient } from "@/lib/supabase/server";

export async function POST(request: Request) {
  // Block explicit driver logout while an assigned non-terminal order is active.
  // Forced token expiry (401), refresh, and non-driver roles are never blocked.
  const user = await getAuthenticatedUser(request).catch(() => null);
  if (user && user.role === "driver") {
    try {
      const activeOrder = await findActiveDriverOrder(
        createAdminClient(),
        user.id
      );
      if (activeOrder) {
        return NextResponse.json(
          {
            error: "Complete your active delivery before logging out.",
            code: "ACTIVE_ORDER_LOGOUT_BLOCKED",
            active_order_id: activeOrder.id,
            active_order_code: activeOrder.order_code,
          },
          { status: 409 }
        );
      }
    } catch (err) {
      return NextResponse.json(
        {
          error:
            err instanceof Error
              ? err.message
              : "Could not verify active deliveries before logout.",
          code: "DB_ERROR",
        },
        { status: 500 }
      );
    }
  }

  if (
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  ) {
    try {
      const supabase = await createServerSupabaseClient();
      await supabase.auth.signOut();
    } catch {
      // Ignore Supabase signOut errors when no active cookie session exists
    }
  }

  const response = NextResponse.json({ ok: true }, { status: 200 });
  response.cookies.set(DEV_SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });

  return response;
}
