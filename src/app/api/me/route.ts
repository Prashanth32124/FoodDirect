import { NextResponse } from "next/server";
import { z } from "zod";
import {
  authErrorResponse,
  getAuthenticatedUser,
  getWalletSummaryForUser,
  isSupabaseAdminConfigured,
} from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";

const updateProfileSchema = z.object({
  full_name: z
    .string()
    .trim()
    .min(2, "Please enter at least 2 characters for your name.")
    .max(80, "Name must be 80 characters or fewer."),
});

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

    return NextResponse.json({ user, wallet }, { status: 200 });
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

    if (isSupabaseAdminConfigured()) {
      const admin = createAdminClient();
      const { data, error } = await admin
        .from("users")
        .update({ full_name: parsed.data.full_name })
        .eq("id", user.id)
        .select("full_name")
        .single();

      if (error) {
        return NextResponse.json(
          { error: error.message, code: "DB_ERROR" },
          { status: 500 }
        );
      }
      if (data && typeof data.full_name === "string") {
        updatedFullName = data.full_name;
      }
    }

    const wallet = await getWalletSummaryForUser(user.id);

    return NextResponse.json(
      {
        user: {
          ...user,
          full_name: updatedFullName,
        },
        wallet,
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
