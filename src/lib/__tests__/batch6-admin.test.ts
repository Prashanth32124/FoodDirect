import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  buildAdminOrdersQueryParams,
  buildRefundResolvePayload,
  canTriggerRefundAction,
  filterFinancePayouts,
  filterPartnerApplications,
  filterSupportEscalations,
  filterSupportRefundTickets,
  isRefundTicketResolved,
  paginateItems,
} from "@/lib/admin-helpers";

const mockRequireRole = vi.fn();
const mockCreateAdminClient = vi.fn();

vi.mock("@/lib/auth", () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
  authErrorResponse: (err: unknown) =>
    new Response(JSON.stringify({ error: String(err) }), { status: 500 }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => mockCreateAdminClient(),
}));

vi.mock("@/lib/storage/evidence", () => ({
  signOrderEvidencePhotos: async (_admin: unknown, row: unknown) => row,
}));

describe("Batch 6 admin helpers", () => {
  it("isRefundTicketResolved identifies finalized statuses only", () => {
    expect(isRefundTicketResolved("CREDITED")).toBe(true);
    expect(isRefundTicketResolved("REJECTED")).toBe(true);
    expect(isRefundTicketResolved("credited")).toBe(true);

    expect(isRefundTicketResolved("OPEN")).toBe(false);
    expect(isRefundTicketResolved("PENDING")).toBe(false);
    expect(isRefundTicketResolved("APPROVED")).toBe(false);
    expect(isRefundTicketResolved("INITIATED")).toBe(false);
    expect(isRefundTicketResolved("PROCESSING")).toBe(false);
  });

  it("canTriggerRefundAction guards resolved tickets and requires RRN for source refunds", () => {
    for (const status of ["CREDITED", "REJECTED"]) {
      for (const action of [
        "ASSIGN_FAULT_ONLY",
        "APPROVE",
        "REFUND_WALLET",
        "REFUND_SOURCE",
        "MARK_CREDITED",
        "REJECT",
      ] as const) {
        expect(canTriggerRefundAction(status, action, "UTR123456")).toEqual({
          allowed: false,
          reason: "Ticket is already resolved.",
        });
      }
    }

    expect(canTriggerRefundAction("OPEN", "REFUND_SOURCE", "   ").allowed).toBe(
      false
    );
    expect(
      canTriggerRefundAction("OPEN", "REFUND_SOURCE", "UTR987654321").allowed
    ).toBe(true);
    expect(canTriggerRefundAction("OPEN", "REFUND_WALLET").allowed).toBe(true);
    expect(canTriggerRefundAction("OPEN", "ASSIGN_FAULT_ONLY").allowed).toBe(
      true
    );
  });

  it("buildRefundResolvePayload builds clean payloads for ASSIGN_FAULT_ONLY, REFUND_SOURCE, and REJECT", () => {
    expect(
      buildRefundResolvePayload({
        action: "ASSIGN_FAULT_ONLY",
        faultParty: "RESTAURANT",
        rrnNumber: "SHOULD_BE_EXCLUDED",
        notes: "  Missing chutney box  ",
      })
    ).toEqual({
      action: "ASSIGN_FAULT_ONLY",
      fault_party: "RESTAURANT",
      notes: "Missing chutney box",
    });

    expect(
      buildRefundResolvePayload({
        action: "REFUND_SOURCE",
        faultParty: "RIDER",
        rrnNumber: "  RRN123456  ",
        notes: "   ",
      })
    ).toEqual({
      action: "REFUND_SOURCE",
      fault_party: "RIDER",
      rrn_number: "RRN123456",
    });

    expect(
      buildRefundResolvePayload({
        action: "REJECT",
        notes: "  No evidence of damaged seal  ",
      })
    ).toEqual({
      action: "REJECT",
      notes: "No evidence of damaged seal",
    });
  });

  it("buildAdminOrdersQueryParams handles defaults, clamping, search, and offset", () => {
    expect(buildAdminOrdersQueryParams({ status: "ALL", offset: 0 })).toBe(
      "limit=50"
    );
    expect(
      buildAdminOrdersQueryParams({
        status: "OUT_FOR_DELIVERY",
        search: "  FD-1024  ",
        limit: 250,
        offset: 50,
      })
    ).toBe("status=OUT_FOR_DELIVERY&search=FD-1024&limit=100&offset=50");
    expect(
      buildAdminOrdersQueryParams({ status: "ACTIVE", limit: -5, offset: -1 })
    ).toBe("status=ACTIVE&limit=1");
  });

  it("filters refund tickets, escalations, partner applications, and finance payouts cleanly", () => {
    const refundTickets = [
      {
        status: "OPEN",
        priority: 1,
        issue_type: "MISSING_ITEM",
        rrn_number: null,
        order: { order_code: "FD-101" },
        customer: { full_name: "Asha", phone: "+919000000001" },
        driver: { full_name: "Ravi", phone: "+919000000002" },
      },
      {
        status: "CREDITED",
        priority: 2,
        issue_type: "SPILLAGE",
        rrn_number: "RRN778899",
        order: { order_code: "FD-202" },
        customer: { full_name: "Kiran", phone: "+919000000003" },
        driver: null,
      },
    ];
    expect(
      filterSupportRefundTickets(refundTickets, { status: "OPEN" })
    ).toHaveLength(1);
    expect(
      filterSupportRefundTickets(refundTickets, {
        status: "CREDITED",
        priority: "P2",
        search: "rrn778",
      })
    ).toHaveLength(1);
    expect(
      filterSupportRefundTickets(refundTickets, { search: "ravi" })
    ).toHaveLength(1);

    const escalations = [
      {
        status: "OPEN",
        priority: 1,
        category: "OTP_DEADLOCK",
        summary: "Customer unreachable at gate",
        order: { order_code: "FD-303" },
        reporter: { full_name: "Suresh", phone: "+919111111111" },
      },
      {
        status: "FORCE_CLOSED",
        priority: 2,
        category: "DELAY",
        summary: "Resolved late delivery",
        order: { order_code: "FD-404" },
        reporter: { full_name: "Meena", phone: "+919222222222" },
      },
    ];
    expect(
      filterSupportEscalations(escalations, { status: "OPEN", priority: "P1" })
    ).toHaveLength(1);
    expect(
      filterSupportEscalations(escalations, {
        status: "RESOLVED",
        search: "meena",
      })
    ).toHaveLength(1);

    const apps = [
      {
        full_name: "Venkat Rao",
        phone: "+919333333333",
        email: "venkat@example.com",
        driver_vehicle_number: "AP16AB1234",
        merchant_restaurant_name: null,
        merchant_area: null,
      },
      {
        full_name: "Annapurna Kitchen",
        phone: "+919444444444",
        email: "kitchen@example.com",
        driver_vehicle_number: null,
        merchant_restaurant_name: "Annapurna Tiffins",
        merchant_area: "Labbipet",
      },
    ];
    expect(filterPartnerApplications(apps, "ap16ab")).toHaveLength(1);
    expect(filterPartnerApplications(apps, "labbipet")).toHaveLength(1);
    expect(filterPartnerApplications(apps, "")).toHaveLength(2);

    const payouts = [
      {
        order_code: "FD-501",
        restaurant_name: "Spicy Hub",
        pg_transfer_ref: "UTR111",
        status: "SUCCESS",
      },
      {
        order_code: "FD-502",
        restaurant_name: "Dosa Plaza",
        pg_transfer_ref: null,
        status: "FAILED",
      },
    ];
    expect(
      filterFinancePayouts(payouts, { status: "FAILED" })
    ).toHaveLength(1);
    expect(
      filterFinancePayouts(payouts, { status: "ALL", search: "utr111" })
    ).toHaveLength(1);
  });

  it("paginateItems slices cleanly and reports remaining count", () => {
    const data = Array.from({ length: 45 }, (_, i) => i);
    const page1 = paginateItems(data, 20);
    expect(page1.items).toHaveLength(20);
    expect(page1.hasMore).toBe(true);
    expect(page1.remaining).toBe(25);

    const page3 = paginateItems(data, 60);
    expect(page3.items).toHaveLength(45);
    expect(page3.hasMore).toBe(false);
    expect(page3.remaining).toBe(0);
  });
});

