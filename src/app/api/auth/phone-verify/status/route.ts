import { NextResponse } from "next/server";
import { authErrorResponse, getAuthenticatedUser } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  buildWhatsAppChallengeLinks,
  isVerifiedPhoneNumber,
} from "@/lib/whatsapp-verify";
import type {
  PhoneVerificationChallengeRow,
  PhoneVerificationStatus,
} from "@/types/database";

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

    const admin = createAdminClient();
    const { data: dbUser } = await admin
      .from("users")
      .select("phone, phone_verified, phone_verified_at")
      .eq("id", user.id)
      .maybeSingle();

    const currentPhone =
      typeof dbUser?.phone === "string" ? dbUser.phone : user.phone;
    const isVerified =
      Boolean(dbUser?.phone_verified) && isVerifiedPhoneNumber(currentPhone);
    const verifiedPhone = isVerified
      ? currentPhone
      : isVerifiedPhoneNumber(currentPhone)
        ? currentPhone
        : null;

    if (isVerified) {
      return NextResponse.json(
        {
          phone_verified: true,
          phone: verifiedPhone,
          pending_challenge: null,
        },
        { status: 200 }
      );
    }

    const { data: latestRow } = await admin
      .from("phone_verification_challenges")
      .select("id, code, status, error_message, expires_at, created_at")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!latestRow) {
      return NextResponse.json(
        {
          phone_verified: false,
          phone: verifiedPhone,
          pending_challenge: null,
        },
        { status: 200 }
      );
    }

    const challenge = latestRow as Pick<
      PhoneVerificationChallengeRow,
      "id" | "code" | "status" | "error_message" | "expires_at"
    >;
    const effectiveStatus: PhoneVerificationStatus =
      challenge.status === "pending" &&
      Date.parse(challenge.expires_at) <= Date.now()
        ? "expired"
        : challenge.status;
    const links = buildWhatsAppChallengeLinks(challenge.code);

    return NextResponse.json(
      {
        phone_verified: false,
        phone: null,
        pending_challenge: {
          id: challenge.id,
          code: challenge.code,
          status: effectiveStatus,
          error_message: challenge.error_message ?? null,
          expires_at: challenge.expires_at,
          ...links,
        },
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
