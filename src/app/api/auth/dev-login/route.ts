import { NextResponse } from "next/server";
import { z } from "zod";
import { isSupabaseAdminConfigured } from "@/lib/auth";
import {
  DEV_SEED_MERCHANTS,
  DEV_SEED_USERS,
  DEV_SESSION_COOKIE,
  isDevAuthBypassAllowed,
  signDevSessionToken,
} from "@/lib/dev-session";
import {
  checkRateLimit,
  getClientIp,
  rateLimitExceededResponse,
} from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import type { UserRow } from "@/types/database";

const devLoginSchema = z.object({
  role: z.enum(["customer", "driver", "merchant", "admin"]),
  phone: z.string().trim().min(10).max(20).optional(),
});

export async function POST(request: Request) {
  if (!isDevAuthBypassAllowed()) {
    return NextResponse.json(
      {
        error: "Dev login is disabled in this environment.",
        code: "DEV_AUTH_DISABLED",
      },
      { status: 403 }
    );
  }

  const limit = checkRateLimit(`dev-login:${getClientIp(request)}`, {
    maxRequests: 20,
    windowMs: 60_000,
  });
  if (!limit.allowed) {
    return rateLimitExceededResponse(limit.retryAfterSeconds);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body.", code: "INVALID_JSON" },
      { status: 400 }
    );
  }

  const parsed = devLoginSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid role. Expected customer, driver, merchant, or admin.",
        code: "VALIDATION_ERROR",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  let seedUser = DEV_SEED_USERS[parsed.data.role];
  if (parsed.data.phone) {
    if (parsed.data.role !== "merchant") {
      return NextResponse.json(
        {
          error: "Optional phone override is only supported for merchant role.",
          code: "VALIDATION_ERROR",
        },
        { status: 400 }
      );
    }
    const matchedMerchant = DEV_SEED_MERCHANTS.find(
      (m) => m.phone === parsed.data.phone
    );
    if (!matchedMerchant) {
      return NextResponse.json(
        {
          error: "Unknown seeded merchant phone.",
          code: "VALIDATION_ERROR",
        },
        { status: 400 }
      );
    }
    seedUser = matchedMerchant;
  }

  let user: Pick<UserRow, "id" | "phone" | "full_name" | "role" | "is_active"> & {
    phone_verified?: boolean;
    phone_verified_at?: string | null;
  } = seedUser;

  if (isSupabaseAdminConfigured()) {
    try {
      const admin = createAdminClient();
      const { data } = await admin
        .from("users")
        .select(
          "id, phone, full_name, role, is_active, phone_verified, phone_verified_at"
        )
        .eq("id", seedUser.id)
        .maybeSingle();

      if (data) {
        user = data as Pick<
          UserRow,
          "id" | "phone" | "full_name" | "role" | "is_active"
        > & {
          phone_verified?: boolean;
          phone_verified_at?: string | null;
        };
      }
    } catch {
      // Proceed with deterministic seed user object when local DB is offline
    }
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

  const token = await signDevSessionToken(user);

  const response = NextResponse.json({ token, user }, { status: 200 });
  response.cookies.set(DEV_SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: false,
    maxAge: 60 * 60 * 24,
  });

  return response;
}
