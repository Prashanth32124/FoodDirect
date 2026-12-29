import "server-only";

import { NextResponse } from "next/server";
import { z } from "zod";
import {
  authErrorResponse,
  getAuthenticatedUser,
  isSupabaseAdminConfigured,
} from "@/lib/auth";
import { DEV_SESSION_COOKIE } from "@/lib/dev-session";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient as createServerSupabaseClient } from "@/lib/supabase/server";

export const deleteAccountSchema = z
  .object({
    confirm: z.literal(true),
  })
  .strict();

export const ACTIVE_ORDER_STATUSES = [
  "CREATED",
  "PAID_ESCROW",
  "CONFIRMED",
  "DRIVER_ASSIGNED",
  "DRIVER_AT_RESTAURANT",
  "QR_SCANNED_PAID",
  "OUT_FOR_DELIVERY",
] as const;

export const ACCOUNT_DELETION_SUMMARY = {
  deleted_data: [
    "Authentication credentials (Google / Supabase Auth login)",
    "Display name, verified phone number, and phone verification challenges",
    "Push notification tokens and live driver GPS coordinates",
  ],
  retained_data: [
    "Anonymized order history, Section 9(5) GST tax invoices, refund tickets, and double-entry wallet ledger records retained solely for statutory tax, accounting, and legal compliance",
  ],
  timeline:
    "Profile, authentication, and contact PII are deleted immediately. Statutory financial and order records remain anonymized as required by applicable Indian tax law.",
} as const;

export async function handleAccountDeletion(
  request: Request
): Promise<NextResponse> {
  try {
    const user = await getAuthenticatedUser(request);

    if (!user) {
      return NextResponse.json(
        { error: "Authentication required.", code: "UNAUTHENTICATED" },
        { status: 401 }
      );
    }

    if (!user.is_active) {
      return NextResponse.json(
        {
          error: "Your account has been disabled. Contact Food Direct support.",
          code: "ACCOUNT_DISABLED",
        },
        { status: 403 }
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        {
          error:
            "Explicit confirmation ({ confirm: true }) is required to delete your account.",
          code: "VALIDATION_ERROR",
        },
        { status: 400 }
      );
    }

    const parsed = deleteAccountSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            "Explicit confirmation ({ confirm: true }) is required to delete your account.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    if (user.admin_role === "SUPER_ADMIN") {
      return NextResponse.json(
        {
          error: "The Super Admin account is protected and cannot be deleted.",
          code: "SUPER_ADMIN_PROTECTED",
        },
        { status: 400 }
      );
    }

    if (isSupabaseAdminConfigured()) {
      const admin = createAdminClient();

      // 1. Block deletion if an order is actively in progress for this customer or driver
      const { data: activeOrders, error: activeOrderError } = await admin
        .from("orders")
        .select("id, order_code, status")
        .or(`customer_id.eq.${user.id},driver_id.eq.${user.id}`)
        .in("status", [...ACTIVE_ORDER_STATUSES])
        .limit(1);

      if (activeOrderError) {
        return NextResponse.json(
          { error: activeOrderError.message, code: "DB_ERROR" },
          { status: 500 }
        );
      }

      if (Array.isArray(activeOrders) && activeOrders.length > 0) {
        return NextResponse.json(
          {
            error:
              "Complete or cancel your active order before deleting your account.",
            code: "ACTIVE_ORDER_EXISTS",
          },
          { status: 409 }
        );
      }

      // 2. Block deletion while escrow funds are actively held
      const { data: walletRow } = await admin
        .from("wallet_accounts")
        .select("held_balance_paise")
        .eq("user_id", user.id)
        .maybeSingle();

      if (
        walletRow &&
        typeof walletRow.held_balance_paise === "number" &&
        walletRow.held_balance_paise > 0
      ) {
        return NextResponse.json(
          {
            error:
              "Wait for held wallet credits to settle or release before deleting your account.",
            code: "ACTIVE_WALLET_HOLD",
          },
          { status: 409 }
        );
      }

      // 3. Anonymize public.users PII while keeping FK integrity for legal/tax/order records
      const { error: updateUserError } = await admin
        .from("users")
        .update({
          phone: `deleted:${user.id}`,
          full_name: "Deleted User",
          is_active: false,
          phone_verified: false,
          phone_verified_at: null,
        })
        .eq("id", user.id);

      if (updateUserError) {
        return NextResponse.json(
          { error: updateUserError.message, code: "DB_ERROR" },
          { status: 500 }
        );
      }

      // 4. Best-effort cleanup of ephemeral PII tables
      await Promise.allSettled([
        admin
          .from("phone_verification_challenges")
          .delete()
          .eq("user_id", user.id),
        admin.from("user_push_tokens").delete().eq("user_id", user.id),
        admin
          .from("driver_profiles")
          .update({
            is_online: false,
            current_lat: null,
            current_lng: null,
            current_heading: null,
          })
          .eq("user_id", user.id),
      ]);

      // 5. Delete Supabase Auth login credentials
      if (
        user.source === "supabase" &&
        typeof admin.auth?.admin?.deleteUser === "function"
      ) {
        try {
          const { error: authDelError } = await admin.auth.admin.deleteUser(
            user.id
          );
          if (authDelError) {
            console.warn("[account-deletion] auth_delete_warning", {
              user_id_prefix: user.id.slice(0, 8),
              message: authDelError.message,
            });
          }
        } catch (authErr) {
          console.warn("[account-deletion] auth_delete_exception", {
            user_id_prefix: user.id.slice(0, 8),
            message:
              authErr instanceof Error ? authErr.message : String(authErr),
          });
        }
      }
    }

    // 6. Best-effort SSR cookie sign-out + clear local dev session cookie
    if (
      process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    ) {
      try {
        const supabase = await createServerSupabaseClient();
        await supabase.auth.signOut();
      } catch {
        // Ignore signOut failures when called via Bearer token
      }
    }

    const response = NextResponse.json(
      {
        deleted: true,
        ...ACCOUNT_DELETION_SUMMARY,
      },
      { status: 200 }
    );
    response.cookies.set(DEV_SESSION_COOKIE, "", {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 0,
    });
    return response;
  } catch (error) {
    return authErrorResponse(error);
  }
}
