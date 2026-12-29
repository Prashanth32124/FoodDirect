import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV_SEED_USERS, signDevSessionToken } from "@/lib/dev-session";

interface DbRow extends Record<string, unknown> {
  id: string;
}

const mockDb = {
  users: new Map<string, DbRow>(),
  partner_applications: new Map<string, DbRow>(),
  admin_invites: new Map<string, DbRow>(),
  driver_profiles: new Map<string, DbRow>(),
  wallet_accounts: new Map<string, DbRow>(),
  wallet_ledger: new Map<string, DbRow>(),
  orders: new Map<string, DbRow>(),
  restaurants: new Map<string, DbRow>(),
  menu_items: new Map<string, DbRow>(),
  seq: 0,
};

let mockAuthUser: {
  id: string;
  phone?: string;
  email?: string;
  email_confirmed_at?: string | null;
  user_metadata?: Record<string, unknown>;
} | null = null;

function nextUuid() {
  mockDb.seq += 1;
  return `77777777-7777-4777-8777-${String(mockDb.seq).padStart(12, "0")}`;
}

function getTable(name: string): Map<string, DbRow> {
  switch (name) {
    case "users":
      return mockDb.users;
    case "partner_applications":
      return mockDb.partner_applications;
    case "admin_invites":
      return mockDb.admin_invites;
    case "driver_profiles":
      return mockDb.driver_profiles;
    case "wallet_accounts":
      return mockDb.wallet_accounts;
    case "wallet_ledger":
      return mockDb.wallet_ledger;
    case "orders":
      return mockDb.orders;
    case "restaurants":
      return mockDb.restaurants;
    case "menu_items":
      return mockDb.menu_items;
    default:
      throw new Error(`Unexpected table: ${name}`);
  }
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: mockAuthUser },
        error: mockAuthUser ? null : new Error("Invalid token"),
      })),
      admin: {
        deleteUser: vi.fn().mockResolvedValue({ data: {}, error: null }),
        getUserById: vi.fn().mockResolvedValue({
          data: { user: { user_metadata: {} } },
          error: null,
        }),
        updateUserById: vi.fn().mockResolvedValue({ data: {}, error: null }),
      },
    },
    storage: {
      from: (bucket: string) => ({
        upload: vi.fn().mockResolvedValue({ error: null }),
        createSignedUrl: vi.fn(async (path: string, ttl: number) => ({
          data: {
            signedUrl: `https://signed.example.supabase.co/storage/v1/object/sign/${bucket}/${path}?token=short-${ttl}`,
          },
          error: null,
        })),
      }),
    },
    from(table: string) {
      const filters: Array<(r: DbRow) => boolean> = [];
      let mode: "select" | "insert" | "update" | "upsert" | "delete" = "select";
      let payload: Record<string, unknown> | null = null;
      let onConflict: string | undefined;
      let ignoreDuplicates = false;

      const execute = (): DbRow[] => {
        const map = getTable(table);

        if (mode === "upsert" && payload) {
          let existing: DbRow | undefined;
          if (onConflict === "id" && typeof payload.id === "string") {
            existing = map.get(payload.id);
          } else if (onConflict === "user_id,partner_type") {
            existing = [...map.values()].find(
              (r) =>
                r.user_id === payload?.user_id &&
                r.partner_type === payload?.partner_type
            );
          } else if (onConflict === "email") {
            existing = [...map.values()].find(
              (r) => r.email === payload?.email
            );
          } else if (onConflict === "user_id") {
            existing = [...map.values()].find(
              (r) => r.user_id === payload?.user_id
            );
          }

          if (existing) {
            if (!ignoreDuplicates) {
              Object.assign(existing, payload, {
                updated_at: new Date().toISOString(),
              });
            }
            return [{ ...existing }];
          }

          const id =
            typeof payload.id === "string" ? payload.id : nextUuid();
          const row: DbRow = {
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...(table === "wallet_accounts"
              ? { cached_balance_paise: 0, held_balance_paise: 0 }
              : {}),
            ...(table === "users"
              ? {
                  driver_status: "NOT_APPLIED",
                  driver_rejection_reason: null,
                  merchant_status: "NOT_APPLIED",
                  merchant_rejection_reason: null,
                  admin_role: null,
                  phone_verified: false,
                  is_active: true,
                }
              : {}),
            ...payload,
            id,
          };
          map.set(id, row);
          return [{ ...row }];
        }

        if (mode === "insert" && payload) {
          const id = typeof payload.id === "string" ? payload.id : nextUuid();
          const row: DbRow = {
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...payload,
            id,
          };
          map.set(id, row);
          return [{ ...row }];
        }

        const matched = [...map.values()].filter((r) =>
          filters.every((fn) => fn(r))
        );

        if (mode === "update" && payload) {
          return matched.map((r) => {
            Object.assign(r, payload, {
              updated_at: new Date().toISOString(),
            });
            return { ...r };
          });
        }

        if (mode === "delete") {
          for (const r of matched) {
            map.delete(r.id);
          }
          return matched.map((r) => ({ ...r }));
        }

        return matched.map((r) => ({ ...r }));
      };

      const builder = {
        select() {
          return builder;
        },
        insert(data: Record<string, unknown>) {
          mode = "insert";
          payload = data;
          return builder;
        },
        update(data: Record<string, unknown>) {
          mode = "update";
          payload = data;
          return builder;
        },
        upsert(
          data: Record<string, unknown>,
          opts?: { onConflict?: string; ignoreDuplicates?: boolean }
        ) {
          mode = "upsert";
          payload = data;
          onConflict = opts?.onConflict;
          ignoreDuplicates = Boolean(opts?.ignoreDuplicates);
          return builder;
        },
        delete() {
          mode = "delete";
          return builder;
        },
        eq(col: string, val: unknown) {
          filters.push((r) => r[col] === val);
          return builder;
        },
        in(col: string, vals: unknown[]) {
          filters.push((r) => vals.includes(r[col]));
          return builder;
        },
        or() {
          return builder;
        },
        order() {
          return builder;
        },
        limit() {
          return builder;
        },
        maybeSingle: async () => ({
          data: execute()[0] ?? null,
          error: null,
        }),
        single: async () => ({
          data: execute()[0] ?? null,
          error: null,
        }),
        then(onFulfilled?: (v: { data: DbRow[]; error: null }) => unknown) {
          return Promise.resolve({ data: execute(), error: null }).then(
            onFulfilled
          );
        },
      };
      return builder;
    },
  }),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: null }),
      signOut: vi.fn().mockResolvedValue({ error: null }),
    },
  }),
}));

