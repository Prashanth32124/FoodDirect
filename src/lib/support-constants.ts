export const PRIMARY_SUPPORT_PHONE = "+91 8520834294";
export const PRIMARY_SUPPORT_TEL = "tel:+918520834294";
export const PRIMARY_WHATSAPP_NUMBER = "918520834294";

export const FSSAI_REG_NO = "20126132003794";

export const ESCALATION_DESK_PHONE = "+91 9182961467";
export const ESCALATION_DESK_TEL = "tel:+919182961467";

export const GRIEVANCE_OFFICER_NAME = "Mudunuri Prashanth";
export const GRIEVANCE_OFFICER_DESIGNATION = "Proprietor & Grievance Officer";
export const GRIEVANCE_SLA_TEXT =
  "Acknowledgement within 48 hours; redressal within 1 month of receipt.";

export const GRIEVANCE_OFFICER_EMAIL =
  process.env.NEXT_PUBLIC_GRIEVANCE_EMAIL?.trim() ||
  process.env.NEXT_PUBLIC_SUPPORT_EMAIL?.trim() ||
  "";

export const SUPPORT_EMAIL =
  process.env.NEXT_PUBLIC_SUPPORT_EMAIL?.trim() ||
  process.env.NEXT_PUBLIC_GRIEVANCE_EMAIL?.trim() ||
  "";

export function isConfiguredEmail(val: string): boolean {
  const trimmed = val.trim();
  return (
    trimmed.includes("@") && !trimmed.includes("[") && !trimmed.includes("]")
  );
}

export function formatTime12Hour(hhmm: string | null | undefined): string | null {
  if (!hhmm || !/^\d{1,2}:\d{2}$/.test(hhmm.trim())) return null;
  const [hStr, mStr] = hhmm.trim().split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  if (
    !Number.isInteger(h) ||
    !Number.isInteger(m) ||
    h < 0 ||
    h > 23 ||
    m < 0 ||
    m > 59
  ) {
    return null;
  }
  const suffix = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0
    ? `${h12} ${suffix}`
    : `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

export function buildSupportWhatsAppUrl(orderCodeOrId?: string | null): string {
  const cleanOrder = orderCodeOrId?.trim();
  const message = cleanOrder
    ? `Hi, I need help with Order #${cleanOrder}`
    : "Hi, I need help with my Food Direct order";
  return `https://wa.me/${PRIMARY_WHATSAPP_NUMBER}?text=${encodeURIComponent(message)}`;
}
