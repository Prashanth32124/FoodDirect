import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import {
  buildSupportWhatsAppUrl,
  ESCALATION_DESK_PHONE,
  ESCALATION_DESK_TEL,
  GRIEVANCE_OFFICER_EMAIL,
  isConfiguredEmail,
  PRIMARY_SUPPORT_PHONE,
  PRIMARY_SUPPORT_TEL,
} from "@/lib/support";
import { COLORS } from "@/lib/theme";

export default function RefundPolicyScreen() {
  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right", "bottom"]}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>Refund &amp; Cancellation Policy</Text>
        <Text style={styles.meta}>Updated December 27, 2026</Text>

        <View style={styles.card}>
          <Text style={styles.heading}>1. Free Cancellation Window</Text>
          <Text style={styles.body}>
            • 100% refund before restaurant acceptance or within 60 seconds of
            ordering (when no driver is assigned).{"\n"}• Restaurant timeout (3
            minutes) or stockout: automatic 100% instant refund.{"\n"}• Delay
            protection: auto-reassign after 15 mins without movement; 100%
            penalty-free cancel unlocked past 90 minutes.
          </Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.heading}>2. Post-Acceptance Fees</Text>
          <Text style={styles.body}>
            Once the restaurant accepts, the exact cancellation fee (up to 100%
            of order value) is displayed in a confirmation modal before
            cancelling.
          </Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.heading}>
            3. 2-Photo + Single-Tick OTP Verification
          </Text>
          <Text style={styles.body}>
            • Photo 1: Sealed food containers + printed restaurant bill at
            pickup.{"\n"}• Photo 2: Unopened bag at doorstep within 50m GPS
            geofence.{"\n"}• Single-Tick OTP Gate: Delivery OTP stays locked on
            the server until you confirm items or report an issue (triggering
            Photo 3 open-bag verification).{"\n"}• Missing-item, wrong-item, and
            spillage claims close after ALL_ITEMS_CONFIRMED or GATE_DROP_WAIVED.
          </Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.heading}>4. 2-Hour Food Quality Claims</Text>
          <Text style={styles.body}>
            Stale, spoiled, or foreign-object claims remain open for 2 hours
            after delivery with mandatory live photo upload.
          </Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.heading}>5. Refund Destinations &amp; TATs</Text>
          <Text style={styles.body}>
            • Instant In-App Wallet (Recommended): credited within 5 minutes.
            {"\n"}• Original Payment Source (with RRN #): 2 hours for wallets;
            5–7 business days for UPI, cards, and net banking.{"\n"}• New
            checkouts pause 30 minutes before support closes.
          </Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.heading}>6. Support &amp; Grievance Desk</Text>
          <Pressable
            onPress={() => void Linking.openURL(PRIMARY_SUPPORT_TEL)}
            style={styles.linkBtn}
          >
            <Text style={styles.linkBtnText}>
              Primary Care: {PRIMARY_SUPPORT_PHONE}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => void Linking.openURL(buildSupportWhatsAppUrl())}
            style={[styles.linkBtn, styles.waBtn]}
          >
            <Text style={styles.waBtnText}>Chat on WhatsApp</Text>
          </Pressable>
          <Pressable
            onPress={() => void Linking.openURL(ESCALATION_DESK_TEL)}
            style={styles.linkBtn}
          >
            <Text style={styles.linkBtnText}>
              Escalation Desk: {ESCALATION_DESK_PHONE}
            </Text>
          </Pressable>
          <Text style={styles.body}>
            Grievance Officer:{" "}
            {isConfiguredEmail(GRIEVANCE_OFFICER_EMAIL) ? (
              <Text
                style={styles.emailLink}
                onPress={() =>
                  void Linking.openURL(`mailto:${GRIEVANCE_OFFICER_EMAIL}`)
                }
              >
                {GRIEVANCE_OFFICER_EMAIL}
              </Text>
            ) : (
              GRIEVANCE_OFFICER_EMAIL
            )}
          </Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: COLORS.surfaceMuted },
  content: { padding: 16, gap: 12, paddingBottom: 32 },
  title: { color: COLORS.primary, fontSize: 20, fontWeight: "800" },
  meta: { color: COLORS.textMuted, fontSize: 12 },
  card: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    gap: 6,
  },
  heading: { color: COLORS.primary, fontSize: 14, fontWeight: "800" },
  body: { color: COLORS.primary, fontSize: 12, lineHeight: 18 },
  emailLink: { color: COLORS.accent, fontWeight: "700", textDecorationLine: "underline" },
  linkBtn: {
    backgroundColor: COLORS.surfaceSubtle,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 12,
    alignItems: "center",
  },
  linkBtnText: { color: COLORS.primary, fontSize: 12, fontWeight: "800" },
  waBtn: { backgroundColor: COLORS.accent },
  waBtnText: { color: COLORS.white, fontSize: 12, fontWeight: "800" },
});
