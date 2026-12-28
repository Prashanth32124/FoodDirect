import { NextResponse } from "next/server";
import { buildPhoneLookupCandidates } from "@/lib/phone";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  extractVerificationCode,
  normalizeWhatsAppPhone,
  verifyMetaVerifyToken,
  verifyMetaWebhookSignature,
  WHATSAPP_PHONE_CONFLICT_MESSAGE,
} from "@/lib/whatsapp-verify";
import type { PhoneVerificationChallengeRow } from "@/types/database";

interface MetaWebhookMessage {
  from?: string;
  type?: string;
  text?: {
    body?: string;
  };
}

interface MetaWebhookPayload {
  entry?: Array<{
    id?: string;
    changes?: Array<{
      field?: string;
      value?: {
        metadata?: {
          display_phone_number?: string;
          phone_number_id?: string;
        };
        messages?: MetaWebhookMessage[];
      };
    }>;
  }>;
}

function maskPhoneLast4(raw: string | undefined): string {
  if (!raw) return "none";
  const digits = raw.replace(/\D/g, "");
  if (!digits) return "none";
  return `***${digits.slice(-4)}`;
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const mode = searchParams.get("hub.mode");
  const verifyToken = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  if (
    mode === "subscribe" &&
    verifyMetaVerifyToken(verifyToken) &&
    challenge !== null
  ) {
    return new Response(challenge, {
      status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  return new Response("Forbidden", {
    status: 403,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}

export async function POST(request: Request) {
  // Read raw request body BEFORE JSON.parse so HMAC matches exact wire bytes
  const rawBody = await request.text();
  const signature = request.headers.get("x-hub-signature-256");

  if (!verifyMetaWebhookSignature(rawBody, signature)) {
    console.warn("[webhooks/whatsapp] invalid_signature", {
      has_signature: Boolean(signature),
      body_bytes: rawBody.length,
    });
    return NextResponse.json(
      {
        error: "Invalid WhatsApp webhook signature.",
        code: "INVALID_SIGNATURE",
      },
      { status: 401 }
    );
  }

  let payload: MetaWebhookPayload;
  try {
    payload = JSON.parse(rawBody) as MetaWebhookPayload;
  } catch {
    console.warn("[webhooks/whatsapp] invalid_json", {
      body_bytes: rawBody.length,
    });
    return NextResponse.json(
      { error: "Invalid JSON webhook payload.", code: "INVALID_JSON" },
      { status: 400 }
    );
  }

  const entries = Array.isArray(payload.entry) ? payload.entry : [];
  let totalMessages = 0;
  const wabaIds = new Set<string>();
  const phoneNumberIds = new Set<string>();
  for (const entry of entries) {
    if (typeof entry.id === "string" && entry.id.trim()) {
      wabaIds.add(entry.id.trim());
    }
    const changes = Array.isArray(entry.changes) ? entry.changes : [];
    for (const change of changes) {
      const pnid = change.value?.metadata?.phone_number_id;
      if (typeof pnid === "string" && pnid.trim()) {
        phoneNumberIds.add(pnid.trim());
      }
      if (Array.isArray(change.value?.messages)) {
        totalMessages += change.value.messages.length;
      }
    }
  }

  console.info("[webhooks/whatsapp] received", {
    has_signature: true,
    entry_count: entries.length,
    message_count: totalMessages,
    waba_ids: Array.from(wabaIds),
    phone_number_ids: Array.from(phoneNumberIds),
  });

  const admin = createAdminClient();
  const nowIso = new Date().toISOString();

  for (const entry of entries) {
    const changes = Array.isArray(entry.changes) ? entry.changes : [];
    for (const change of changes) {
      const messages = Array.isArray(change.value?.messages)
        ? change.value.messages
        : [];

      for (const message of messages) {
        const phoneLast4 = maskPhoneLast4(message.from);
        if (message.type !== "text") {
          console.info("[webhooks/whatsapp] ignored", {
            type: message.type ?? null,
            phone_last4: phoneLast4,
            extracted_code: null,
          });
          continue;
        }
        const rawBodyText = message.text?.body;
        const rawFrom = message.from;
        if (typeof rawBodyText !== "string" || typeof rawFrom !== "string") {
          console.info("[webhooks/whatsapp] ignored", {
            type: message.type,
            phone_last4: phoneLast4,
            extracted_code: null,
          });
          continue;
        }

        const normalizedPhone = normalizeWhatsAppPhone(rawFrom);
        const extractedCode = extractVerificationCode(rawBodyText);
        if (!normalizedPhone || !extractedCode) {
          console.info("[webhooks/whatsapp] ignored", {
            type: message.type,
            phone_last4: phoneLast4,
            extracted_code: extractedCode,
          });
          continue;
        }

        // Look up an active, unconsumed, unexpired pending challenge
        const { data: challengeRow } = await admin
          .from("phone_verification_challenges")
          .select("id, user_id, code, status, expires_at")
          .eq("code", extractedCode)
          .eq("status", "pending")
          .gt("expires_at", nowIso)
          .maybeSingle();

        if (!challengeRow) {
          console.info("[webhooks/whatsapp] not_found", {
            phone_last4: phoneLast4,
            extracted_code: extractedCode,
          });
          continue;
        }

        const challenge = challengeRow as Pick<
          PhoneVerificationChallengeRow,
          "id" | "user_id" | "code" | "status" | "expires_at"
        >;

        // Check phone collision: prevent hijacking another verified account
        const candidates = buildPhoneLookupCandidates(normalizedPhone);
        const { data: existingVerified } = await admin
          .from("users")
          .select("id, phone, phone_verified")
          .in("phone", candidates)
          .eq("phone_verified", true);

        const conflictingAccount = (
          (existingVerified ?? []) as Array<{ id: string }>
        ).find((row) => row.id !== challenge.user_id);

        if (conflictingAccount) {
          await admin
            .from("phone_verification_challenges")
            .update({
              status: "conflict",
              error_message: WHATSAPP_PHONE_CONFLICT_MESSAGE,
              verified_phone: normalizedPhone,
            })
            .eq("id", challenge.id)
            .eq("status", "pending");
          console.info("[webhooks/whatsapp] conflict", {
            phone_last4: phoneLast4,
            extracted_code: extractedCode,
            user_id: challenge.user_id,
          });
          continue;
        }

        // Atomically claim the challenge so concurrent deliveries cannot double-verify
        const { data: claimed } = await admin
          .from("phone_verification_challenges")
          .update({
            status: "verified",
            consumed_at: nowIso,
            verified_phone: normalizedPhone,
            error_message: null,
          })
          .eq("id", challenge.id)
          .eq("status", "pending")
          .gt("expires_at", nowIso)
          .select("id")
          .maybeSingle();

        if (!claimed) {
          console.info("[webhooks/whatsapp] ignored", {
            reason: "already_claimed",
            phone_last4: phoneLast4,
            extracted_code: extractedCode,
          });
          continue;
        }

        const { error: userUpdateError } = await admin
          .from("users")
          .update({
            phone: normalizedPhone,
            phone_verified: true,
            phone_verified_at: nowIso,
          })
          .eq("id", challenge.user_id);

        if (userUpdateError) {
          const isDuplicate =
            userUpdateError.code === "23505" ||
            userUpdateError.message.toLowerCase().includes("duplicate key");

          if (isDuplicate) {
            await admin
              .from("phone_verification_challenges")
              .update({
                status: "conflict",
                consumed_at: null,
                error_message: WHATSAPP_PHONE_CONFLICT_MESSAGE,
              })
              .eq("id", challenge.id);
            console.info("[webhooks/whatsapp] conflict", {
              phone_last4: phoneLast4,
              extracted_code: extractedCode,
              user_id: challenge.user_id,
            });
          } else {
            // Release claim so a Meta webhook retry can complete the update
            await admin
              .from("phone_verification_challenges")
              .update({
                status: "pending",
                consumed_at: null,
                verified_phone: null,
              })
              .eq("id", challenge.id);
            console.error("[webhooks/whatsapp] db_error", {
              phone_last4: phoneLast4,
              extracted_code: extractedCode,
              message: userUpdateError.message,
            });
          }
        } else {
          console.info("[webhooks/whatsapp] verified", {
            phone_last4: phoneLast4,
            extracted_code: extractedCode,
            user_id: challenge.user_id,
          });
        }
      }
    }
  }

  // Strictly zero outbound WhatsApp reply messages (₹0.00 cost)
  return NextResponse.json({ ok: true }, { status: 200 });
}
