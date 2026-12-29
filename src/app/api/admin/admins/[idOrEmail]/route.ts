import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireSuperAdmin } from "@/lib/auth";
import {
  getInitialSuperAdminEmail,
  normalizeEmail,
} from "@/lib/partner-access";
import { createAdminClient } from "@/lib/supabase/admin";

const uuidSchema = z.string().uuid();

interface RouteContext {
  params: Promise<{ idOrEmail: string }>;
}

export async function DELETE(request: Request, context: RouteContext) {
  try {
    const superAdmin = await requireSuperAdmin(request);

    const { idOrEmail: rawParam } = await context.params;
    const decoded = decodeURIComponent(rawParam).trim();
    if (!decoded) {
      return NextResponse.json(
        { error: "Missing admin identifier.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    const isUuid = uuidSchema.safeParse(decoded).success;
    const normalizedEmail = isUuid ? null : normalizeEmail(decoded);

    if (!isUuid && !normalizedEmail) {
      return NextResponse.json(
        { error: "Invalid admin ID or email.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    const superAdminEmail = getInitialSuperAdminEmail();
    if (
      decoded === superAdmin.id ||
      (normalizedEmail && normalizedEmail === superAdminEmail)
    ) {
      return NextResponse.json(
        {
          error: "The Super Admin account cannot be removed or downgraded.",
          code: "SUPER_ADMIN_PROTECTED",
        },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const nowIso = new Date().toISOString();

    // 1. Check active user accounts first
    let targetUser: {
      id: string;
      email?: string | null;
      phone: string;
      admin_role?: string | null;
      role: string;
    } | null = null;

    if (isUuid) {
      const { data } = await admin
        .from("users")
        .select("id, email, phone, admin_role, role")
        .eq("id", decoded)
        .maybeSingle();
      targetUser = data;
    } else if (normalizedEmail) {
      const { data: byEmail } = await admin
        .from("users")
        .select("id, email, phone, admin_role, role")
        .eq("email", normalizedEmail)
        .maybeSingle();
      targetUser = byEmail;

      if (!targetUser) {
        const { data: byPhone } = await admin
          .from("users")
          .select("id, email, phone, admin_role, role")
          .eq("phone", normalizedEmail)
          .maybeSingle();
        targetUser = byPhone;
      }
    }

    if (targetUser) {
      if (targetUser.admin_role === "SUPER_ADMIN") {
        return NextResponse.json(
          {
            error: "The Super Admin account cannot be removed or downgraded.",
            code: "SUPER_ADMIN_PROTECTED",
          },
          { status: 400 }
        );
      }

      if (targetUser.admin_role === "ADMIN" || targetUser.role === "admin") {
        const { error: downgradeError } = await admin
          .from("users")
          .update({ admin_role: null, role: "customer" })
          .eq("id", targetUser.id);

        if (downgradeError) {
          return NextResponse.json(
            { error: downgradeError.message, code: "DB_ERROR" },
            { status: 500 }
          );
        }

        const revokeEmail = normalizeEmail(targetUser.email) ?? normalizeEmail(targetUser.phone);
        if (revokeEmail) {
          await admin
            .from("admin_invites")
            .update({
              status: "REVOKED",
              revoked_at: nowIso,
              revoked_by: superAdmin.id,
            })
            .eq("email", revokeEmail);
        }

        return NextResponse.json({
          revoked: true,
          kind: "ADMIN_USER",
          user_id: targetUser.id,
        });
      }
    }

    // 2. Otherwise check pending invites (by UUID or email)
    const inviteQuery = admin
      .from("admin_invites")
      .select("id, email, status");

    const { data: invite } = isUuid
      ? await inviteQuery.eq("id", decoded).maybeSingle()
      : await inviteQuery.eq("email", normalizedEmail!).maybeSingle();

    if (invite) {
      if (normalizeEmail(invite.email as string) === superAdminEmail) {
        return NextResponse.json(
          {
            error: "The Super Admin account cannot be removed.",
            code: "SUPER_ADMIN_PROTECTED",
          },
          { status: 400 }
        );
      }

      const { error: revokeErr } = await admin
        .from("admin_invites")
        .update({
          status: "REVOKED",
          revoked_at: nowIso,
          revoked_by: superAdmin.id,
        })
        .eq("id", invite.id as string);

      if (revokeErr) {
        return NextResponse.json(
          { error: revokeErr.message, code: "DB_ERROR" },
          { status: 500 }
        );
      }

      return NextResponse.json({
        revoked: true,
        kind: "PENDING_INVITE",
        invite_id: invite.id,
        email: invite.email,
      });
    }

    return NextResponse.json(
      { error: "Admin or pending invite not found.", code: "NOT_FOUND" },
      { status: 404 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
