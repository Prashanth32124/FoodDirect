import { useEffect, useState } from "react";
import { useRouter } from "expo-router";
import { Headphones, MessageCircle, PhoneCall, ShieldAlert } from "lucide-react-native";
import { Image, Linking, Pressable, StyleSheet, Text, View } from "react-native";

import { useAuth } from "@/context/AuthContext";
import { apiGet } from "@/lib/api";
import {
  buildSupportWhatsAppUrl,
  BUSINESS_LEGAL_NAME,
  CONTACT_URL,
  ESCALATION_DESK_PHONE,
  ESCALATION_DESK_TEL,
  formatTime12h,
  FSSAI_REG_NO,
  GRIEVANCE_OFFICER_EMAIL,
  PRIMARY_SUPPORT_PHONE,
  PRIMARY_SUPPORT_TEL,
  PRIVACY_URL,
  TERMS_URL,
} from "@/lib/support";
import { COLORS } from "@/lib/theme";

interface OrderingHoursStatus {
  support_open_time?: string;
  support_close_time?: string;
}

export function CustomerFooter({ onOpenHelp }: { onOpenHelp?: () => void }) {
  const router = useRouter();
  const { user } = useAuth();
  const [hoursLabel, setHoursLabel] = useState("7 AM – 11 PM IST");

  useEffect(() => {
    let active = true;
    apiGet<OrderingHoursStatus>("/api/settings/ordering-hours")
      .then((res) => {
        if (!active) return;
        if (res.support_open_time && res.support_close_time) {
          setHoursLabel(
            `${formatTime12h(res.support_open_time)} – ${formatTime12h(
              res.support_close_time
            )} IST`
          );
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const isAdmin =
    user?.admin_role === "ADMIN" || user?.admin_role === "SUPER_ADMIN";

  return (
    <View style={styles.container}>
      {/* Live Support Card */}
      <View style={styles.supportCard}>
        <View style={styles.supportHeader}>
          <View style={styles.iconCircle}>
            <Headphones size={16} color={COLORS.accent} />
          </View>
          <View style={styles.supportHeaderText}>
            <Text style={styles.supportTitle}>
              Need help with an order?
            </Text>
            <Text style={styles.supportSub}>
              Live support ({hoursLabel}) • Care {PRIMARY_SUPPORT_PHONE}
            </Text>
          </View>
        </View>

        <View style={styles.btnGrid}>
          {onOpenHelp ? (
            <Pressable style={styles.primaryBtn} onPress={onOpenHelp}>
              <Headphones size={14} color={COLORS.white} />
              <Text style={styles.primaryBtnText}>Help &amp; Support</Text>
            </Pressable>
          ) : null}
          <Pressable
            style={styles.waBtn}
            onPress={() => {
              void Linking.openURL(buildSupportWhatsAppUrl());
            }}
          >
            <MessageCircle size={14} color={COLORS.white} />
            <Text style={styles.waBtnText}>WhatsApp</Text>
          </Pressable>
          <Pressable
            style={styles.outlineBtn}
            onPress={() => {
              void Linking.openURL(PRIMARY_SUPPORT_TEL);
            }}
          >
            <PhoneCall size={14} color={COLORS.primary} />
            <Text style={styles.outlineBtnText}>Call Care</Text>
          </Pressable>
          <Pressable
            style={styles.escBtn}
            onPress={() => {
              void Linking.openURL(ESCALATION_DESK_TEL);
            }}
          >
            <ShieldAlert size={14} color={COLORS.danger} />
            <Text style={styles.escBtnText}>
              Desk {ESCALATION_DESK_PHONE.replace("+91 ", "")}
            </Text>
          </Pressable>
        </View>
      </View>

      {/* Legal & Partner Links */}
      <View style={styles.linksRow}>
        <Pressable
          onPress={() => {
            void Linking.openURL(PRIVACY_URL);
          }}
        >
          <Text style={styles.linkText}>Privacy Policy</Text>
        </Pressable>
        <Text style={styles.dot}>•</Text>
        <Pressable
          onPress={() => {
            void Linking.openURL(TERMS_URL);
          }}
        >
          <Text style={styles.linkText}>Terms</Text>
        </Pressable>
        <Text style={styles.dot}>•</Text>
        <Pressable onPress={() => router.push("/(customer)/refund-policy")}>
          <Text style={styles.linkText}>Refund Policy</Text>
        </Pressable>
        <Text style={styles.dot}>•</Text>
        <Pressable
          onPress={() => {
            void Linking.openURL(CONTACT_URL);
          }}
        >
          <Text style={styles.linkText}>Contact</Text>
        </Pressable>
      </View>

      <View style={styles.linksRow}>
        <Pressable onPress={() => router.replace("/(merchant)")}>
          <Text style={styles.partnerLinkText}>Partner Kitchen</Text>
        </Pressable>
        <Text style={styles.dot}>•</Text>
        <Pressable onPress={() => router.replace("/(driver)")}>
          <Text style={styles.partnerLinkText}>Delivery Partner</Text>
        </Pressable>
        {isAdmin ? (
          <>
            <Text style={styles.dot}>•</Text>
            <Pressable onPress={() => router.replace("/(admin)")}>
              <Text style={styles.adminLinkText}>Admin</Text>
            </Pressable>
          </>
        ) : null}
      </View>

      <View style={styles.complianceBox}>
        <View style={styles.footerBrandRow}>
          <View style={styles.footerLogoWrap}>
            <Image
              source={require("../../assets/images/logo-mark.png")}
              style={styles.footerLogo}
              resizeMode="contain"
            />
          </View>
          <Text style={styles.footerBrandText}>Food Direct</Text>
        </View>
        <Text style={styles.fssaiText} selectable>
          FSSAI Reg. No.: {FSSAI_REG_NO}
        </Text>
        <Text style={styles.grievanceText} selectable>
          Grievance Officer: {GRIEVANCE_OFFICER_EMAIL}
        </Text>
        <Text style={styles.copyText}>
          © 2026 Food Direct. Owned and operated by {BUSINESS_LEGAL_NAME}.
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginTop: 18,
    paddingTop: 16,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    gap: 12,
  },
  supportCard: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceSubtle,
    padding: 14,
    gap: 12,
  },
  supportHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  iconCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: COLORS.accentSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  supportHeaderText: { flex: 1, gap: 1 },
  supportTitle: { fontSize: 13, fontWeight: "800", color: COLORS.text },
  supportSub: { fontSize: 11, color: COLORS.textMuted, fontWeight: "500" },
  btnGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: COLORS.accent,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  primaryBtnText: { color: COLORS.white, fontSize: 12, fontWeight: "800" },
  waBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: "#25D366",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  waBtnText: { color: COLORS.white, fontSize: 12, fontWeight: "800" },
  outlineBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  outlineBtnText: { color: COLORS.primary, fontSize: 12, fontWeight: "700" },
  escBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: COLORS.dangerSoft,
    borderWidth: 1,
    borderColor: "rgba(211,47,47,0.22)",
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
  },
  escBtnText: { color: COLORS.danger, fontSize: 12, fontWeight: "700" },
  linksRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  linkText: { fontSize: 11, fontWeight: "700", color: COLORS.textMuted },
  partnerLinkText: { fontSize: 11, fontWeight: "800", color: COLORS.accentDark },
  adminLinkText: { fontSize: 11, fontWeight: "800", color: COLORS.primary },
  dot: { fontSize: 11, color: COLORS.textSubtle },
  complianceBox: {
    alignItems: "center",
    gap: 4,
    paddingBottom: 6,
  },
  footerBrandRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    marginBottom: 2,
  },
  footerLogoWrap: {
    width: 24,
    height: 24,
    borderRadius: 6,
    overflow: "hidden",
    backgroundColor: COLORS.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  footerLogo: {
    width: 24,
    height: 24,
  },
  footerBrandText: {
    fontSize: 12,
    fontWeight: "800",
    color: COLORS.primary,
    includeFontPadding: false,
    textAlignVertical: "center",
  },
  fssaiText: {
    fontSize: 11,
    fontWeight: "800",
    color: COLORS.text,
    fontVariant: ["tabular-nums"],
  },
  grievanceText: { fontSize: 10, color: COLORS.textMuted, fontWeight: "600" },
  copyText: {
    fontSize: 10,
    color: COLORS.textSubtle,
    textAlign: "center",
    lineHeight: 14,
  },
});
