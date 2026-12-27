import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireRole } from "@/lib/auth";
import { evaluateOrderingHours } from "@/lib/orders/ordering-hours";
import { createAdminClient } from "@/lib/supabase/admin";

const hhmmSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):([0-5]\d)$/, "Time must be in HH:MM 24-hour format.");

const updateSettingsSchema = z.object({
  support_open_time: hhmmSchema.optional(),
  support_close_time: hhmmSchema.optional(),
  checkout_cutoff_mins_before_close: z.number().int().min(0).max(180).optional(),
  ordering_paused_override: z.boolean().optional(),
});

export async function PATCH(request: Request) {
  try {
    const adminUser = await requireRole(request, ["admin"]);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body.", code: "INVALID_JSON" },
        { status: 400 }
      );
    }

    const parsed = updateSettingsSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ??
            "Invalid ordering hours settings payload.",
          code: "VALIDATION_ERROR",
        },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: existing } = await admin
      .from("platform_settings")
      .select(
        "support_open_time, support_close_time, checkout_cutoff_mins_before_close, timezone, ordering_paused_override"
      )
      .eq("id", "global")
      .maybeSingle();

    const merged = {
      id: "global" as const,
      support_open_time:
        parsed.data.support_open_time ??
        (existing?.support_open_time as string | undefined) ??
        "07:00",
      support_close_time:
        parsed.data.support_close_time ??
        (existing?.support_close_time as string | undefined) ??
        "23:00",
      checkout_cutoff_mins_before_close:
        parsed.data.checkout_cutoff_mins_before_close ??
        (existing?.checkout_cutoff_mins_before_close as number | undefined) ??
        30,
      timezone:
        (existing?.timezone as string | undefined) ?? "Asia/Kolkata",
      ordering_paused_override:
        parsed.data.ordering_paused_override ??
        Boolean(existing?.ordering_paused_override),
      updated_by: adminUser.id,
      updated_at: new Date().toISOString(),
    };

    const { data: saved, error } = await admin
      .from("platform_settings")
      .upsert(merged, { onConflict: "id" })
      .select("*")
      .single();

    if (error || !saved) {
      return NextResponse.json(
        { error: error?.message ?? "Failed to update settings.", code: "DB_ERROR" },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        settings: saved,
        status: evaluateOrderingHours(merged),
      },
      { status: 200 }
    );
  } catch (error) {
    return authErrorResponse(error);
  }
}
