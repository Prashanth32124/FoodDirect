import { useRef, useState } from "react";
import { Lock, X } from "lucide-react-native";
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { WebView, type WebViewNavigation } from "react-native-webview";

import { COLORS } from "@/lib/theme";

const UPI_INTENT_PREFIXES = [
  "upi://",
  "tez://",
  "phonepe://",
  "paytmmp://",
  "bhim://",
  "credpay://",
  "intent://",
];

function isUpiIntentUrl(url: string): boolean {
  const lower = url.trim().toLowerCase();
  return UPI_INTENT_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

function isFoodDirectReturnUrl(url: string, apiBase: string): boolean {
  const cleanBase = apiBase.replace(/\/+$/, "").toLowerCase();
  const lower = url.trim().toLowerCase();
  const appPrefix = `${cleanBase}/app`;
  // Intercept ANY return back to Food Direct /app (exact, ?query, #hash, or /app/)
  // so WebView ALWAYS closes and triggers server-side verification instead of
  // trapping the web app inside the modal.
  return (
    lower === appPrefix ||
    lower.startsWith(`${appPrefix}?`) ||
    lower.startsWith(`${appPrefix}#`) ||
    lower.startsWith(`${appPrefix}/`)
  );
}

export function InAppPayuModal({
  visible,
  paymentUrl,
  apiBaseUrl,
  onPaymentReturn,
  onUserCancel,
}: {
  visible: boolean;
  paymentUrl: string | null;
  apiBaseUrl: string;
  onPaymentReturn: () => void;
  onUserCancel: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const returnedRef = useRef(false);

  const handleClosePrompt = () => {
    Alert.alert(
      "Cancel payment?",
      "Are you sure you want to close checkout? Your cart will stay saved.",
      [
        { text: "Continue Paying", style: "cancel" },
        {
          text: "Cancel Payment",
          style: "destructive",
          onPress: () => {
            returnedRef.current = false;
            onUserCancel();
          },
        },
      ]
    );
  };

  const triggerReturnOnce = () => {
    if (returnedRef.current) return;
    returnedRef.current = true;
    onPaymentReturn();
  };

  const handleShouldStart = (req: { url: string }): boolean => {
    const url = req.url || "";

    if (isFoodDirectReturnUrl(url, apiBaseUrl)) {
      triggerReturnOnce();
      return false;
    }

    if (isUpiIntentUrl(url)) {
      void Linking.openURL(url).catch(() => {
        Alert.alert(
          "UPI App Not Found",
          "Could not open that UPI app. Please choose another UPI app or payment method."
        );
      });
      return false;
    }

    return true;
  };

  const handleNavChange = (navState: WebViewNavigation) => {
    if (navState.url && isFoodDirectReturnUrl(navState.url, apiBaseUrl)) {
      triggerReturnOnce();
    }
  };

  return (
    <Modal
      visible={visible && Boolean(paymentUrl)}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={handleClosePrompt}
    >
      <SafeAreaView style={styles.safeArea} edges={["top", "left", "right", "bottom"]}>
        <View style={styles.header}>
          <View style={styles.headerTitleWrap}>
            <Lock size={15} color={COLORS.accent} />
            <Text style={styles.headerTitle}>Secure PayU Checkout</Text>
          </View>
          <Pressable
            onPress={handleClosePrompt}
            style={styles.closeBtn}
            accessibilityLabel="Cancel checkout"
          >
            <X size={18} color={COLORS.text} />
            <Text style={styles.closeText}>Cancel</Text>
          </Pressable>
        </View>

        <View style={styles.webWrap}>
          {paymentUrl && (
            <WebView
              source={{ uri: paymentUrl }}
              javaScriptEnabled
              domStorageEnabled
              thirdPartyCookiesEnabled
              mixedContentMode="never"
              setSupportMultipleWindows={false}
              originWhitelist={["https://*", "http://*", "upi://*", "tez://*", "phonepe://*", "paytmmp://*", "bhim://*", "credpay://*", "intent://*"]}
              onLoadStart={() => setLoading(true)}
              onLoadEnd={() => setLoading(false)}
              onShouldStartLoadWithRequest={handleShouldStart}
              onNavigationStateChange={handleNavChange}
              style={styles.webview}
            />
          )}

          {loading && (
            <View style={styles.loaderOverlay} pointerEvents="none">
              <ActivityIndicator size="large" color={COLORS.accent} />
              <Text style={styles.loaderText}>Loading PayU India...</Text>
            </View>
          )}
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.white,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    backgroundColor: COLORS.white,
  },
  headerTitleWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  headerTitle: {
    fontSize: 15,
    fontWeight: "800",
    color: COLORS.text,
    includeFontPadding: false,
  },
  closeBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: COLORS.surfaceMuted,
  },
  closeText: {
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.text,
    includeFontPadding: false,
  },
  webWrap: {
    flex: 1,
    position: "relative",
  },
  webview: {
    flex: 1,
  },
  loaderOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(255,255,255,0.92)",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  loaderText: {
    fontSize: 13,
    fontWeight: "600",
    color: COLORS.textMuted,
  },
});