import { GET as getAdminAdmins, POST as postAdminAdmins } from "@/app/api/admin/admins/route";
import { DELETE as deleteAdminAdmin } from "@/app/api/admin/admins/[idOrEmail]/route";
import { GET as getAdminApplications } from "@/app/api/admin/applications/route";
import { POST as decideAdminApplication } from "@/app/api/admin/applications/[id]/decision/route";
import { GET as getDriverJobs } from "@/app/api/driver/jobs/route";
import { POST as postDriverLocation } from "@/app/api/driver/location/route";
import { POST as postDriverStatus } from "@/app/api/driver/status/route";
import { DELETE as deleteMe, GET as getMe, PATCH as patchMe } from "@/app/api/me/route";
import { POST as deleteAccountPost } from "@/app/api/me/delete-account/route";
import { GET as getMerchantOrders } from "@/app/api/merchant/orders/route";
import { GET as getMerchantQr } from "@/app/api/merchant/qr/route";
import { PATCH as patchMerchantStatus } from "@/app/api/merchant/restaurants/[id]/status/route";
import { GET as getOrders } from "@/app/api/orders/route";
import { POST as verifyQrPayout } from "@/app/api/orders/verify-qr-payout/route";
import { POST as submitPartnerApplication } from "@/app/api/partner/applications/route";
import { GET as getWallet } from "@/app/api/wallet/route";
import { POST as mockTopUp } from "@/app/api/wallet/mock-topup/route";
import { ensureSupabaseUserProfile } from "@/lib/auth";

