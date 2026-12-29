import { MapPin, Navigation, ShieldCheck } from "lucide-react-native";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { COLORS } from "@/lib/theme";

interface BackgroundLocationDisclosureModalProps {
  visible: boolean;
  onAgree: () => void;
  onNotNow: () => void;
}

export function BackgroundLocationDisclosureModal({
  visible,
  onAgree,
  onNotNow,
}: BackgroundLocationDisclosureModalProps) {
  const insets = useSafeAreaInsets();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onNotNow}
    >
      <View style={styles.backdrop}>
        <View
          style={[
            styles.card,
            { marginBottom: Math.max(insets.bottom, 12) },
          ]}
        >
          <View style={styles.iconCircle}>
            <Navigation size={24} color={COLORS.accent} />
          </View>

          <Text style={styles.title}>
            Background Location Access for Deliveries
          </Text>

          <Text style={styles.body}>
            Food Direct collects location data to enable live delivery tracking{" "}
            <Text style={styles.bold}>
              even when the app is closed or not in use
            </Text>{" "}
            (for example, while you navigate in Google Maps).
          </Text>

          <View style={styles.pointsBox}>
            <View style={styles.pointRow}>
              <MapPin size={15} color={COLORS.accent} />
              <Text style={styles.pointText}>
                <Text style={styles.bold}>Why we need it: </Text>
                So customers and partner restaurants can track pickup and
                doorstep arrival progress during your active deliveries.
              </Text>
            </View>
            <View style={styles.pointRow}>
              <ShieldCheck size={15} color={COLORS.accent} />
              <Text style={styles.pointText}>
                <Text style={styles.bold}>When it runs: </Text>
                Only while you have an active Food Direct delivery assigned. It
                stops automatically once the delivery is completed.
              </Text>
            </View>
          </View>

          <Text style={styles.hint}>
            If you tap &ldquo;Agree&rdquo;, Android will ask you to allow
            location access &ldquo;All the time&rdquo; on the next screen.
          </Text>

          <View style={styles.actions}>
            <Pressable onPress={onAgree} style={styles.agreeBtn}>
              <Text style={styles.agreeText}>Agree</Text>
            </Pressable>
            <Pressable onPress={onNotNow} style={styles.notNowBtn}>
              <Text style={styles.notNowText}>Not Now</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.58)",
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
  },
  card: {
    width: "100%",
    maxWidth: 400,
    backgroundColor: COLORS.white,
    borderRadius: 20,
    padding: 20,
    gap: 12,
  },
  iconCircle: {
    width: 48,
    height: 48,
    borderRadius: 14,
    backgroundColor: COLORS.accentSoft,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
  },
  title: {
    color: COLORS.primary,
    fontSize: 18,
    fontWeight: "800",
    textAlign: "center",
  },
  body: {
    color: COLORS.primary,
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
  },
  bold: {
    fontWeight: "800",
  },
  pointsBox: {
    backgroundColor: COLORS.surfaceMuted,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
    gap: 10,
  },
  pointRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  pointText: {
    flex: 1,
    color: COLORS.primary,
    fontSize: 12,
    lineHeight: 17,
  },
  hint: {
    color: COLORS.textMuted,
    fontSize: 11,
    lineHeight: 16,
    textAlign: "center",
  },
  actions: {
    gap: 8,
    paddingTop: 4,
  },
  agreeBtn: {
    height: 48,
    borderRadius: 12,
    backgroundColor: "#00A859",
    alignItems: "center",
    justifyContent: "center",
  },
  agreeText: {
    color: COLORS.white,
    fontSize: 15,
    fontWeight: "800",
  },
  notNowBtn: {
    height: 42,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: "center",
    justifyContent: "center",
  },
  notNowText: {
    color: COLORS.textMuted,
    fontSize: 13,
    fontWeight: "700",
  },
});
