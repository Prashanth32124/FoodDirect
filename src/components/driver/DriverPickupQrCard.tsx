"use client";

import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Phone,
  QrCode,
  RefreshCw,
  X,
} from "lucide-react";
import { formatINR } from "@/lib/money";
import {
  getPreScanSettlementCopy,
  getSettlementStatusCopy,
  isQrAlreadyScannedOrPaid,
} from "@/lib/settlement-display";
import {
  ESCALATION_DESK_PHONE,
  ESCALATION_DESK_TEL,
} from "@/lib/support-constants";

export interface DriverPickupQrOrderLike {
  id: string;
  order_code: string;
  status: string;
  food_base_paise?: number | null;
  food_subtotal_paise: number;
  qr_scanned_at?: string | null;
  pickup_bill_photo_url?: string | null;
  payout_transfer_ref?: string | null;
  payout_status?: string | null;
  settlement_split?: {
    restaurant_status: string;
    driver_status?: string | null;
    restaurant_amount_paise?: number | null;
    driver_delivery_paise?: number | null;
    driver_tip_paise?: number | null;
    qr_scanned_at?: string | null;
    payu_split_ref?: string | null;
    settlement_utr?: string | null;
    settled_at?: string | null;
  } | null;
  restaurant?: {
    name?: string | null;
    settlement_mode?: string | null;
    has_payu_child_merchant_key?: boolean | null;
    payout_upi_id?: string | null;
    payout_bank_last4?: string | null;
    payout_ifsc?: string | null;
  } | null;
}

export interface DriverPickupQrCardProps {
  activeOrder: DriverPickupQrOrderLike;
  scannerOpen: boolean;
  busy: boolean;
  hasMultipleCameras: boolean;
  qrFacingMode: "environment" | "user";
  scannerError: string | null;
  devBypassEnabled: boolean;
  qrInput: string;
  qrTimeoutRefId: string | null;
  onOpenScanner: () => void;
  onToggleCamera: () => void;
  onCloseScanner: () => void;
  onQrInputChange: (val: string) => void;
  onVerifyManualQr: () => void;
}