const SUPER_ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const REGULAR_ADMIN_ID = "11111111-1111-4111-8111-111111111122";
const APPLICANT_ID = "22222222-2222-4222-8222-222222222299";
const REST_ID = "a1111111-1111-4111-8111-111111111101";
const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function seedBaseUsers() {
  mockDb.users.clear();
  mockDb.partner_applications.clear();
  mockDb.admin_invites.clear();
  mockDb.driver_profiles.clear();
  mockDb.wallet_accounts.clear();
  mockDb.orders.clear();
  mockDb.restaurants.clear();
  mockDb.menu_items.clear();
  mockDb.seq = 0;

  mockDb.users.set(SUPER_ADMIN_ID, {
    id: SUPER_ADMIN_ID,
    phone: "+919000000001",
    email: "2200032124cseh@gmail.com",
    full_name: "Super Admin",
    role: "admin",
    admin_role: "SUPER_ADMIN",
    is_active: true,
    phone_verified: true,
    driver_status: "NOT_APPLIED",
    driver_rejection_reason: null,
    merchant_status: "NOT_APPLIED",
    merchant_rejection_reason: null,
  });

  mockDb.users.set(REGULAR_ADMIN_ID, {
    id: REGULAR_ADMIN_ID,
    phone: "+919000000010",
    email: "ops.admin@example.com",
    full_name: "Ops Admin",
    role: "admin",
    admin_role: "ADMIN",
    is_active: true,
    phone_verified: true,
    driver_status: "NOT_APPLIED",
    driver_rejection_reason: null,
    merchant_status: "NOT_APPLIED",
    merchant_rejection_reason: null,
  });

  mockDb.users.set(APPLICANT_ID, {
    id: APPLICANT_ID,
    phone: "+919000000050",
    email: "applicant@example.com",
    full_name: "Test Applicant",
    role: "customer",
    admin_role: null,
    is_active: true,
    phone_verified: true,
    driver_status: "NOT_APPLIED",
    driver_rejection_reason: null,
    merchant_status: "NOT_APPLIED",
    merchant_rejection_reason: null,
  });

  mockDb.restaurants.set(REST_ID, {
    id: REST_ID,
    owner_user_id: APPLICANT_ID,
    name: "Test Kitchen",
    area: "Benz Circle",
    address: "MG Road",
    lat: 16.4978,
    lng: 80.6565,
    is_open: true,
  });
}

async function authHeadersFor(userId: string) {
  const row = mockDb.users.get(userId)!;
  const token = await signDevSessionToken({
    id: row.id,
    phone: String(row.phone),
    email: (row.email as string | null) ?? null,
    full_name: (row.full_name as string | null) ?? null,
    role: row.role as "customer" | "driver" | "merchant" | "admin",
    is_active: Boolean(row.is_active),
    phone_verified: Boolean(row.phone_verified),
    driver_status: row.driver_status as
      | "NOT_APPLIED"
      | "PENDING"
      | "APPROVED"
      | "REJECTED"
      | "SUSPENDED",
    driver_rejection_reason: (row.driver_rejection_reason as string | null) ?? null,
    merchant_status: row.merchant_status as
      | "NOT_APPLIED"
      | "PENDING"
      | "APPROVED"
      | "REJECTED"
      | "SUSPENDED",
    merchant_rejection_reason:
      (row.merchant_rejection_reason as string | null) ?? null,
    admin_role: (row.admin_role as "ADMIN" | "SUPER_ADMIN" | null) ?? null,
  });
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}

