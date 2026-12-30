import { describe, expect, it } from "vitest";
import {
  extractPartnerFormDefaults,
  filterMerchantMenuItems,
  filterMerchantOrdersByOutlet,
  filterMerchantPayoutsByOutlet,
  formatSignedLedgerPaise,
  mergePartnerDocumentsForSubmit,
  resolveItemVegStatus,
  shouldGoOfflineAfterDelivery,
} from "@/lib/partner-helpers";

describe("Batch 5 partner helpers", () => {
  it("formatSignedLedgerPaise formats negative, positive, and zero amounts without +-", () => {
    const debit = formatSignedLedgerPaise(-12550);
    expect(debit.isNegative).toBe(true);
    expect(debit.isPositive).toBe(false);
    expect(debit.text.startsWith("-₹")).toBe(true);
    expect(debit.text).not.toContain("+-");

    const credit = formatSignedLedgerPaise(4500);
    expect(credit.isPositive).toBe(true);
    expect(credit.isNegative).toBe(false);
    expect(credit.text.startsWith("+₹")).toBe(true);

    const zero = formatSignedLedgerPaise(0);
    expect(zero.isNegative).toBe(false);
    expect(zero.isPositive).toBe(false);
    expect(zero.text.startsWith("₹")).toBe(true);
  });

  it("extractPartnerFormDefaults normalizes DRIVER and MERCHANT metadata_json", () => {
    expect(
      extractPartnerFormDefaults("DRIVER", { vehicle_number: "  ap16ab1234  " })
    ).toEqual({
      vehicleNumber: "AP16AB1234",
      businessName: "",
      fssaiNumber: "",
    });

    expect(
      extractPartnerFormDefaults("MERCHANT", {
        restaurant_name: "  Sri Lakshmi Tiffins ",
        fssai_number: " 20126132003794 ",
      })
    ).toEqual({
      vehicleNumber: "",
      businessName: "Sri Lakshmi Tiffins",
      fssaiNumber: "20126132003794",
    });

    expect(
      extractPartnerFormDefaults("MERCHANT", {
        business_name: "Annapurna Kitchen",
      })
    ).toEqual({
      vehicleNumber: "",
      businessName: "Annapurna Kitchen",
      fssaiNumber: "",
    });

    expect(extractPartnerFormDefaults("DRIVER", null)).toEqual({
      vehicleNumber: "",
      businessName: "",
      fssaiNumber: "",
    });
  });

  it("mergePartnerDocumentsForSubmit retains existing docs, replaces overrides, and omits removed docs", () => {
    const merged = mergePartnerDocumentsForSubmit({
      selectedFiles: {
        driving_license: {
          doc_type: "driving_license",
          file_name: "dl-new.jpg",
          content_type: "image/jpeg",
          data_url: "data:image/jpeg;base64,AAA",
        },
      },
      existingDocs: [
        {
          doc_type: "driving_license",
          storage_ref: "partner-docs/u1/old-dl.jpg",
          file_name: "dl-old.jpg",
          content_type: "image/jpeg",
        },
        {
          doc_type: "govt_id",
          storage_ref: "partner-docs/u1/aadhaar.pdf",
          file_name: "aadhaar.pdf",
          content_type: "application/pdf",
        },
        {
          doc_type: "vehicle_rc",
          storage_ref: "partner-docs/u1/rc.jpg",
          file_name: "rc.jpg",
          content_type: "image/jpeg",
        },
      ],
      removedDocTypes: new Set(["vehicle_rc"]),
    });

    expect(merged).toEqual([
      {
        doc_type: "driving_license",
        file_name: "dl-new.jpg",
        content_type: "image/jpeg",
        data_url: "data:image/jpeg;base64,AAA",
      },
      {
        doc_type: "govt_id",
        file_name: "aadhaar.pdf",
        content_type: "application/pdf",
        storage_ref: "partner-docs/u1/aadhaar.pdf",
      },
    ]);
  });

  it("shouldGoOfflineAfterDelivery only triggers when both toggle and completion succeeded", () => {
    expect(shouldGoOfflineAfterDelivery(true, true)).toBe(true);
    expect(shouldGoOfflineAfterDelivery(true, false)).toBe(false);
    expect(shouldGoOfflineAfterDelivery(false, true)).toBe(false);
    expect(shouldGoOfflineAfterDelivery(false, false)).toBe(false);
  });

  it("filters merchant orders and payouts strictly by selected outlet", () => {
    const orders = [
      { id: "o1", restaurant_id: "r1" },
      { id: "o2", restaurant_id: "r2" },
      { id: "o3", restaurant_id: "r1" },
    ];
    expect(filterMerchantOrdersByOutlet(orders, "r1")).toHaveLength(2);
    expect(filterMerchantOrdersByOutlet(orders, "r2")).toEqual([
      { id: "o2", restaurant_id: "r2" },
    ]);
    expect(filterMerchantOrdersByOutlet(orders, "")).toHaveLength(3);

    const payouts = [
      { id: "p1", order_id: "o1", recipient_id: "r1" },
      { id: "p2", order_id: "o2", recipient_id: "r2" },
      { id: "p3", order_id: "o3", recipient_id: null },
    ];
    const r1Orders = new Set(["o1", "o3"]);
    expect(
      filterMerchantPayoutsByOutlet(payouts, "r1", r1Orders).map((p) => p.id)
    ).toEqual(["p1", "p3"]);
    expect(
      filterMerchantPayoutsByOutlet(payouts, "r2", new Set(["o2"])).map(
        (p) => p.id
      )
    ).toEqual(["p2"]);
  });

  it("resolveItemVegStatus returns null for unknown items instead of defaulting to Veg", () => {
    const vegMap = new Map<string, boolean>([
      ["masala dosa", true],
      ["chicken biryani", false],
    ]);

    expect(resolveItemVegStatus(vegMap, "  Masala Dosa ")).toBe(true);
    expect(resolveItemVegStatus(vegMap, "Chicken Biryani")).toBe(false);
    expect(resolveItemVegStatus(vegMap, "Mystery Dish")).toBeNull();
    expect(resolveItemVegStatus(vegMap, "")).toBeNull();
  });

  it("filterMerchantMenuItems filters by search query and category", () => {
    const items = [
      { name: "Masala Dosa", category: "Tiffins" },
      { name: "Pesarattu", category: "Tiffins" },
      { name: "Chicken Dum Biryani", category: "Biryani" },
    ];

    expect(
      filterMerchantMenuItems(items, { category: "Tiffins" })
    ).toHaveLength(2);
    expect(
      filterMerchantMenuItems(items, { category: "ALL", search: "biryani" })
    ).toHaveLength(1);
    expect(
      filterMerchantMenuItems(items, { category: "Tiffins", search: "biryani" })
    ).toHaveLength(0);
  });
});
