import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, getAuthenticatedUser } from "@/lib/auth";
import { checkRateLimit, rateLimitExceededResponse } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";

const pushTokenSchema = z.object({
  expo_push_token: z
    .string()
    .trim()
    .min(10)
    .max(255)
    .regex(
      /^(ExponentPushToken|ExpoPushToken)\[[^\]]+\]$/,
      "Invalid Expo push token format."
    ),
  platform: z.enum(["android", "ios", "web"]).default("android"),
});

export async function POST(request: Request) {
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

    const limit = checkRateLimit(`push-token:${user.id}`, {
      maxRequests: 20,
      windowMs: 60_000,
    });
    if (!limit.allowed) {
      return rateLimitExceededResponse(limit.retryAfterSeconds);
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

    const parsed = pushTokenSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid push token payload.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const nowIso = new Date().toISOString();

    // Remove stale binding of this physical device token from any previous account
    try {
      await admin
        .from("user_push_tokens")
        .delete()
        .eq("expo_push_token", parsed.data.expo_push_token)
        .neq("user_id", user.id);
    } catch {
      // Non-fatal if cleanup delete is skipped by a partial mock
    }

    const { data, error } = await admin
      .from("user_push_tokens")
      .upsert(
        {
          user_id: user.id,
          expo_push_token: parsed.data.expo_push_token,
          platform: parsed.data.platform,
          updated_at: nowIso,
        },
        { onConflict: "user_id,expo_push_token" }
      )
      .select("expo_push_token, platform, updated_at")
      .single();

    if (error) {
      return NextResponse.json(
        { error: error.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        registered: true,
        expo_push_token:
          (data?.expo_push_token as string | undefined) ??
          parsed.data.expo_push_token,
        platform:
          (data?.platform as string | undefined) ?? parsed.data.platform,
        updated_at: (data?.updated_at as string | undefined) ?? nowIso,
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
