import { NextResponse } from "next/server";
import { z } from "zod";
import { handleAccountDeletion } from "@/lib/account-deletion";
import {
  authErrorResponse,
  getAuthenticatedUser,
  getWalletSummaryForUser,
  isSupabaseAdminConfigured,
} from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";

const IMMUTABLE_PHONE_FIELDS = new Set([
  "phone",
  "phone_number",
  "phoneNumber",
  "phone_verified",
  "phone_verified_at",
  "verified",
]);

const FORBIDDEN_PROFILE_FIELDS = new Set([
  "id",
  "role",
  "is_active",
  "email",
  "created_at",
  "driver_status",
  "driver_rejection_reason",
  "driver_submitted_at",
  "driver_reviewed_at",
  "driver_reviewed_by",
  "driver_documents_json",
  "merchant_status",
  "merchant_rejection_reason",
  "merchant_submitted_at",
  "merchant_reviewed_at",
  "merchant_reviewed_by",
  "merchant_documents_json",
  "admin_role",
  "can_use_customer",
  "status",
  "rejection_reason",
  "submitted_at",
  "reviewed_at",
  "reviewed_by",
]);

const updateProfileSchema = z
  .object({
    full_name: z
      .string()
      .trim()
      .min(2, "Please enter at least 2 characters for your name.")
      .max(80, "Name must be 80 characters or fewer."),
  })
  .strict();

export async function GET(request: Request) {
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

    const wallet = await getWalletSummaryForUser(user.id);

    return NextResponse.json(
      {
        user,
        wallet,
        can_use_customer: true,
        driver_status: user.driver_status,
        driver_rejection_reason: user.driver_rejection_reason,
        merchant_status: user.merchant_status,
        merchant_rejection_reason: user.merchant_rejection_reason,
        admin_role: user.admin_role,
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}

export async function PATCH(request: Request) {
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
        { error: "Invalid JSON request body.", code: "INVALID_JSON" },
        { status: 400 }
      );
    }

    if (rawBody === null || typeof rawBody !== "object" || Array.isArray(rawBody)) {
      return NextResponse.json(
        { error: "Invalid request body.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    const bodyKeys = Object.keys(rawBody as Record<string, unknown>);
    if (bodyKeys.some((key) => IMMUTABLE_PHONE_FIELDS.has(key))) {
      return NextResponse.json(
        {
          error: "Verified phone number and verification status cannot be changed.",
          code: "PHONE_IMMUTABLE",
        },
        { status: 400 }
      );
    }

    if (bodyKeys.some((key) => FORBIDDEN_PROFILE_FIELDS.has(key))) {
      return NextResponse.json(
        {
          error: "Only your display name can be updated.",
          code: "FORBIDDEN_FIELD",
        },
        { status: 400 }
      );
    }

    const parsed = updateProfileSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid full_name.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    let updatedFullName = parsed.data.full_name;
    let preservedPhone = user.phone;
    let preservedPhoneVerified = user.phone_verified;
    let preservedPhoneVerifiedAt = user.phone_verified_at;

    if (isSupabaseAdminConfigured()) {
      const admin = createAdminClient();
      const { data, error } = await admin
        .from("users")
        .update({ full_name: parsed.data.full_name })
        .eq("id", user.id)
        .select("id, phone, full_name, role, is_active, phone_verified, phone_verified_at")
        .single();

      if (error) {
        return NextResponse.json(
          { error: error.message, code: "DB_ERROR" },
          { status: 500 }
        );
      }
      if (data) {
        if (typeof data.full_name === "string") {
          updatedFullName = data.full_name;
        }
        if (typeof data.phone === "string") {
          preservedPhone = data.phone;
        }
        if (typeof data.phone_verified === "boolean") {
          preservedPhoneVerified = data.phone_verified;
        }
        if (data.phone_verified_at === null || typeof data.phone_verified_at === "string") {
          preservedPhoneVerifiedAt = data.phone_verified_at;
        }
      }

      if (user.source === "supabase" && typeof admin.auth?.admin?.updateUserById === "function") {
        try {
          let existingMeta: Record<string, unknown> = {};
          if (typeof admin.auth.admin.getUserById === "function") {
            const { data: authData } = await admin.auth.admin.getUserById(user.id);
            if (authData?.user?.user_metadata && typeof authData.user.user_metadata === "object") {
              existingMeta = authData.user.user_metadata as Record<string, unknown>;
            }
          }
          await admin.auth.admin.updateUserById(user.id, {
            user_metadata: {
              ...existingMeta,
              full_name: updatedFullName,
              name: updatedFullName,
            },
          });
        } catch {
          // Best-effort Auth metadata sync; never fail the profile name update
        }
      }
    }

    const wallet = await getWalletSummaryForUser(user.id);

    return NextResponse.json(
      {
        user: {
          ...user,
          full_name: updatedFullName,
          phone: preservedPhone,
          phone_verified: preservedPhoneVerified,
          phone_verified_at: preservedPhoneVerifiedAt,
        },
        wallet,
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}

export async function DELETE(request: Request) {
  return handleAccountDeletion(request);
}