describe("Sanity check: POST /api/wallet/mock-topup production lockout", () => {
  beforeEach(() => {
    seedBaseUsers();
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("PAYMENT_MODE", "mock");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("DEV_AUTH_SECRET", "partner-test-secret-1234567890");
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rejects mock-topup in NODE_ENV=production even when PAYMENT_MODE=mock", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PAYMENT_MODE", "mock");

    const res = await mockTopUp(
      new Request("http://localhost/api/wallet/mock-topup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount_paise: 50000 }),
      })
    );
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("MOCK_DISABLED");
  });

  it("rejects mock-topup when PAYMENT_MODE is sandbox or live", async () => {
    for (const mode of ["sandbox", "live"]) {
      vi.stubEnv("PAYMENT_MODE", mode);
      const res = await mockTopUp(
        new Request("http://localhost/api/wallet/mock-topup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ amount_paise: 50000 }),
        })
      );
      expect(res.status).toBe(403);
      expect((await res.json()).code).toBe("MOCK_DISABLED");
    }
  });
});

describe("Role-based Customer access, Partner Approval Gating, Super Admin & Admin Management", () => {
  beforeEach(() => {
    seedBaseUsers();
    mockAuthUser = null;
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("NEXT_PUBLIC_DEV_AUTH_BYPASS", "true");
    vi.stubEnv("DEV_AUTH_SECRET", "partner-test-secret-1234567890");
    vi.stubEnv("INITIAL_SUPER_ADMIN_EMAIL", "2200032124cseh@gmail.com");
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  });

  it("allows Customer endpoints immediately for PENDING, REJECTED, SUSPENDED, and APPROVED partners + admins", async () => {
    for (const status of [
      "NOT_APPLIED",
      "PENDING",
      "REJECTED",
      "SUSPENDED",
      "APPROVED",
    ] as const) {
      mockDb.users.get(APPLICANT_ID)!.role = "driver";
      mockDb.users.get(APPLICANT_ID)!.driver_status = status;
      mockDb.users.get(APPLICANT_ID)!.merchant_status = status;

      const headers = await authHeadersFor(APPLICANT_ID);

      const meRes = await getMe(
        new Request("http://localhost/api/me", { headers })
      );
      expect(meRes.status).toBe(200);
      const meJson = await meRes.json();
      expect(meJson.can_use_customer).toBe(true);
      expect(meJson.driver_status).toBe(status);
      expect(meJson.merchant_status).toBe(status);
      expect(meJson.admin_role).toBeNull();

      const ordersRes = await getOrders(
        new Request("http://localhost/api/orders", { headers })
      );
      expect(ordersRes.status).toBe(200);

      const walletRes = await getWallet(
        new Request("http://localhost/api/wallet", { headers })
      );
      expect(walletRes.status).toBe(200);
    }

    const adminHeaders = await authHeadersFor(REGULAR_ADMIN_ID);
    const adminMe = await getMe(
      new Request("http://localhost/api/me", { headers: adminHeaders })
    );
    expect(adminMe.status).toBe(200);
    expect((await adminMe.json()).can_use_customer).toBe(true);
  });

  it("blocks unapproved driver & merchant operational APIs with 403 PARTNER_APPROVAL_REQUIRED", async () => {
    for (const status of [
      "NOT_APPLIED",
      "PENDING",
      "REJECTED",
      "SUSPENDED",
    ] as const) {
      const row = mockDb.users.get(APPLICANT_ID)!;
      row.driver_status = status;
      row.merchant_status = status;
      const headers = await authHeadersFor(APPLICANT_ID);

      const driverChecks = [
        getDriverJobs(
          new Request("http://localhost/api/driver/jobs", { headers })
        ),
        postDriverStatus(
          new Request("http://localhost/api/driver/status", {
            method: "POST",
            headers,
            body: JSON.stringify({ is_online: true }),
          })
        ),
        postDriverLocation(
          new Request("http://localhost/api/driver/location", {
            method: "POST",
            headers,
            body: JSON.stringify({ lat: 16.4971, lng: 80.656 }),
          })
        ),
        verifyQrPayout(
          new Request("http://localhost/api/orders/verify-qr-payout", {
            method: "POST",
            headers,
            body: JSON.stringify({}),
          })
        ),
      ];

      for (const promise of driverChecks) {
        const res = await promise;
        expect(res.status).toBe(403);
        const json = await res.json();
        expect(json.error).toBe("PARTNER_APPROVAL_REQUIRED");
        expect(json.status).toBe(status);
      }

      const merchantChecks = [
        getMerchantOrders(
          new Request("http://localhost/api/merchant/orders", { headers })
        ),
        getMerchantQr(
          new Request("http://localhost/api/merchant/qr", { headers })
        ),
        patchMerchantStatus(
          new Request(
            `http://localhost/api/merchant/restaurants/${REST_ID}/status`,
            {
              method: "PATCH",
              headers,
              body: JSON.stringify({ is_open: false }),
            }
          ),
          { params: Promise.resolve({ id: REST_ID }) }
        ),
      ];

      for (const promise of merchantChecks) {
        const res = await promise;
        expect(res.status).toBe(403);
        const json = await res.json();
        expect(json.error).toBe("PARTNER_APPROVAL_REQUIRED");
        expect(json.status).toBe(status);
      }
    }
  });

  it("blocks PATCH /api/me attempts to edit partner statuses, admin_role, or approval metadata", async () => {
    const headers = await authHeadersFor(APPLICANT_ID);

    for (const payload of [
      { full_name: "Hacker", driver_status: "APPROVED" },
      { full_name: "Hacker", merchant_status: "APPROVED" },
      { full_name: "Hacker", admin_role: "SUPER_ADMIN" },
      { full_name: "Hacker", reviewed_by: SUPER_ADMIN_ID },
      { full_name: "Hacker", rejection_reason: null },
    ]) {
      const res = await patchMe(
        new Request("http://localhost/api/me", {
          method: "PATCH",
          headers,
          body: JSON.stringify(payload),
        })
      );
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("FORBIDDEN_FIELD");
    }
    expect(mockDb.users.get(APPLICANT_ID)!.driver_status).toBe("NOT_APPLIED");
    expect(mockDb.users.get(APPLICANT_ID)!.admin_role).toBeNull();
  });

  it("supports application submission -> signed admin review -> approve / reject (requires reason) / suspend", async () => {
    const applicantHeaders = await authHeadersFor(APPLICANT_ID);
    const adminHeaders = await authHeadersFor(REGULAR_ADMIN_ID);

    // 1. Submit DRIVER application -> status is PENDING (never auto-APPROVED)
    const submitRes = await submitPartnerApplication(
      new Request("http://localhost/api/partner/applications", {
        method: "POST",
        headers: applicantHeaders,
        body: JSON.stringify({
          partner_type: "DRIVER",
          metadata: { vehicle_number: "AP16AB1234" },
          documents: [
            {
              doc_type: "driving_license",
              file_name: "dl.png",
              data_url: SAMPLE_PNG_DATA_URL,
            },
          ],
        }),
      })
    );
    expect(submitRes.status).toBe(201);
    const submitJson = await submitRes.json();
    expect(submitJson.status).toBe("PENDING");
    expect(mockDb.users.get(APPLICANT_ID)!.driver_status).toBe("PENDING");
    const appId = submitJson.application.id as string;

    // 2. ADMIN lists applications with short-lived signed URLs
    const listRes = await getAdminApplications(
      new Request(
        "http://localhost/api/admin/applications?status=PENDING&type=DRIVER",
        { headers: adminHeaders }
      )
    );
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.applications).toHaveLength(1);
    expect(listJson.applications[0].documents_json[0].signed_url).toContain(
      "/storage/v1/object/sign/partner-documents/"
    );

    // 3. REJECT without reason -> 400 VALIDATION_ERROR
    const badReject = await decideAdminApplication(
      new Request(`http://localhost/api/admin/applications/${appId}/decision`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ decision: "REJECT" }),
      }),
      { params: Promise.resolve({ id: appId }) }
    );
    expect(badReject.status).toBe(400);

    // 4. REJECT with reason -> updates status + reviewed_by + reviewed_at
    const rejectRes = await decideAdminApplication(
      new Request(`http://localhost/api/admin/applications/${appId}/decision`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          decision: "REJECT",
          reason: "DL photo is blurry",
        }),
      }),
      { params: Promise.resolve({ id: appId }) }
    );
    expect(rejectRes.status).toBe(200);
    expect(mockDb.users.get(APPLICANT_ID)!.driver_status).toBe("REJECTED");
    expect(mockDb.users.get(APPLICANT_ID)!.driver_rejection_reason).toBe(
      "DL photo is blurry"
    );

    // 5. APPROVE -> unlocks driver workspace
    const approveRes = await decideAdminApplication(
      new Request(`http://localhost/api/admin/applications/${appId}/decision`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ decision: "APPROVE" }),
      }),
      { params: Promise.resolve({ id: appId }) }
    );
    expect(approveRes.status).toBe(200);
    const approveJson = await approveRes.json();
    expect(approveJson.status).toBe("APPROVED");
    expect(approveJson.reviewed_by).toBe(REGULAR_ADMIN_ID);
    expect(mockDb.users.get(APPLICANT_ID)!.driver_status).toBe("APPROVED");

    // 6. Approved driver cannot re-apply (409 ALREADY_APPROVED)
    const reapplyRes = await submitPartnerApplication(
      new Request("http://localhost/api/partner/applications", {
        method: "POST",
        headers: applicantHeaders,
        body: JSON.stringify({
          partner_type: "DRIVER",
          documents: [
            {
              doc_type: "driving_license",
              file_name: "dl.png",
              data_url: SAMPLE_PNG_DATA_URL,
            },
          ],
        }),
      })
    );
    expect(reapplyRes.status).toBe(409);

    // 7. SUSPEND blocks driver again
    const suspendRes = await decideAdminApplication(
      new Request(`http://localhost/api/admin/applications/${appId}/decision`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ decision: "SUSPEND", reason: "Policy review" }),
      }),
      { params: Promise.resolve({ id: appId }) }
    );
    expect(suspendRes.status).toBe(200);
    expect(mockDb.users.get(APPLICANT_ID)!.driver_status).toBe("SUSPENDED");
  });

  it("blocks regular ADMIN from managing admins and blocks SUPER_ADMIN removal or self-deletion", async () => {
    const adminHeaders = await authHeadersFor(REGULAR_ADMIN_ID);
    const superHeaders = await authHeadersFor(SUPER_ADMIN_ID);

    // Regular ADMIN gets 403 on all /api/admin/admins routes
    expect(
      (
        await getAdminAdmins(
          new Request("http://localhost/api/admin/admins", {
            headers: adminHeaders,
          })
        )
      ).status
    ).toBe(403);
    expect(
      (
        await postAdminAdmins(
          new Request("http://localhost/api/admin/admins", {
            method: "POST",
            headers: adminHeaders,
            body: JSON.stringify({ email: "newadmin@example.com" }),
          })
        )
      ).status
    ).toBe(403);
    expect(
      (
        await deleteAdminAdmin(
          new Request(
            `http://localhost/api/admin/admins/${REGULAR_ADMIN_ID}`,
            { method: "DELETE", headers: adminHeaders }
          ),
          { params: Promise.resolve({ idOrEmail: REGULAR_ADMIN_ID }) }
        )
      ).status
    ).toBe(403);

    // SUPER_ADMIN cannot be removed by ID or email
    for (const target of [SUPER_ADMIN_ID, "2200032124cseh@gmail.com"]) {
      const res = await deleteAdminAdmin(
        new Request(
          `http://localhost/api/admin/admins/${encodeURIComponent(target)}`,
          { method: "DELETE", headers: superHeaders }
        ),
        { params: Promise.resolve({ idOrEmail: encodeURIComponent(target) }) }
      );
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("SUPER_ADMIN_PROTECTED");
    }

    // SUPER_ADMIN cannot be self-deleted via DELETE /api/me or POST /api/me/delete-account
    const delMeRes = await deleteMe(
      new Request("http://localhost/api/me", {
        method: "DELETE",
        headers: superHeaders,
        body: JSON.stringify({ confirm: true }),
      })
    );
    expect(delMeRes.status).toBe(400);
    expect((await delMeRes.json()).code).toBe("SUPER_ADMIN_PROTECTED");

    const delPostRes = await deleteAccountPost(
      new Request("http://localhost/api/me/delete-account", {
        method: "POST",
        headers: superHeaders,
        body: JSON.stringify({ confirm: true }),
      })
    );
    expect(delPostRes.status).toBe(400);
    expect((await delPostRes.json()).code).toBe("SUPER_ADMIN_PROTECTED");

    // SUPER_ADMIN promotes existing user & pre-invites a new email, then revokes both
    const promoteRes = await postAdminAdmins(
      new Request("http://localhost/api/admin/admins", {
        method: "POST",
        headers: superHeaders,
        body: JSON.stringify({ email: "applicant@example.com" }),
      })
    );
    expect(promoteRes.status).toBe(200);
    expect(mockDb.users.get(APPLICANT_ID)!.admin_role).toBe("ADMIN");

    const inviteRes = await postAdminAdmins(
      new Request("http://localhost/api/admin/admins", {
        method: "POST",
        headers: superHeaders,
        body: JSON.stringify({ email: "future.admin@example.com" }),
      })
    );
    expect(inviteRes.status).toBe(201);
    expect((await inviteRes.json()).mode).toBe("INVITED_PENDING");

    const revokeExistingRes = await deleteAdminAdmin(
      new Request(`http://localhost/api/admin/admins/${APPLICANT_ID}`, {
        method: "DELETE",
        headers: superHeaders,
      }),
      { params: Promise.resolve({ idOrEmail: APPLICANT_ID }) }
    );
    expect(revokeExistingRes.status).toBe(200);
    expect(mockDb.users.get(APPLICANT_ID)!.admin_role).toBeNull();
    expect(mockDb.users.get(APPLICANT_ID)!.role).toBe("customer");

    const revokeInviteRes = await deleteAdminAdmin(
      new Request(
        "http://localhost/api/admin/admins/future.admin%40example.com",
        { method: "DELETE", headers: superHeaders }
      ),
      { params: Promise.resolve({ idOrEmail: "future.admin%40example.com" }) }
    );
    expect(revokeInviteRes.status).toBe(200);
  });

  it("promotes verified Super Admin email and verified pending admin invites on login (never unverified)", async () => {
    // 1. Pre-invite a new email
    const superHeaders = await authHeadersFor(SUPER_ADMIN_ID);
    await postAdminAdmins(
      new Request("http://localhost/api/admin/admins", {
        method: "POST",
        headers: superHeaders,
        body: JSON.stringify({ email: "invited.ops@example.com" }),
      })
    );

    // 2. Unverified login with that email MUST NOT promote
    const unverifiedUser = await ensureSupabaseUserProfile({
      id: "88888888-8888-4888-8888-888888888801",
      email: "invited.ops@example.com",
      email_verified: false,
    });
    expect(unverifiedUser?.admin_role).toBeNull();
    expect(unverifiedUser?.role).toBe("customer");

    // 3. Verified login with that email promotes to ADMIN and marks invite ACCEPTED
    const verifiedInvited = await ensureSupabaseUserProfile({
      id: "88888888-8888-4888-8888-888888888801",
      email: "invited.ops@example.com",
      email_verified: true,
    });
    expect(verifiedInvited?.admin_role).toBe("ADMIN");
    expect(verifiedInvited?.role).toBe("admin");
    const inviteRow = [...mockDb.admin_invites.values()].find(
      (i) => i.email === "invited.ops@example.com"
    );
    expect(inviteRow?.status).toBe("ACCEPTED");

    // 4. Verified login with INITIAL_SUPER_ADMIN_EMAIL promotes to SUPER_ADMIN
    vi.stubEnv("INITIAL_SUPER_ADMIN_EMAIL", "owner.super@example.com");
    const superUser = await ensureSupabaseUserProfile({
      id: "88888888-8888-4888-8888-888888888899",
      email: "owner.super@example.com",
      email_verified: true,
    });
    expect(superUser?.admin_role).toBe("SUPER_ADMIN");
    expect(superUser?.role).toBe("admin");
    expect(DEV_SEED_USERS.admin.admin_role).toBe("SUPER_ADMIN");
  });
});
