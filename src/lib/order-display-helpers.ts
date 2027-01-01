const ORDER_STATUS_LABELS: Record<string, string> = {
  CREATED: "Payment Pending",
  PAID_ESCROW: "Awaiting Kitchen",
  CONFIRMED: "Preparing Order",
  DRIVER_ASSIGNED: "Rider Assigned",
  DRIVER_AT_RESTAURANT: "Rider at Restaurant",
  QR_SCANNED_PAID: "Picked Up",
  OUT_FOR_DELIVERY: "Out for Delivery",
  DELIVERED: "Delivered",
  CANCELLED_FREE: "Cancelled (Full Refund)",
  CANCELLED_POST_ACCEPT: "Cancelled",
};

const CANCEL_STAGE_LABELS: Record<string, string> = {
  CUSTOMER_STAGE_1_PRE_PAY: "Cancelled before payment (no charge)",
  CUSTOMER_STAGE_1_FREE: "Free cancellation before kitchen acceptance (100% refunded)",
  CUSTOMER_STAGE_1_FREE_60S: "Cancelled within 60-second grace window (100% refunded)",
  CUSTOMER_STAGE_2_TRAVEL_COMP: "Cancelled after kitchen accepted your order",
  MERCHANT_OUT_OF_STOCK: "Restaurant declined (item out of stock • 100% refunded)",
  MERCHANT_TIMEOUT: "Kitchen did not respond in time (100% refunded)",
  DELAY_90M_FREE_CANCEL: "90-minute delay protection (100% refunded)",
  PAYMENT_FAILED: "Payment failed (held credits released)",
  PAYMENT_EXPIRED: "Payment window expired (held credits released)",
  LATE_PAYMENT_REFUNDED: "Late payment automatically refunded",
};

const ACTIVE_STATUSES = new Set([
  "CREATED",
  "PAID_ESCROW",
  "CONFIRMED",
  "DRIVER_ASSIGNED",
  "DRIVER_AT_RESTAURANT",
  "QR_SCANNED_PAID",
  "OUT_FOR_DELIVERY",
]);

function titleCaseEnum(value: string): string {
  return value
    .replaceAll("_", " ")
    .toLowerCase()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function formatOrderStatusLabel(status: string): string {
  return ORDER_STATUS_LABELS[status] ?? titleCaseEnum(status);
}

export function formatCancelStageLabel(
  stage: string | null | undefined
): string {
  if (!stage) return "Cancelled";
  return CANCEL_STAGE_LABELS[stage] ?? titleCaseEnum(stage);
}

export function isActiveOrderStatus(status: string): boolean {
  return ACTIVE_STATUSES.has(status);
}

export function formatLedgerEntryLabel(entryType: string): string {
  switch (entryType) {
    case "HOLD":
      return "Reserved";
    case "DEBIT":
      return "Applied to Order";
    case "RELEASE":
      return "Released";
    case "CREDIT":
      return "Refund Credit";
    case "TRAVEL_COMP":
      return "Travel Comp";
    default:
      return titleCaseEnum(entryType);
  }
}

export function formatLedgerEntryPresentation(params: {
  entryType: string;
  note?: string | null;
  idempotencyKey?: string | null;
  withdrawalStatus?: string | null;
  payuRequestId?: string | null;
}): {
  label: string;
  tone: "amber" | "green" | "muted";
  displayNote: string;
} {
  const rawNote = params.note ?? "Credit transaction";
  const key = params.idempotencyKey ?? "";
  const isSourceRefundDebit =
    params.entryType === "DEBIT" &&
    (key.startsWith("wd_debit_") ||
      /payu source refund|withdrawal/i.test(rawNote));

  if (isSourceRefundDebit) {
    const matchRef = /\(([^)]+)\)/.exec(rawNote)?.[1] ?? null;
    const refText = params.payuRequestId || matchRef;
    if (params.withdrawalStatus === "PROCESSING_PAYU") {
      return {
        label: "Sent to PayU",
        tone: "amber",
        displayNote: /^payu source refund completed/i.test(rawNote)
          ? `PayU source refund initiated${refText ? ` (Ref: ${refText})` : ""}`
          : rawNote,
      };
    }
    if (params.withdrawalStatus === "PAID") {
      return {
        label: "Refunded",
        tone: "green",
        displayNote: rawNote,
      };
    }
    return {
      label: "Refund to Source",
      tone: "amber",
      displayNote: rawNote,
    };
  }

  if (params.entryType === "HOLD" && key.startsWith("wd_hold_")) {
    return {
      label: "Refund Hold",
      tone: "amber",
      displayNote: rawNote,
    };
  }

  return {
    label: formatLedgerEntryLabel(params.entryType),
    tone:
      params.entryType === "DEBIT" || params.entryType === "HOLD"
        ? "muted"
        : "green",
    displayNote: rawNote,
  };
}

export function formatLedgerSignedAmount(
  entryType: string,
  amountPaise: number,
  formatFn: (paise: number) => string
): { text: string; isDebit: boolean } {
  const absAmount = Math.abs(amountPaise);
  const isDebit = entryType === "DEBIT" || entryType === "HOLD";
  return {
    text: `${isDebit ? "-" : "+"}${formatFn(absAmount)}`,
    isDebit,
  };
}

export interface PastOrderItemForReorder {
  menu_item_id?: string | null;
  item_name_snapshot: string;
  qty: number;
}

export interface LiveMenuItemForReorder {
  id: string;
  name: string;
  dine_in_price_paise: number;
  display_price_paise?: number;
  is_veg: boolean;
  is_available?: boolean;
}

export interface ReorderCartItem {
  menu_item_id: string;
  name: string;
  dine_in_price_paise: number;
  is_veg: boolean;
  qty: number;
}

export function buildReorderCartItems(
  pastItems: PastOrderItemForReorder[],
  liveMenuItems: LiveMenuItemForReorder[]
): { items: ReorderCartItem[]; skippedNames: string[] } {
  const byId = new Map<string, LiveMenuItemForReorder>();
  const byName = new Map<string, LiveMenuItemForReorder>();

  for (const menuItem of liveMenuItems) {
    byId.set(menuItem.id, menuItem);
    byName.set(menuItem.name.trim().toLowerCase(), menuItem);
  }

  const merged = new Map<string, ReorderCartItem>();
  const skippedNames: string[] = [];

  for (const past of pastItems) {
    const match =
      (past.menu_item_id ? byId.get(past.menu_item_id) : undefined) ??
      byName.get(past.item_name_snapshot.trim().toLowerCase());

    if (!match || match.is_available === false) {
      skippedNames.push(past.item_name_snapshot);
      continue;
    }

    const safeQty = Math.max(1, Math.min(50, Math.floor(past.qty || 1)));
    const existing = merged.get(match.id);
    if (existing) {
      existing.qty = Math.min(50, existing.qty + safeQty);
    } else {
      merged.set(match.id, {
        menu_item_id: match.id,
        name: match.name,
        dine_in_price_paise:
          match.display_price_paise ?? match.dine_in_price_paise,
        is_veg: match.is_veg,
        qty: safeQty,
      });
    }
  }

  return {
    items: [...merged.values()],
    skippedNames,
  };
}
