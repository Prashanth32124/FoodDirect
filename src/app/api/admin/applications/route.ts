import { NextResponse } from "next/server";
import { authErrorResponse, requireAdmin } from "@/lib/auth";
import {
  PARTNER_DOC_SIGNED_URL_TTL_SECONDS,
  signPartnerDocuments,
} from "@/lib/storage/partner-documents";
import { createAdminClient } from "@/lib/supabase/admin";
import type { PartnerApplicationRow } from "@/types/database";

const VALID_STATUSES = new Set([
  "NOT_APPLIED",
  "PENDING",
  "APPROVED",
  "REJECTED",
  "SUSPENDED",
]);

const VALID_TYPES = new Set(["DRIVER", "MERCHANT"]);

export async function GET(request: Request) {
  try {
    await requireAdmin(request);

    const { searchParams } = new URL(request.url);
    const rawStatus = searchParams.get("status")?.trim().toUpperCase();
    const rawType = (
      searchParams.get("type") ?? searchParams.get("partner_type")
    )
      ?.trim()
      .toUpperCase();

    if (rawStatus && rawStatus !== "ALL" && !VALID_STATUSES.has(rawStatus)) {
      return NextResponse.json(
        { error: "Invalid status filter.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    if (rawType && rawType !== "ALL" && !VALID_TYPES.has(rawType)) {
      return NextResponse.json(
        { error: "Invalid partner type filter.", code: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    let query = admin
      .from("partner_applications")
      .select(
        "id, user_id, partner_type, status, rejection_reason, submitted_at, reviewed_at, reviewed_by, documents_json, metadata_json, created_at, updated_at"
      )
      .order("submitted_at", { ascending: false });

    if (rawStatus && rawStatus !== "ALL") {
      query = query.eq("status", rawStatus);
    }
    if (rawType && rawType !== "ALL") {
      query = query.eq("partner_type", rawType);
    }

    const { data, error } = await query;
    if (error) {
      return NextResponse.json(
        { error: error.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const rows = (data ?? []) as PartnerApplicationRow[];
    const userIds = [
      ...new Set(
        rows
          .flatMap((row) => [row.user_id, row.reviewed_by])
          .filter((id): id is string => Boolean(id))
      ),
    ];

    const userMap = new Map<
      string,
      {
        id: string;
        full_name: string | null;
        phone: string;
        email: string | null;
        driver_status: string;
        merchant_status: string;
      }
    >();

    if (userIds.length > 0) {
      const { data: usersData } = await admin
        .from("users")
        .select(
          "id, full_name, phone, email, driver_status, merchant_status"
        )
        .in("id", userIds);

      for (const u of (usersData ?? []) as Array<{
        id: string;
        full_name: string | null;
        phone: string;
        email?: string | null;
        driver_status?: string;
        merchant_status?: string;
      }>) {
        userMap.set(u.id, {
          id: u.id,
          full_name: u.full_name,
          phone: u.phone,
          email: u.email ?? null,
          driver_status: u.driver_status ?? "NOT_APPLIED",
          merchant_status: u.merchant_status ?? "NOT_APPLIED",
        });
      }
    }

    const enriched = await Promise.all(
      rows.map(async (row) => {
        const signedDocs = await signPartnerDocuments(
          admin,
          row.documents_json,
          PARTNER_DOC_SIGNED_URL_TTL_SECONDS
        );
        return {
          ...row,
          documents_json: signedDocs,
          applicant: userMap.get(row.user_id) ?? null,
          reviewer: row.reviewed_by
            ? (userMap.get(row.reviewed_by) ?? null)
            : null,
        };
      })
    );

    return NextResponse.json({
      applications: enriched,
      signed_url_ttl_seconds: PARTNER_DOC_SIGNED_URL_TTL_SECONDS,
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