export function DriverPickupQrCard({
  activeOrder,
  scannerOpen,
  busy,
  hasMultipleCameras,
  qrFacingMode,
  scannerError,
  devBypassEnabled,
  qrInput,
  qrTimeoutRefId,
  onOpenScanner,
  onToggleCamera,
  onCloseScanner,
  onQrInputChange,
  onVerifyManualQr,
}: DriverPickupQrCardProps) {
  const split = activeOrder.settlement_split ?? null;
  const rest = activeOrder.restaurant ?? null;
  const foodAmountPaise =
    typeof split?.restaurant_amount_paise === "number" &&
    split.restaurant_amount_paise > 0
      ? split.restaurant_amount_paise
      : typeof activeOrder.food_base_paise === "number" &&
          activeOrder.food_base_paise > 0
        ? activeOrder.food_base_paise
        : activeOrder.food_subtotal_paise;

  const alreadyScanned = isQrAlreadyScannedOrPaid({
    orderStatus: activeOrder.status,
    qrScannedAt: activeOrder.qr_scanned_at ?? split?.qr_scanned_at ?? null,
    splitStatus: split?.restaurant_status ?? null,
    payoutStatus: activeOrder.payout_status ?? null,
  });

  if (alreadyScanned) {
    const statusCopy = getSettlementStatusCopy({
      order_status: activeOrder.status,
      qr_scanned_at: activeOrder.qr_scanned_at ?? split?.qr_scanned_at ?? null,
      settlement_mode: rest?.settlement_mode ?? "ledger_manual",
      has_payu_child_merchant_key: rest?.has_payu_child_merchant_key ?? false,
      payout_upi_id: rest?.payout_upi_id ?? null,
      payout_bank_last4: rest?.payout_bank_last4 ?? null,
      payout_ifsc: rest?.payout_ifsc ?? null,
      payu_split_ref: split?.payu_split_ref ?? null,
      restaurant_status: split?.restaurant_status ?? null,
      settlement_utr: split?.settlement_utr ?? activeOrder.payout_transfer_ref ?? null,
      settled_at: split?.settled_at ?? null,
      payout_status: activeOrder.payout_status ?? null,
      amount_paise: foodAmountPaise,
      restaurant_name: rest?.name ?? "Restaurant",
    });
    const hasSettledRef =
      split?.restaurant_status === "SETTLED" ||
      activeOrder.payout_status === "MANUAL_PAID" ||
      activeOrder.payout_status === "SUCCESS";
    const payoutNeedsSupport =
      Boolean(qrTimeoutRefId) ||
      activeOrder.payout_status === "RETRY" ||
      activeOrder.payout_status === "FAILED";

    return (
      <div
        data-testid="pickup-qr-readonly-receipt"
        className="space-y-3 rounded-xl border border-[#1BA672]/30 bg-[#1BA672]/5 p-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[#1BA672]/15 text-[#0F8A65]">
              <CheckCircle2 className="size-4" />
            </span>
            <div>
              <p className="text-[13px] font-extrabold text-[#111827]">
                {statusCopy.headline}
              </p>
              <p className="text-[11px] text-[#686B78]">
                {statusCopy.detail}
              </p>
            </div>
          </div>
          <span
            className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ${
              hasSettledRef
                ? "bg-[#00A859]/15 text-[#008F4C]"
                : "bg-[#FEF3C7] text-[#92400E]"
            }`}
          >
            {statusCopy.badgeLabel}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2 rounded-lg border border-[#EAECEF] bg-white p-3 text-[11px]">
          <div>
            <p className="font-semibold text-[#686B78]">Restaurant</p>
            <p className="font-bold text-[#111827]">
              {rest?.name ?? "Restaurant"}
            </p>
          </div>
          <div className="text-right">
            <p className="font-semibold text-[#686B78]">Order</p>
            <p className="font-mono font-bold text-[#111827] tabular-nums">
              {activeOrder.order_code}
            </p>
          </div>
          <div>
            <p className="font-semibold text-[#686B78]">Food Subtotal</p>
            <p className="font-extrabold text-[#111827] tabular-nums">
              {formatINR(foodAmountPaise)}
            </p>
          </div>
          <div className="text-right">
            <p className="font-semibold text-[#686B78]">Settlement Ref</p>
            <p className="font-mono font-bold text-[#111827] tabular-nums">
              {statusCopy.refLabel ?? "Pending"}
            </p>
          </div>
          <div className="col-span-2 border-t border-[#EAECEF] pt-2">
            <p className="font-semibold text-[#686B78]">Destination</p>
            <p className="font-bold text-[#111827]">{statusCopy.destination}</p>
          </div>
          {split?.settled_at && (
            <div className="col-span-2">
              <p className="font-semibold text-[#686B78]">Settled At</p>
              <p className="font-bold text-[#008F4C] tabular-nums">
                {new Date(split.settled_at).toLocaleString()}
              </p>
            </div>
          )}
        </div>

        {!activeOrder.pickup_bill_photo_url && (
          <p className="text-[11px] font-bold text-[#92400E]">
            Pickup QR already verified. Capture Photo 1 (Pickup + Bill) above to proceed to OUT_FOR_DELIVERY.
          </p>
        )}

        {payoutNeedsSupport && (
          <div className="space-y-2 rounded-xl border border-[#FF2E7E]/30 bg-white p-3 text-[12px] font-medium text-[#111827]">
            <p>
              <AlertTriangle className="mr-1.5 inline size-4 text-[#FF2E7E]" />
              Settlement confirmation pending
              {qrTimeoutRefId ? (
                <>
                  {" "}
                  (Ref:{" "}
                  <span className="font-mono font-bold tabular-nums">
                    {qrTimeoutRefId}
                  </span>
                  )
                </>
              ) : null}
              . Support tracks pending rows in /admin/finance — do not re-scan.
            </p>
            <a
              href={ESCALATION_DESK_TEL}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#D32F2F]/35 bg-white px-2.5 text-[11px] font-bold text-[#D32F2F] hover:bg-red-50"
            >
              <Phone className="size-3.5" />
              <span>Call Escalation Desk ({ESCALATION_DESK_PHONE})</span>
            </a>
          </div>
        )}
      </div>
    );
  }

  const preScanCopy = getPreScanSettlementCopy({
    settlement_mode: rest?.settlement_mode ?? "ledger_manual",
    has_payu_child_merchant_key: rest?.has_payu_child_merchant_key ?? false,
    payout_upi_id: rest?.payout_upi_id ?? null,
    payout_bank_last4: rest?.payout_bank_last4 ?? null,
    payout_ifsc: rest?.payout_ifsc ?? null,
    amount_paise: foodAmountPaise,
  });

  return (
    <div className="space-y-3 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] p-4">
      <div className="flex items-start gap-2">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[#00A859]/10 text-[#00A859]">
          <QrCode className="size-4" />
        </span>
        <div>
          <p className="text-[13px] font-extrabold text-[#111827]">
            Scan Restaurant Pickup QR
          </p>
          <p className="text-[11px] text-[#686B78] tabular-nums">
            {preScanCopy.driverSubtitle}
          </p>
        </div>
      </div>

      {!scannerOpen ? (
        <button
          type="button"
          data-testid="pickup-qr-scan-cta"
          disabled={busy}
          onClick={onOpenScanner}
          className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#00A859] text-[14px] font-bold text-white transition-colors hover:bg-[#008F4C] disabled:opacity-50"
        >
          <Camera className="size-4" />
          <span>{busy ? "Verifying QR & GPS..." : preScanCopy.driverCtaLabel}</span>
        </button>
      ) : (
        <div className="space-y-2">
          <div
            id="fd-driver-qr-reader"
            className="overflow-hidden rounded-xl border border-[#EAECEF] bg-black"
          />
          <div className="flex gap-2">
            {hasMultipleCameras && (
              <button
                type="button"
                onClick={onToggleCamera}
                className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#EAECEF] bg-white text-[13px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
              >
                <RefreshCw className="size-4" />
                <span>
                  {qrFacingMode === "environment"
                    ? "Switch to Front"
                    : "Switch to Rear"}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={onCloseScanner}
              className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#EAECEF] bg-white text-[13px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
            >
              <X className="size-4" />
              <span>Close Camera</span>
            </button>
          </div>
        </div>
      )}

      {scannerError && (
        <div className="space-y-2 rounded-lg border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-3 py-2.5 text-[12px] font-medium text-[#D32F2F]">
          <p>{scannerError}</p>
          <a
            href={ESCALATION_DESK_TEL}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#D32F2F]/35 bg-white px-2.5 text-[11px] font-bold text-[#D32F2F] hover:bg-red-50"
          >
            <Phone className="size-3.5" />
            <span>Call Escalation Desk ({ESCALATION_DESK_PHONE})</span>
          </a>
        </div>
      )}

      {devBypassEnabled && (
        <div className="space-y-2 border-t border-[#EAECEF] pt-3">
          <p className="text-[11px] font-bold text-[#686B78]">
            Dev Mode: Manual QR Paste
          </p>
          <input
            value={qrInput}
            onChange={(e) => onQrInputChange(e.target.value)}
            placeholder="FDQR1:... or fd://pay?mid=...&v=1&sig=..."
            className="h-11 w-full rounded-xl border border-[#EAECEF] bg-white px-3 font-mono text-[12px] text-[#111827] placeholder:text-[#686B78] focus:border-[#00A859] focus:outline-none"
          />
          <button
            type="button"
            data-testid="pickup-qr-manual-verify-cta"
            disabled={busy || !qrInput.trim()}
            onClick={onVerifyManualQr}
            className="h-10 w-full rounded-xl bg-[#111827] text-[13px] font-bold text-white tabular-nums transition-colors hover:bg-[#111827]/90 disabled:opacity-50"
          >
            Verify Pasted Pickup QR ({formatINR(foodAmountPaise)})
          </button>
        </div>
      )}

      {qrTimeoutRefId && (
        <div className="space-y-2 rounded-xl border border-[#FF2E7E]/30 bg-white p-3 text-[12px] font-medium text-[#111827]">
          <p>
            <AlertTriangle className="mr-1.5 inline size-4 text-[#FF2E7E]" />
            Settlement status pending — support alerted (Ref:{" "}
            <span className="font-mono font-bold tabular-nums">
              {qrTimeoutRefId}
            </span>
            ). We&apos;ll automatically update once recorded.
          </p>
          <a
            href={ESCALATION_DESK_TEL}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#D32F2F]/35 bg-white px-2.5 text-[11px] font-bold text-[#D32F2F] hover:bg-red-50"
          >
            <Phone className="size-3.5" />
            <span>Call Escalation Desk ({ESCALATION_DESK_PHONE})</span>
          </a>
        </div>
      )}
    </div>
  );
}
