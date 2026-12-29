import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireSuperAdmin } from "@/lib/auth";
import {
  getInitialSuperAdminEmail,
  normalizeEmail,
} from "@/lib/partner-access";
import { createAdminClient } from "@/lib/supabase/admin";
import type { AdminInviteRow } from "@/types/database";

const addAdminSchema = z.object({
  email: z.string().trim().email("Please enter a valid email address."),
});

export async function GET(request: Request) {
  try {
    await requireSuperAdmin(request);

    const admin = createAdminClient();
    const [{ data: adminUsers, error: usersErr }, { data: invites, error: invitesErr }] =
      await Promise.all([
        admin
          .from("users")
          .select("id, phone, email, full_name, role, admin_role, is_active, created_at")
          .in("admin_role", ["ADMIN", "SUPER_ADMIN"])
          .eq("is_active", true),
        admin
          .from("admin_invites")
          .select(
            "id, email, admin_role, invited_by, status, accepted_user_id, accepted_at, revoked_at, revoked_by, created_at, updated_at"
          )
          .eq("status", "PENDING")
          .order("created_at", { ascending: false }),
      ]);

    if (usersErr) {
      return NextResponse.json(
        { error: usersErr.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    if (invitesErr) {
      return NextResponse.json(
        { error: invitesErr.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const sortedAdmins = [...(adminUsers ?? [])].sort((a, b) => {
      const aSuper = a.admin_role === "SUPER_ADMIN" ? 1 : 0;
      const bSuper = b.admin_role === "SUPER_ADMIN" ? 1 : 0;
      if (bSuper !== aSuper) return bSuper - aSuper;
      return String(a.created_at ?? "").localeCompare(String(b.created_at ?? ""));
    });

    return NextResponse.json({
      admins: sortedAdmins,
      pending_invites: (invites ?? []) as AdminInviteRow[],
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const superAdmin = await requireSuperAdmin(request);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body.", code: "INVALID_JSON" },
        { status: 400 }
      );
    }

    const parsed = addAdminSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid email address.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const normalizedEmail = normalizeEmail(parsed.data.email);
    if (!normalizedEmail) {
      return NextResponse.json(
        { error: "Invalid email address.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    if (normalizedEmail === getInitialSuperAdminEmail()) {
      return NextResponse.json(
        {
          error: "The Super Admin email is already locked and cannot be modified.",
          code: "SUPER_ADMIN_PROTECTED",
        },
        { status: 400 }
      );
    }

    const admin = createAdminClient();

    // Check if a user already exists matching email or legacy email-in-phone column
    const { data: emailMatch } = await admin
      .from("users")
      .select("id, phone, email, full_name, role, admin_role, is_active, created_at")
      .eq("email", normalizedEmail)
      .maybeSingle();

    let existingUser = emailMatch;
    if (!existingUser) {
      const { data: phoneMatch } = await admin
        .from("users")
        .select("id, phone, email, full_name, role, admin_role, is_active, created_at")
        .eq("phone", normalizedEmail)
        .maybeSingle();
      existingUser = phoneMatch;
    }

    if (existingUser) {
      if (existingUser.admin_role === "SUPER_ADMIN") {
        return NextResponse.json(
          {
            error: "The Super Admin account cannot be modified.",
            code: "SUPER_ADMIN_PROTECTED",
          },
          { status: 400 }
        );
      }

      if (!existingUser.is_active) {
        return NextResponse.json(
          {
            error: "That user account is disabled and cannot be promoted to Admin.",
            code: "ACCOUNT_DISABLED",
          },
          { status: 400 }
        );
      }

      const nowIso = new Date().toISOString();
      const { data: updatedUser, error: updateErr } = await admin
        .from("users")
        .update({
          email: normalizedEmail,
          role: "admin",
          admin_role: "ADMIN",
        })
        .eq("id", existingUser.id as string)
        .select("id, phone, email, full_name, role, admin_role, is_active, created_at")
        .single();

      if (updateErr) {
        return NextResponse.json(
          { error: updateErr.message, code: "DB_ERROR" },
          { status: 500 }
        );
      }

      await admin
        .from("admin_invites")
        .upsert(
          {
            email: normalizedEmail,
            admin_role: "ADMIN",
            invited_by: superAdmin.id,
            status: "ACCEPTED",
            accepted_user_id: existingUser.id as string,
            accepted_at: nowIso,
            revoked_at: null,
            revoked_by: null,
          },
          { onConflict: "email" }
        );

      return NextResponse.json(
        { mode: "PROMOTED_EXISTING", admin: updatedUser },
        { status: 200 }
      );
    }

    // Store pending invite so the user is automatically promoted on first login with verified email
    const { data: invite, error: inviteErr } = await admin
      .from("admin_invites")
      .upsert(
        {
          email: normalizedEmail,
          admin_role: "ADMIN",
          invited_by: superAdmin.id,
          status: "PENDING",
          accepted_user_id: null,
          accepted_at: null,
          revoked_at: null,
          revoked_by: null,
        },
        { onConflict: "email" }
      )
      .select(
        "id, email, admin_role, invited_by, status, accepted_user_id, accepted_at, revoked_at, revoked_by, created_at, updated_at"
      )
      .single();

    if (inviteErr) {
      return NextResponse.json(
        { error: inviteErr.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    return NextResponse.json(
      { mode: "INVITED_PENDING", invite },
      { status: 201 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
