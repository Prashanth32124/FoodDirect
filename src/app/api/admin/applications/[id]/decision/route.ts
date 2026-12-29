import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireAdmin } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import type {
  PartnerApplicationRow,
  PartnerApprovalStatus,
} from "@/types/database";

const uuidSchema = z.string().uuid();

const decisionSchema = z
  .object({
    decision: z.enum(["APPROVE", "REJECT", "SUSPEND"]),
    reason: z.string().trim().max(500).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.decision === "REJECT" && (!val.reason || val.reason.length < 3)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["reason"],
        message: "A rejection reason (at least 3 characters) is required.",
      });
    }
  });

const DECISION_TO_STATUS: Record<
  "APPROVE" | "REJECT" | "SUSPEND",
  PartnerApprovalStatus
> = {
  APPROVE: "APPROVED",
  REJECT: "REJECTED",
  SUSPEND: "SUSPENDED",
};

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const adminUser = await requireAdmin(request);

    const { id } = await context.params;
    const validId = uuidSchema.safeParse(id);
    if (!validId.success) {
      return NextResponse.json(
        { error: "Invalid application ID (must be UUID).", code: "INVALID_ID" },
        { status: 400 }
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

    const parsed = decisionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid decision payload.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: existing, error: fetchError } = await admin
      .from("partner_applications")
      .select(
        "id, user_id, partner_type, status, rejection_reason, submitted_at, reviewed_at, reviewed_by, documents_json, metadata_json, created_at, updated_at"
      )
      .eq("id", validId.data)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json(
        { error: fetchError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    if (!existing) {
      return NextResponse.json(
        { error: "Application not found.", code: "NOT_FOUND" },
        { status: 404 }
      );
    }

    const app = existing as PartnerApplicationRow;
    const nextStatus = DECISION_TO_STATUS[parsed.data.decision];
    const nextReason =
      parsed.data.decision === "APPROVE"
        ? null
        : (parsed.data.reason?.trim() || null);
    const nowIso = new Date().toISOString();

    const { data: updatedApp, error: updateAppError } = await admin
      .from("partner_applications")
      .update({
        status: nextStatus,
        rejection_reason: nextReason,
        reviewed_by: adminUser.id,
        reviewed_at: nowIso,
      })
      .eq("id", app.id)
      .select(
        "id, user_id, partner_type, status, rejection_reason, submitted_at, reviewed_at, reviewed_by, documents_json, metadata_json, created_at, updated_at"
      )
      .single();

    if (updateAppError) {
      return NextResponse.json(
        { error: updateAppError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const userUpdate =
      app.partner_type === "DRIVER"
        ? {
            driver_status: nextStatus,
            driver_rejection_reason: nextReason,
          }
        : {
            merchant_status: nextStatus,
            merchant_rejection_reason: nextReason,
          };

    const { error: updateUserError } = await admin
      .from("users")
      .update(userUpdate)
      .eq("id", app.user_id);

    if (updateUserError) {
      return NextResponse.json(
        { error: updateUserError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    if (app.partner_type === "DRIVER") {
      if (nextStatus === "APPROVED") {
        await admin
          .from("driver_profiles")
          .upsert(
            { user_id: app.user_id, is_online: false },
            { onConflict: "user_id", ignoreDuplicates: true }
          );
      } else {
        await admin
          .from("driver_profiles")
          .update({ is_online: false })
          .eq("user_id", app.user_id);
      }
    }

    return NextResponse.json({
      application: updatedApp,
      status: nextStatus,
      reviewed_by: adminUser.id,
      reviewed_at: nowIso,
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
