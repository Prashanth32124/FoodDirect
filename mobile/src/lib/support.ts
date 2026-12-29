export const PRIMARY_SUPPORT_PHONE = "+91 8520834294";
export const PRIMARY_SUPPORT_TEL = "tel:+918520834294";
export const PRIMARY_WHATSAPP_NUMBER = "918520834294";

export const ESCALATION_DESK_PHONE = "+91 9182961467";
export const ESCALATION_DESK_TEL = "tel:+919182961467";

export const SUPPORT_EMAIL = "support@fooddirect.in";
export const GRIEVANCE_OFFICER_EMAIL =
  process.env.EXPO_PUBLIC_GRIEVANCE_EMAIL?.trim() || "2200032124cseh@gmail.com";

export const FSSAI_REG_NO = "20126132003794";
export const BUSINESS_LEGAL_NAME = "MUDUNURI PRASHANTH";

export const WEB_BASE_URL = "https://food-direct-rosy.vercel.app";
export const PRIVACY_URL = `${WEB_BASE_URL}/privacy`;
export const TERMS_URL = `${WEB_BASE_URL}/terms`;
export const REFUND_POLICY_URL = `${WEB_BASE_URL}/refund-policy`;
export const CONTACT_URL = `${WEB_BASE_URL}/contact`;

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

export function formatTime12h(hhmm: string): string {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return hhmm;
  const h = Number(match[1]);
  const m = Number(match[2]);
  const period = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${h12} ${period}` : `${h12}:${String(m).padStart(2, "0")} ${period}`;
}
