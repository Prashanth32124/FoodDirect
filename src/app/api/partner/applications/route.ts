import { NextResponse } from "next/server";
import { z } from "zod";
import {
  authErrorResponse,
  getAuthenticatedUser,
  isSupabaseAdminConfigured,
} from "@/lib/auth";
import {
  PartnerDocumentError,
  signPartnerDocuments,
  uploadPartnerDocument,
  validateOwnPartnerStorageRef,
} from "@/lib/storage/partner-documents";
import { createAdminClient } from "@/lib/supabase/admin";
import type {
  PartnerApplicationRow,
  PartnerDocumentItem,
  PartnerType,
} from "@/types/database";

const documentInputSchema = z.object({
  doc_type: z.string().trim().min(2).max(40),
  file_name: z.string().trim().min(1).max(120).optional(),
  content_type: z.string().trim().max(60).optional(),
  data_url: z.string().min(20).max(8_000_000).optional(),
  storage_ref: z.string().min(10).max(500).optional(),
});

const submitApplicationSchema = z.object({
  partner_type: z.enum(["DRIVER", "MERCHANT"]),
  documents: z.array(documentInputSchema).min(1).max(6),
  metadata: z.record(z.string(), z.unknown()).optional(),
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

    if (!isSupabaseAdminConfigured()) {
      return NextResponse.json({
        driver_status: user.driver_status,
        driver_rejection_reason: user.driver_rejection_reason,
        merchant_status: user.merchant_status,
        merchant_rejection_reason: user.merchant_rejection_reason,
        applications: [],
      });
    }

    const admin = createAdminClient();
    const { data, error } = await admin
      .from("partner_applications")
      .select(
        "id, user_id, partner_type, status, rejection_reason, submitted_at, reviewed_at, reviewed_by, documents_json, metadata_json, created_at, updated_at"
      )
      .eq("user_id", user.id)
      .order("submitted_at", { ascending: false });

    if (error) {
      return NextResponse.json(
        { error: error.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const rows = (data ?? []) as PartnerApplicationRow[];
    const signedApps = await Promise.all(
      rows.map(async (row) => ({
        ...row,
        documents_json: await signPartnerDocuments(admin, row.documents_json),
      }))
    );

    return NextResponse.json({
      driver_status: user.driver_status,
      driver_rejection_reason: user.driver_rejection_reason,
      merchant_status: user.merchant_status,
      merchant_rejection_reason: user.merchant_rejection_reason,
      applications: signedApps,
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) {
      return NextResponse.json(
        { error: "Authentication required.", code: "UNAUTHENTICATED" },
        { status: 401 }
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

    const parsed = submitApplicationSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ??
            "Please provide partner_type and at least one verification document.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const partnerType: PartnerType = parsed.data.partner_type;
    const currentStatus =
      partnerType === "DRIVER" ? user.driver_status : user.merchant_status;

    if (currentStatus === "APPROVED") {
      return NextResponse.json(
        {
          error: `Your ${partnerType.toLowerCase()} account is already approved.`,
          code: "ALREADY_APPROVED",
        },
        { status: 409 }
      );
    }

    if (currentStatus === "SUSPENDED") {
      return NextResponse.json(
        {
          error: `Your ${partnerType.toLowerCase()} account is suspended. Contact Food Direct support.`,
          code: "PARTNER_SUSPENDED",
        },
        { status: 403 }
      );
    }

    const nowIso = new Date().toISOString();
    const storedDocs: PartnerDocumentItem[] = [];

    for (const doc of parsed.data.documents) {
      if (doc.data_url) {
        const uploaded = await uploadPartnerDocument({
          userId: user.id,
          partnerType,
          docType: doc.doc_type,
          dataUrl: doc.data_url,
          fileName: doc.file_name,
        });
        storedDocs.push(uploaded);
      } else if (doc.storage_ref) {
        const validRef = validateOwnPartnerStorageRef(user.id, doc.storage_ref);
        storedDocs.push({
          doc_type: doc.doc_type.toLowerCase(),
          storage_ref: validRef,
          file_name: doc.file_name ?? doc.doc_type,
          content_type: doc.content_type ?? "application/octet-stream",
          uploaded_at: nowIso,
        });
      } else {
        throw new PartnerDocumentError(
          `Document "${doc.doc_type}" must include either data_url or storage_ref.`,
          400,
          "MISSING_DOCUMENT_CONTENT"
        );
      }
    }

    const admin = createAdminClient();
    const { data: application, error: upsertError } = await admin
      .from("partner_applications")
      .upsert(
        {
          user_id: user.id,
          partner_type: partnerType,
          status: "PENDING",
          rejection_reason: null,
          submitted_at: nowIso,
          reviewed_at: null,
          reviewed_by: null,
          documents_json: storedDocs,
          metadata_json: parsed.data.metadata ?? {},
        },
        { onConflict: "user_id,partner_type" }
      )
      .select(
        "id, user_id, partner_type, status, rejection_reason, submitted_at, reviewed_at, reviewed_by, documents_json, metadata_json, created_at, updated_at"
      )
      .single();

    if (upsertError || !application) {
      return NextResponse.json(
        { error: upsertError?.message ?? "Failed to save application.", code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const userUpdate =
      partnerType === "DRIVER"
        ? { driver_status: "PENDING", driver_rejection_reason: null }
        : { merchant_status: "PENDING", merchant_rejection_reason: null };

    const { error: userUpdateError } = await admin
      .from("users")
      .update(userUpdate)
      .eq("id", user.id);

    if (userUpdateError) {
      return NextResponse.json(
        { error: userUpdateError.message, code: "DB_ERROR" },
        { status: 500 }
      );
    }

    const signedDocs = await signPartnerDocuments(admin, storedDocs);

    return NextResponse.json(
      {
        application: {
          ...(application as PartnerApplicationRow),
          documents_json: signedDocs,
        },
        status: "PENDING",
      },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof PartnerDocumentError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    return authErrorResponse(error);
  }
}
