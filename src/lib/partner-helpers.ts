import { formatINR } from "@/lib/money";

export interface PartnerFormDefaults {
  vehicleNumber: string;
  businessName: string;
  fssaiNumber: string;
}

function asTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function extractPartnerFormDefaults(
  partnerType: "DRIVER" | "MERCHANT",
  metadataJson?: Record<string, unknown> | null
): PartnerFormDefaults {
  if (!metadataJson) {
    return { vehicleNumber: "", businessName: "", fssaiNumber: "" };
  }

  if (partnerType === "DRIVER") {
    return {
      vehicleNumber: asTrimmedString(metadataJson.vehicle_number).toUpperCase(),
      businessName: "",
      fssaiNumber: "",
    };
  }

  return {
    vehicleNumber: "",
    businessName:
      asTrimmedString(metadataJson.restaurant_name) ||
      asTrimmedString(metadataJson.business_name),
    fssaiNumber: asTrimmedString(metadataJson.fssai_number),
  };
}

export interface NewPartnerDocumentInput {
  doc_type: string;
  file_name: string;
  content_type: string;
  data_url: string;
}

export interface ExistingPartnerDocumentInput {
  doc_type: string;
  storage_ref: string;
  file_name: string;
  content_type: string;
}

export type MergedPartnerDocumentPayload =
  | {
      doc_type: string;
      file_name: string;
      content_type: string;
      data_url: string;
    }
  | {
      doc_type: string;
      file_name: string;
      content_type: string;
      storage_ref: string;
    };

export function mergePartnerDocumentsForSubmit(opts: {
  selectedFiles: Record<string, NewPartnerDocumentInput>;
  existingDocs: ExistingPartnerDocumentInput[];
  removedDocTypes: ReadonlySet<string>;
}): MergedPartnerDocumentPayload[] {
  const result: MergedPartnerDocumentPayload[] = [];
  const replacedTypes = new Set<string>();

  for (const doc of Object.values(opts.selectedFiles)) {
    const key = doc.doc_type.trim().toLowerCase();
    replacedTypes.add(key);
    result.push({
      doc_type: doc.doc_type,
      file_name: doc.file_name,
      content_type: doc.content_type,
      data_url: doc.data_url,
    });
  }

  for (const existing of opts.existingDocs) {
    const key = existing.doc_type.trim().toLowerCase();
    if (replacedTypes.has(key) || opts.removedDocTypes.has(existing.doc_type) || opts.removedDocTypes.has(key)) {
      continue;
    }
    if (!existing.storage_ref) continue;
    replacedTypes.add(key);
    result.push({
      doc_type: existing.doc_type,
      file_name: existing.file_name,
      content_type: existing.content_type,
      storage_ref: existing.storage_ref,
    });
  }

  return result;
}

export function formatSignedLedgerPaise(amountPaise: number): {
  text: string;
  isNegative: boolean;
  isPositive: boolean;
} {
  if (amountPaise < 0) {
    return {
      text: `-${formatINR(Math.abs(amountPaise))}`,
      isNegative: true,
      isPositive: false,
    };
  }
  if (amountPaise > 0) {
    return {
      text: `+${formatINR(amountPaise)}`,
      isNegative: false,
      isPositive: true,
    };
  }
  return {
    text: formatINR(0),
    isNegative: false,
    isPositive: false,
  };
}

export function shouldGoOfflineAfterDelivery(
  goOfflineAfterDelivery: boolean,
  completionSucceeded: boolean
): boolean {
  return Boolean(goOfflineAfterDelivery && completionSucceeded);
}

export function filterMerchantOrdersByOutlet<T extends { restaurant_id: string }>(
  orders: T[],
  outletId: string | null | undefined
): T[] {
  const target = outletId?.trim() ?? "";
  if (!target) return orders;
  return orders.filter((order) => order.restaurant_id === target);
}

export function filterMerchantPayoutsByOutlet<
  T extends { order_id: string; recipient_id?: string | null },
>(
  payouts: T[],
  outletId: string | null | undefined,
  outletOrderIds?: ReadonlySet<string>
): T[] {
  const target = outletId?.trim() ?? "";
  if (!target) return payouts;
  return payouts.filter((payout) => {
    if (payout.recipient_id) {
      return payout.recipient_id === target;
    }
    return Boolean(outletOrderIds?.has(payout.order_id));
  });
}

export function resolveItemVegStatus(
  vegByName: ReadonlyMap<string, boolean>,
  itemName: string
): boolean | null {
  const key = itemName.trim().toLowerCase();
  if (!key || !vegByName.has(key)) return null;
  const value = vegByName.get(key);
  return typeof value === "boolean" ? value : null;
}

export function filterMerchantMenuItems<
  T extends { name: string; category: string },
>(items: T[], opts: { search?: string; category?: string }): T[] {
  const q = opts.search?.trim().toLowerCase() ?? "";
  const category = opts.category?.trim() ?? "ALL";

  return items.filter((item) => {
    if (category !== "ALL" && item.category !== category) {
      return false;
    }
    if (!q) return true;
    return (
      item.name.toLowerCase().includes(q) ||
      item.category.toLowerCase().includes(q)
    );
  });
}