describe("GET /api/admin/orders pagination compatibility", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireRole.mockResolvedValue({ id: "admin-1", role: "admin" });
  });

  it("uses .limit(limit + 1) when offset=0 and returns has_more", async () => {
    const limitSpy = vi.fn();
    const rangeSpy = vi.fn();

    const makeOrder = (i: number) => ({
      id: `order-${i}`,
      order_code: `FD-${i}`,
      customer_id: "cust-1",
      restaurant_id: "rest-1",
      driver_id: null,
      status: "DELIVERED",
      delivery_address: "Benz Circle",
      distance_meters: 1000,
      food_subtotal_paise: 10000,
      delivery_fee_paise: 2000,
      platform_fee_paise: 500,
      wallet_used_paise: 0,
      upi_paid_paise: 12500,
      total_paise: 12500,
      cancel_stage: null,
      qr_scanned_at: null,
      created_at: "2026-12-30T10:00:00.000Z",
      updated_at: "2026-12-30T10:15:00.000Z",
    });

    mockCreateAdminClient.mockReturnValue({
      from: (table: string) => {
        if (table === "orders") {
          const builder = {
            select: () => builder,
            order: () => builder,
            in: () => builder,
            eq: () => builder,
            ilike: () => builder,
            limit: (n: number) => {
              limitSpy(n);
              return Promise.resolve({
                data: [makeOrder(1), makeOrder(2), makeOrder(3)],
                error: null,
              });
            },
            range: (from: number, to: number) => {
              rangeSpy(from, to);
              return Promise.resolve({
                data: [makeOrder(3)],
                error: null,
              });
            },
          };
          return builder;
        }
        return {
          select: () => ({
            in: () => {
              if (table === "payout_transfers") {
                return {
                  eq: () => ({
                    order: () => Promise.resolve({ data: [], error: null }),
                  }),
                };
              }
              return Promise.resolve({ data: [], error: null });
            },
          }),
        };
      },
    });

    const { GET } = await import("@/app/api/admin/orders/route");

    const res1 = await GET(
      new Request("https://food-direct-rosy.vercel.app/api/admin/orders?limit=2")
    );
    const json1 = (await res1.json()) as { orders: unknown[]; has_more: boolean };
    expect(limitSpy).toHaveBeenCalledWith(3);
    expect(rangeSpy).not.toHaveBeenCalled();
    expect(json1.orders).toHaveLength(2);
    expect(json1.has_more).toBe(true);

    const res2 = await GET(
      new Request(
        "https://food-direct-rosy.vercel.app/api/admin/orders?limit=2&offset=2"
      )
    );
    const json2 = (await res2.json()) as { orders: unknown[]; has_more: boolean };
    expect(rangeSpy).toHaveBeenCalledWith(2, 4);
    expect(json2.orders).toHaveLength(1);
    expect(json2.has_more).toBe(false);
  });
});
