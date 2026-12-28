export const PRIMARY_SUPPORT_PHONE = "+91 8520834294";
export const PRIMARY_SUPPORT_TEL = "tel:+918520834294";
export const PRIMARY_WHATSAPP_NUMBER = "918520834294";

export const FSSAI_REG_NO = "20126132003794";

export const ESCALATION_DESK_PHONE = "+91 9182961467";
export const ESCALATION_DESK_TEL = "tel:+919182961467";

export const SUPPORT_EMAIL = "support@fooddirect.in";
export const GRIEVANCE_OFFICER_EMAIL =
  process.env.NEXT_PUBLIC_GRIEVANCE_EMAIL?.trim() || "2200032124cseh@gmail.com";

export function isConfiguredEmail(val: string): boolean {
  const trimmed = val.trim();
  return trimmed.includes("@") && !trimmed.includes("[") && !trimmed.includes("]");
}

export function buildSupportWhatsAppUrl(orderCodeOrId?: string | null): string {
  const cleanOrder = orderCodeOrId?.trim();
  const message = cleanOrder
    ? `Hi, I need help with Order #${cleanOrder}`
    : "Hi, I need help with my Food Direct order";
  return `https://wa.me/${PRIMARY_WHATSAPP_NUMBER}?text=${encodeURIComponent(message)}`;
}
