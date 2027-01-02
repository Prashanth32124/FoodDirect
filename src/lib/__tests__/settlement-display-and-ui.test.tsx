import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  AdminSettlementsTable,
  PayuSettlementSyncBanner,
  type SettlementSplitItem,
} from "@/components/admin/AdminRestaurantSettlementsSection";
import {
  DriverPickupQrCard,
  type DriverPickupQrOrderLike,
} from "@/components/driver/DriverPickupQrCard";
import {
  getPreScanSettlementCopy,
  getSettlementStatusCopy,
  isPayuSplitReleaseConfirmed,
  isQrAlreadyScannedOrPaid,
  resolveEffectiveSettlementMode,
} from "@/lib/settlement-display";

const NOOP = () => {};

function renderCard(
  order: DriverPickupQrOrderLike,
  opts?: { devBypassEnabled?: boolean }
): string {
  return renderToStaticMarkup(
    <DriverPickupQrCard
      activeOrder={order}
      scannerOpen={false}
      busy={false}
      hasMultipleCameras={false}
      qrFacingMode="environment"
      scannerError={null}
      devBypassEnabled={opts?.devBypassEnabled ?? true}
      qrInput="FDQR1:sample"
      qrTimeoutRefId={null}
      onOpenScanner={NOOP}
      onToggleCamera={NOOP}
      onCloseScanner={NOOP}
      onQrInputChange={NOOP}
      onVerifyManualQr={NOOP}
    />
  );
}

