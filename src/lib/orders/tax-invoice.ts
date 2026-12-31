import { computeGst5Paise, splitCgstSgstPaise } from "@/lib/gst";

export interface TaxInvoiceItem {
  name: string;
  qty: number;
  taxable_paise: number;
  gst_paise: number;
  total_paise: number;
}

export interface TaxInvoiceData {
  invoice_number: string;
  order_code: string;
  issued_at: string;
  operator_legal_name: string;
  operator_trade_name: string;
  udyam_number: string;
  operator_gstin: string;
  place_of_supply: string;
  food_sac_code: string;
  delivery_sac_code: string;
  platform_fee_sac_code: string;
  restaurant_name: string;
  restaurant_area: string;
  delivery_address: string;
  items: TaxInvoiceItem[];
  delivery: {
    taxable_paise: number;
    gst_paise: number;
    total_paise: number;
  };
  platform_fee_paise: number;
  tip_paise?: number;
  total_taxable_paise: number;
  food_cgst_paise: number;
  food_sgst_paise: number;
  delivery_cgst_paise: number;
  delivery_sgst_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  total_gst_paise: number;
  grand_total_paise: number;
  section_9_5_note: string;
}

export interface TaxInvoiceOrderInput {
  order_code: string;
  delivery_address: string;
  food_base_paise?: number | null;
  food_gst_paise?: number | null;
  food_subtotal_paise: number;
  delivery_base_paise?: number | null;
  delivery_gst_paise?: number | null;
  delivery_fee_paise: number;
  platform_fee_paise: number;
  tip_paise?: number | null;
  total_paise: number;
  qr_scanned_at?: string | null;
  delivered_at?: string | null;
  created_at: string;
  updated_at?: string;
}

export interface TaxInvoiceItemInput {
  item_name_snapshot: string;
  qty: number;
  unit_base_price_paise?: number | null;
  unit_gst_paise?: number | null;
  unit_price_paise: number;
}

export interface TaxInvoiceRestaurantInput {
  name: string;
  area: string;
}

/**
 * Builds a legal Section 9(5) GST Tax Invoice breakdown strictly in integer paise.
 * Splits summary CGST/SGST directly from `total_gst_paise` so even total GST
 * splits equally and odd total GST differs by at most 1 paise.
 */
export function buildTaxInvoice(
  order: TaxInvoiceOrderInput,
  items: TaxInvoiceItemInput[],
  restaurant: TaxInvoiceRestaurantInput | null
): TaxInvoiceData {
  const foodBasePaise =
    typeof order.food_base_paise === "number" && order.food_base_paise > 0
      ? order.food_base_paise
      : order.food_subtotal_paise;
  const foodGstPaise =
    typeof order.food_gst_paise === "number" && order.food_gst_paise >= 0
      ? order.food_gst_paise
      : Math.max(0, order.food_subtotal_paise - foodBasePaise);

  const deliveryBasePaise =
    typeof order.delivery_base_paise === "number" && order.delivery_base_paise >= 0
      ? order.delivery_base_paise
      : order.delivery_fee_paise;
  const deliveryGstPaise =
    typeof order.delivery_gst_paise === "number" && order.delivery_gst_paise >= 0
      ? order.delivery_gst_paise
      : Math.max(0, order.delivery_fee_paise - deliveryBasePaise);

  const foodSplit = splitCgstSgstPaise(foodGstPaise);
  const deliverySplit = splitCgstSgstPaise(deliveryGstPaise);
  const totalGstPaise = foodGstPaise + deliveryGstPaise;
  const totalSplit = splitCgstSgstPaise(totalGstPaise);
  const totalTaxablePaise =
    foodBasePaise + deliveryBasePaise + order.platform_fee_paise;

  const invoiceItems: TaxInvoiceItem[] = items.map((item) => {
    const unitBase =
      typeof item.unit_base_price_paise === "number" && item.unit_base_price_paise > 0
        ? item.unit_base_price_paise
        : item.unit_price_paise;
    const unitGst =
      typeof item.unit_gst_paise === "number" && item.unit_gst_paise >= 0
        ? item.unit_gst_paise
        : Math.max(0, item.unit_price_paise - unitBase);

    const taxable = unitBase * item.qty;
    const gst = unitGst > 0 ? computeGst5Paise(taxable) : 0;
    return {
      name: item.item_name_snapshot,
      qty: item.qty,
      taxable_paise: taxable,
      gst_paise: gst,
      total_paise: taxable + gst,
    };
  });

  const operatorGstin =
    (typeof process !== "undefined" ? process.env.OPERATOR_GSTIN?.trim() : undefined) ||
    "GST Registration In Progress (Sec 9(5) ECO)";

  const tipPaise =
    typeof order.tip_paise === "number" && order.tip_paise > 0
      ? Math.trunc(order.tip_paise)
      : 0;

  return {
    invoice_number: `INV-${order.order_code}`,
    order_code: order.order_code,
    issued_at: order.delivered_at ?? order.qr_scanned_at ?? order.created_at,
    operator_legal_name: "MUDUNURI PRASHANTH",
    operator_trade_name: "Food Direct",
    udyam_number: "UDYAM-AP-20-0125704",
    operator_gstin: operatorGstin,
    place_of_supply: "Andhra Pradesh (37)",
    food_sac_code: "996331",
    delivery_sac_code: "996812",
    platform_fee_sac_code: "998599",
    restaurant_name: restaurant?.name ?? "Food Direct Partner Kitchen",
    restaurant_area: restaurant?.area ?? "Vijayawada",
    delivery_address: order.delivery_address,
    items: invoiceItems,
    delivery: {
      taxable_paise: deliveryBasePaise,
      gst_paise: deliveryGstPaise,
      total_paise: deliveryBasePaise + deliveryGstPaise,
    },
    platform_fee_paise: order.platform_fee_paise,
    tip_paise: tipPaise,
    total_taxable_paise: totalTaxablePaise,
    food_cgst_paise: foodSplit.cgst_paise,
    food_sgst_paise: foodSplit.sgst_paise,
    delivery_cgst_paise: deliverySplit.cgst_paise,
    delivery_sgst_paise: deliverySplit.sgst_paise,
    cgst_paise: totalSplit.cgst_paise,
    sgst_paise: totalSplit.sgst_paise,
    total_gst_paise: totalGstPaise,
    grand_total_paise: order.total_paise,
    section_9_5_note:
      "Tax payable by E-Commerce Operator (Food Direct) under Section 9(5) of CGST/APGST Act.",
  };
}
