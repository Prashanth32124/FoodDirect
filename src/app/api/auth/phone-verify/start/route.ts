import { NextResponse } from "next/server";
import { authErrorResponse, getAuthenticatedUser } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  buildWhatsAppChallengeLinks,
  CHALLENGE_REUSE_WINDOW_MS,
  CHALLENGE_TTL_MS,
  generateVerificationCode,
  isVerifiedPhoneNumber,
  MAX_NEW_CHALLENGES_PER_HOUR,
} from "@/lib/whatsapp-verify";
import type { PhoneVerificationChallengeRow } from "@/types/database";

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

    const admin = createAdminClient();

    // 1. If already verified with a real phone number, return immediately
    const { data: dbUser } = await admin
      .from("users")
      .select("phone, phone_verified")
      .eq("id", user.id)
      .maybeSingle();

    const currentPhone =
      typeof dbUser?.phone === "string" ? dbUser.phone : user.phone;
    const isAlreadyVerified =
      dbUser?.phone_verified === true && isVerifiedPhoneNumber(currentPhone);

    if (isAlreadyVerified) {
      return NextResponse.json(
        { already_verified: true, phone: currentPhone },
        { status: 200 }
      );
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const reuseCutoffIso = new Date(
      nowMs - CHALLENGE_REUSE_WINDOW_MS
    ).toISOString();

    // 2. Reuse an unexpired pending challenge created < 2 minutes ago
    const { data: recentPending } = await admin
      .from("phone_verification_challenges")
      .select("id, code, status, expires_at, created_at")
      .eq("user_id", user.id)
      .eq("status", "pending")
      .gt("expires_at", nowIso)
      .gt("created_at", reuseCutoffIso)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (recentPending) {
      const challenge = recentPending as Pick<
        PhoneVerificationChallengeRow,
        "id" | "code" | "expires_at"
      >;
      const links = buildWhatsAppChallengeLinks(challenge.code);
      return NextResponse.json(
        {
          challenge_id: challenge.id,
          code: challenge.code,
          expires_at: challenge.expires_at,
          ...links,
          reused: true,
        },
        { status: 200 }
      );
    }

    // 3. Enforce max 5 new codes per hour per user
    const oneHourAgoIso = new Date(nowMs - 60 * 60 * 1000).toISOString();
    const { data: recentChallenges } = await admin
      .from("phone_verification_challenges")
      .select("id")
      .eq("user_id", user.id)
      .gte("created_at", oneHourAgoIso);

    if ((recentChallenges?.length ?? 0) >= MAX_NEW_CHALLENGES_PER_HOUR) {
      return NextResponse.json(
        {
          error:
            "Too many verification codes requested. Please try again in an hour.",
          code: "RATE_LIMITED",
        },
        { status: 429 }
      );
    }

    // 4. Generate unique FD-XXXXXX code (10-minute TTL)
    const expiresAtIso = new Date(nowMs + CHALLENGE_TTL_MS).toISOString();
    let insertedChallenge: Pick<
      PhoneVerificationChallengeRow,
      "id" | "code" | "expires_at"
    > | null = null;
    let lastError: string | null = null;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = generateVerificationCode();
      const { data: inserted, error: insertError } = await admin
        .from("phone_verification_challenges")
        .insert({
          user_id: user.id,
          code,
          status: "pending",
          expires_at: expiresAtIso,
        })
        .select("id, code, expires_at")
        .single();

      if (!insertError && inserted) {
        insertedChallenge = inserted as Pick<
          PhoneVerificationChallengeRow,
          "id" | "code" | "expires_at"
        >;
        break;
      }

      const isDuplicate =
        insertError?.code === "23505" ||
        (insertError?.message ?? "").toLowerCase().includes("duplicate key");
      lastError = insertError?.message ?? "Failed to create challenge.";
      if (!isDuplicate) {
        break;
      }
    }

    if (!insertedChallenge) {
      return NextResponse.json(
        {
          error: lastError ?? "Could not generate a verification code.",
          code: "DB_ERROR",
        },
        { status: 500 }
      );
    }

    const links = buildWhatsAppChallengeLinks(insertedChallenge.code);
    return NextResponse.json(
      {
        challenge_id: insertedChallenge.id,
        code: insertedChallenge.code,
        expires_at: insertedChallenge.expires_at,
        ...links,
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