describe("Repo-wide honest settlement copy & post-scan CTA hiding", () => {
  const RESTAURANTS = [
    {
      name: "Sri Lakshmi Tiffin Center",
      settlement_mode: "ledger_manual",
      payu_child_merchant_key: null,
      payout_upi_id: "srilakshmi@okaxis",
      payout_bank_last4: null,
      payout_ifsc: null,
      expectedDest: "UPI srilakshmi@okaxis",
    },
    {
      name: "Godavari Homely Andhra Mess",
      settlement_mode: "ledger_manual",
      payu_child_merchant_key: null,
      payout_upi_id: null,
      payout_bank_last4: "4321",
      payout_ifsc: "hdfc0001234",
      expectedDest: "Bank XXXX4321 (HDFC0001234)",
    },
    {
      name: "Vijayawada Spice Biryani",
      settlement_mode: "payu_split",
      payu_child_merchant_key: null,
      payout_upi_id: null,
      payout_bank_last4: null,
      payout_ifsc: null,
      expectedDest: "saved payout UPI / bank details",
    },
  ];

  it("shows honest manual-ledger copy across every restaurant when ledger_manual or missing child key", () => {
    for (const rest of RESTAURANTS) {
      expect(resolveEffectiveSettlementMode(rest)).toBe("ledger_manual");
      expect(
        isPayuSplitReleaseConfirmed({
          ...rest,
          payu_split_ref: "SPLIT_REF_SHOULD_IGNORE",
        })
      ).toBe(false);

      const pre = getPreScanSettlementCopy({
        ...rest,
        amount_paise: 18500,
      });
      expect(pre.effectiveMode).toBe("ledger_manual");
      expect(pre.driverSubtitle).toContain("/admin/finance");
      expect(pre.driverSubtitle).toContain("UTR pending");
      expect(pre.driverSubtitle).toContain(rest.expectedDest);
      expect(pre.driverSubtitle.toLowerCase()).not.toContain("instant");
      expect(pre.driverSubtitle.toLowerCase()).not.toContain("payu split");
      expect(pre.merchantQrHint).toContain(rest.expectedDest);
      expect(pre.standeeStep3).toContain("/admin/finance");

      const post = getSettlementStatusCopy({
        ...rest,
        restaurant_status: "RELEASED_ON_QR_SCAN",
        payu_split_ref: "SPLIT_REF_IGNORED",
        amount_paise: 18500,
      });
      expect(post.effectiveMode).toBe("ledger_manual");
      expect(post.isSplitReleaseConfirmed).toBe(false);
      expect(post.isPendingUtr).toBe(true);
      expect(post.detail).toContain("Queued for manual settlement");
      expect(post.detail).toContain("/admin/finance");
      expect(post.detail).toContain("UTR pending");
      expect(post.detail).toContain(rest.expectedDest);
      expect(post.detail.toLowerCase()).not.toContain("payu split");
      expect(post.detail.toLowerCase()).not.toContain("paid instantly");
    }
  });

  it("shows PayU Split release wording ONLY when settlement_mode === payu_split, child key is present, AND payu_split_ref is present", () => {
    // Missing payu_split_ref => verify with PayU before paying
    const withoutRef = getSettlementStatusCopy({
      settlement_mode: "payu_split",
      has_payu_child_merchant_key: true,
      payu_split_ref: null,
      restaurant_status: "PAYU_RELEASE_REQUESTED",
      payout_upi_id: "kitchen@upi",
    });
    expect(withoutRef.isSplitReleaseConfirmed).toBe(false);
    expect(withoutRef.detail).toContain("Release unconfirmed");
    expect(withoutRef.isPendingUtr).toBe(false);

    // Empty/whitespace payu_split_ref => verify with PayU before paying
    const emptyRef = getSettlementStatusCopy({
      settlement_mode: "payu_split",
      has_payu_child_merchant_key: true,
      payu_split_ref: "   ",
      restaurant_status: "PAYU_RELEASE_REQUESTED",
    });
    expect(emptyRef.isSplitReleaseConfirmed).toBe(false);

    // Valid mode + child key + non-empty payu_split_ref => confirmed split wording
    const confirmed = getSettlementStatusCopy({
      settlement_mode: "payu_split",
      has_payu_child_merchant_key: true,
      payu_split_ref: "FD-SP01_REST",
      restaurant_status: "PAYU_RELEASE_REQUESTED",
    });
    expect(confirmed.isSplitReleaseConfirmed).toBe(true);
    expect(confirmed.badgeLabel).toBe("PayU Split Release Requested");
    expect(confirmed.detail).toContain("FD-SP01_REST");
    expect(confirmed.refLabel).toBe("Split Ref: FD-SP01_REST");
  });

  it("shows scan CTA before pickup QR scan and hides all scan CTAs after scan/release/settle across every restaurant", () => {
    for (const rest of RESTAURANTS) {
      const preScanOrder: DriverPickupQrOrderLike = {
        id: "ord-pre",
        order_code: "FD-PRE01",
        status: "DRIVER_AT_RESTAURANT",
        food_base_paise: 12000,
        food_subtotal_paise: 12600,
        qr_scanned_at: null,
        pickup_bill_photo_url: null,
        settlement_split: {
          restaurant_status: "HELD_PENDING_PICKUP",
          restaurant_amount_paise: 12000,
        },
        restaurant: {
          name: rest.name,
          settlement_mode: rest.settlement_mode,
          has_payu_child_merchant_key: false,
          payout_upi_id: rest.payout_upi_id,
          payout_bank_last4: rest.payout_bank_last4,
          payout_ifsc: rest.payout_ifsc,
        },
      };

      const preHtml = renderCard(preScanOrder);
      expect(preHtml).toContain('data-testid="pickup-qr-scan-cta"');
      expect(preHtml).toContain('data-testid="pickup-qr-manual-verify-cta"');
      expect(preHtml).not.toContain('data-testid="pickup-qr-readonly-receipt"');
      expect(preHtml).toContain("/admin/finance");
      expect(preHtml).toContain("UTR pending");
      expect(preHtml).not.toContain("Paid Instantly");

      const postScanVariants: Array<Partial<DriverPickupQrOrderLike>> = [
        { status: "QR_SCANNED_PAID" },
        {
          status: "DRIVER_AT_RESTAURANT",
          settlement_split: {
            restaurant_status: "RELEASED_ON_QR_SCAN",
            restaurant_amount_paise: 12000,
          },
        },
        {
          status: "DRIVER_AT_RESTAURANT",
          settlement_split: {
            restaurant_status: "PAYU_RELEASE_REQUESTED",
            restaurant_amount_paise: 12000,
            payu_split_ref: null,
          },
        },
        {
          status: "DRIVER_AT_RESTAURANT",
          settlement_split: {
            restaurant_status: "SETTLED",
            restaurant_amount_paise: 12000,
            settlement_utr: "UTR99887766",
            settled_at: "2027-01-01T10:30:00.000Z",
          },
        },
      ];

      for (const variant of postScanVariants) {
        const html = renderCard({ ...preScanOrder, ...variant });
        expect(html).not.toContain('data-testid="pickup-qr-scan-cta"');
        expect(html).not.toContain('data-testid="pickup-qr-manual-verify-cta"');
        expect(html).toContain('data-testid="pickup-qr-readonly-receipt"');
        expect(html).not.toContain("Paid Instantly");
        if (variant.settlement_split?.restaurant_status === "SETTLED") {
          expect(html).toContain("UTR99887766");
          expect(html).toContain("Settled");
        } else if (variant.settlement_split?.restaurant_status === "PAYU_RELEASE_REQUESTED") {
          expect(html).toContain("PayU verification required");
        } else {
          expect(html).toContain("UTR pending");
          expect(html).toContain("/admin/finance");
        }
      }
    }
  });

  it("isQrAlreadyScannedOrPaid detects all post-scan and settled states", () => {
    expect(
      isQrAlreadyScannedOrPaid({
        orderStatus: "DRIVER_AT_RESTAURANT",
        splitStatus: "HELD_PENDING_PICKUP",
      })
    ).toBe(false);
    expect(
      isQrAlreadyScannedOrPaid({ orderStatus: "QR_SCANNED_PAID" })
    ).toBe(true);
    expect(
      isQrAlreadyScannedOrPaid({ splitStatus: "RELEASED_ON_QR_SCAN" })
    ).toBe(true);
    expect(
      isQrAlreadyScannedOrPaid({ splitStatus: "PAYU_RELEASE_REQUESTED" })
    ).toBe(true);
    expect(
      isQrAlreadyScannedOrPaid({ splitStatus: "SETTLED" })
    ).toBe(true);
    expect(
      isQrAlreadyScannedOrPaid({ payoutStatus: "MANUAL_PAID" })
    ).toBe(true);
    expect(
      isQrAlreadyScannedOrPaid({ qrScannedAt: "2027-01-01T10:00:00.000Z" })
    ).toBe(true);
  });

  it("renders multi-restaurant /admin/finance settlements rows with honest status, payout details, UTR, and settled_at", () => {
    const rows: SettlementSplitItem[] = [
      {
        id: "s1",
        order_id: "o1",
        order_code: "FD-A101",
        order_status: "DELIVERED",
        restaurant_id: "r1",
        restaurant_name: "Sri Lakshmi Tiffin Center",
        restaurant_area: "Benz Circle",
        settlement_mode: "ledger_manual",
        has_payu_child_merchant_key: false,
        payout_upi_id: "srilakshmi@okaxis",
        payout_bank_last4: null,
        payout_ifsc: null,
        payout_account_holder: "Lakshmi Foods",
        gross_total_paise: 15000,
        restaurant_amount_paise: 11000,
        driver_delivery_paise: 3000,
        driver_tip_paise: 500,
        platform_fee_paise: 500,
        restaurant_status: "RELEASED_ON_QR_SCAN",
        driver_status: "CREDITED_TO_WALLET",
        qr_scanned_at: "2027-01-01T09:00:00.000Z",
        qr_scan_distance_m: 18,
        qr_proximity_flagged: false,
        payu_split_ref: null,
        settled_at: null,
        settlement_utr: null,
        updated_at: "2027-01-01T09:00:00.000Z",
      },
      {
        id: "s2",
        order_id: "o2",
        order_code: "FD-B202",
        order_status: "DELIVERED",
        restaurant_id: "r2",
        restaurant_name: "Godavari Mess",
        restaurant_area: "Labbipet",
        settlement_mode: "ledger_manual",
        has_payu_child_merchant_key: false,
        payout_upi_id: null,
        payout_bank_last4: "8899",
        payout_ifsc: "SBIN0004321",
        payout_account_holder: "Godavari Kitchens",
        gross_total_paise: 20000,
        restaurant_amount_paise: 16000,
        driver_delivery_paise: 3500,
        driver_tip_paise: 0,
        platform_fee_paise: 500,
        restaurant_status: "SETTLED",
        driver_status: "CREDITED_TO_WALLET",
        qr_scanned_at: "2027-01-01T08:00:00.000Z",
        qr_scan_distance_m: 22,
        qr_proximity_flagged: false,
        payu_split_ref: null,
        settled_at: "2027-01-01T12:00:00.000Z",
        settlement_utr: "UTR202701018899",
        updated_at: "2027-01-01T12:00:00.000Z",
      },
    ];

    const html = renderToStaticMarkup(<AdminSettlementsTable items={rows} />);
    expect(html).toContain("Sri Lakshmi Tiffin Center");
    expect(html).toContain("UPI srilakshmi@okaxis");
    expect(html).toContain("Queued for Manual Settlement");
    expect(html).toContain("UTR pending");
    expect(html).toContain("Mark Settled (UTR)");

    expect(html).toContain("Godavari Mess");
    expect(html).toContain("Bank XXXX8899 (SBIN0004321)");
    expect(html).toContain("UTR202701018899");
    expect(html).toContain("Settled:");
    expect(html).toContain("Ledger Manual");
  });

  it("renders PayuSettlementSyncBanner and flags FD-2V6Y8A when outgoing UTR matches customer PayU ref", () => {
    const bannerHtml = renderToStaticMarkup(
      <PayuSettlementSyncBanner
        summary={{
          api_configured: true,
          flagged_customer_ref_count: 1,
          last_run: {
            id: "run-1",
            trigger_source: "CRON",
            status: "API_UNAVAILABLE",
            date_ist: "2027-01-02",
            fetched_count: 0,
            matched_orders_count: 0,
            gateway_utrs_recorded: 0,
            merchant_utrs_recorded: 0,
            http_status: 403,
            message: "PayU settlement API returned HTTP 403. Manual ledger continues safely.",
            finished_at: "2027-01-02T03:00:00.000Z",
          },
        }}
        syncing={false}
        onSyncNow={NOOP}
      />
    );
    expect(bannerHtml).toContain("API_UNAVAILABLE");
    expect(bannerHtml).toContain("CRON");
    expect(bannerHtml).toContain("Last synced:");
    expect(bannerHtml).toContain("Sync PayU Now");
    expect(bannerHtml).toContain("1 settled row matches customer PayU ref");

    const rows: SettlementSplitItem[] = [
      {
        id: "s-2v6y8a",
        order_id: "o-2v6y8a",
        order_code: "FD-2V6Y8A",
        order_status: "DELIVERED",
        customer_payu_payment_id: "32634312755",
        restaurant_id: "r-naresh",
        restaurant_name: "Naresh Pani Puri",
        restaurant_area: "Benz Circle",
        settlement_mode: "ledger_manual",
        has_payu_child_merchant_key: false,
        payout_upi_id: "pasupuletinaveenkumar@ybl",
        payout_bank_last4: null,
        payout_ifsc: null,
        payout_account_holder: "Naresh",
        gross_total_paise: 9056,
        restaurant_amount_paise: 6000,
        driver_delivery_paise: 2500,
        driver_tip_paise: 0,
        platform_fee_paise: 556,
        restaurant_status: "SETTLED",
        driver_status: "CREDITED_TO_WALLET",
        qr_scanned_at: "2027-01-01T14:00:00.000Z",
        qr_scan_distance_m: 12,
        qr_proximity_flagged: false,
        payu_split_ref: null,
        settled_at: "2027-01-01T15:18:36.654Z",
        settlement_utr: "32634312755",
        gateway_payment_id: "32634312755",
        gateway_settlement_utr: null,
        gateway_settlement_status: "PENDING",
        outgoing_utr_source: null,
        outgoing_utr_matches_customer_ref: true,
        updated_at: "2027-01-01T15:18:36.654Z",
      },
    ];
    const tableHtml = renderToStaticMarkup(<AdminSettlementsTable items={rows} />);
    expect(tableHtml).toContain("Customer / Gateway");
    expect(tableHtml).toContain("Outgoing Payout");
    expect(tableHtml).toContain("PayU ID: 32634312755");
    expect(tableHtml).toContain("Inbound UTR pending");
    expect(tableHtml).toContain('data-testid="outgoing-utr-mismatch-badge"');
    expect(tableHtml).toContain("Matches Customer PayU Ref — Verify Outgoing Payout UTR");
  });
});
