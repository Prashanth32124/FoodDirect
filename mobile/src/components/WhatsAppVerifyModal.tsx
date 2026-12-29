import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  MessageCircle,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react-native";
import {
  ActivityIndicator,
  AppState,
  Linking,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { apiGet, apiPost } from "@/lib/api";
import { COLORS } from "@/lib/theme";

interface WhatsAppVerifyModalProps {
  visible: boolean;
  onClose: () => void;
  onVerified: (phone: string) => void | Promise<void>;
  triggerReason?: "checkout" | "profile";
}

interface StartResponse {
  already_verified?: boolean;
  phone?: string;
  challenge_id?: string;
  code?: string;
  expires_at?: string;
  prefill_text?: string;
  whatsapp_url?: string;
  business_phone?: string;
}

interface StatusResponse {
  phone_verified: boolean;
  phone: string | null;
  pending_challenge: {
    id: string;
    code: string;
    status: "pending" | "verified" | "expired" | "conflict";
    error_message: string | null;
    expires_at: string;
    prefill_text?: string;
    whatsapp_url?: string;
    business_phone?: string;
  } | null;
}

interface ChallengeState {
  code: string;
  status: "pending" | "verified" | "expired" | "conflict";
  error_message: string | null;
  expires_at: string;
  prefill_text: string;
  whatsapp_url: string;
  business_phone: string;
}

const POLL_INTERVAL_MS = 2500;

function formatRemaining(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function WhatsAppVerifyModal({
  visible,
  onClose,
  onVerified,
  triggerReason = "checkout",
}: WhatsAppVerifyModalProps) {
  const insets = useSafeAreaInsets();
  const [loading, setLoading] = useState(false);
  const [challenge, setChallenge] = useState<ChallengeState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verifiedPhone, setVerifiedPhone] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const completedRef = useRef(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onVerifiedRef = useRef(onVerified);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onVerifiedRef.current = onVerified;
    onCloseRef.current = onClose;
  }, [onVerified, onClose]);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const finishVerified = useCallback(
    (phone: string) => {
      if (completedRef.current) return;
      completedRef.current = true;
      setVerifiedPhone(phone);
      setError(null);
      void onVerifiedRef.current(phone);
      clearCloseTimer();
      closeTimerRef.current = setTimeout(() => {
        onCloseRef.current();
      }, 950);
    },
    [clearCloseTimer]
  );

  const startChallenge = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const json = await apiPost<StartResponse>("/api/auth/phone-verify/start");
      if (json.already_verified && json.phone) {
        finishVerified(json.phone);
        return;
      }

      if (json.code && json.expires_at && json.whatsapp_url) {
        setChallenge({
          code: json.code,
          status: "pending",
          error_message: null,
          expires_at: json.expires_at,
          prefill_text:
            json.prefill_text ?? `Verify Food Direct: ${json.code}`,
          whatsapp_url: json.whatsapp_url,
          business_phone: json.business_phone ?? "",
        });
        setNowMs(Date.now());
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not start WhatsApp verification."
      );
    } finally {
      setLoading(false);
    }
  }, [finishVerified]);

  const pollStatus = useCallback(async () => {
    if (completedRef.current) return;
    try {
      const json = await apiGet<StatusResponse>(
        "/api/auth/phone-verify/status"
      );
      if (json.phone_verified && json.phone) {
        finishVerified(json.phone);
        return;
      }

      if (json.pending_challenge) {
        const pc = json.pending_challenge;
        setChallenge((prev) => ({
          code: pc.code,
          status: pc.status,
          error_message: pc.error_message,
          expires_at: pc.expires_at,
          prefill_text:
            pc.prefill_text ??
            prev?.prefill_text ??
            `Verify Food Direct: ${pc.code}`,
          whatsapp_url: pc.whatsapp_url ?? prev?.whatsapp_url ?? "",
          business_phone: pc.business_phone ?? prev?.business_phone ?? "",
        }));
      }
    } catch {
      // Transient polling errors ignored silently
    }
  }, [finishVerified]);

  useEffect(() => {
    if (!visible) {
      completedRef.current = false;
      setVerifiedPhone(null);
      setChallenge(null);
      setError(null);
      clearCloseTimer();
      return;
    }

    completedRef.current = false;
    setVerifiedPhone(null);
    void startChallenge();

    return () => {
      clearCloseTimer();
    };
  }, [visible, startChallenge, clearCloseTimer]);

  // Countdown tick
  useEffect(() => {
    if (
      !visible ||
      !challenge ||
      challenge.status !== "pending" ||
      verifiedPhone
    ) {
      return;
    }
    const tick = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(tick);
  }, [visible, challenge, verifiedPhone]);

  // Poll every 2.5s + immediately when app returns to foreground from WhatsApp
  useEffect(() => {
    if (!visible || verifiedPhone) return;

    const interval = setInterval(() => {
      void pollStatus();
    }, POLL_INTERVAL_MS);

    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        void pollStatus();
      }
    });

    return () => {
      clearInterval(interval);
      sub.remove();
    };
  }, [visible, verifiedPhone, pollStatus]);

  const remainingMs = challenge ? Date.parse(challenge.expires_at) - nowMs : 0;
  const isExpired =
    challenge?.status === "expired" ||
    (challenge?.status === "pending" && remainingMs <= 0);
  const isConflict = challenge?.status === "conflict";
  const hasBusinessNumber = Boolean(challenge?.business_phone);

  const handleOpenWhatsApp = async () => {
    if (!challenge?.whatsapp_url) return;
    try {
      await Linking.openURL(challenge.whatsapp_url);
    } catch {
      setError("Could not open WhatsApp. Please send the code manually.");
    }
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <View
          style={[
            styles.sheet,
            { paddingBottom: Math.max(insets.bottom + 14, 28) },
          ]}
        >
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <View style={styles.iconCircle}>
                <MessageCircle size={18} color="#128C7E" />
              </View>
              <View style={styles.flex}>
                <Text style={styles.title}>Verify Phone on WhatsApp</Text>
                <Text style={styles.subtitle}>
                  {triggerReason === "checkout"
                    ? "Free 1-tap check before checkout"
                    : "Verify your account phone number (₹0)"}
                </Text>
              </View>
            </View>
            <Pressable
              onPress={onClose}
              style={styles.closeBtn}
              accessibilityLabel="Close verification modal"
            >
              <X size={18} color={COLORS.primary} />
            </Pressable>
          </View>

          {verifiedPhone ? (
            <View style={styles.centerBox}>
              <CheckCircle2 size={44} color={COLORS.accent} />
              <Text style={styles.verifiedTitle}>
                Phone verified ({verifiedPhone})
              </Text>
              <Text style={styles.mutedText}>
                {triggerReason === "checkout"
                  ? "Checkout is now unlocked!"
                  : "Your Food Direct account is verified."}
              </Text>
            </View>
          ) : loading && !challenge ? (
            <View style={styles.centerBox}>
              <ActivityIndicator size="large" color={COLORS.accent} />
              <Text style={styles.mutedText}>
                Generating your one-time WhatsApp code...
              </Text>
            </View>
          ) : error && !challenge ? (
            <View style={styles.bodyGap}>
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>{error}</Text>
              </View>
              <Pressable
                onPress={() => {
                  void startChallenge();
                }}
                style={styles.primaryBtn}
              >
                <RefreshCw size={16} color="#FFFFFF" />
                <Text style={styles.primaryBtnText}>Try Again</Text>
              </Pressable>
            </View>
          ) : challenge ? (
            <View style={styles.bodyGap}>
              {isConflict ? (
                <View style={styles.errorBox}>
                  <AlertTriangle size={16} color={COLORS.danger} />
                  <Text style={styles.errorText}>
                    {challenge.error_message ??
                      "This WhatsApp number is already linked to another Food Direct account."}
                  </Text>
                </View>
              ) : null}

              {isExpired && !isConflict ? (
                <View style={styles.warnBox}>
                  <AlertTriangle size={16} color="#92400E" />
                  <Text style={styles.warnText}>
                    This code expired. Generate a new code to verify your
                    WhatsApp number.
                  </Text>
                </View>
              ) : null}

              {!isConflict && !isExpired ? (
                <>
                  <Text style={styles.desc}>
                    Tap below to send the pre-filled message from WhatsApp. No
                    OTP waiting — we verify you as soon as you return.
                  </Text>

                  {hasBusinessNumber ? (
                    <Pressable
                      onPress={() => {
                        void handleOpenWhatsApp();
                      }}
                      style={styles.whatsappBtn}
                    >
                      <MessageCircle size={18} color="#FFFFFF" />
                      <Text style={styles.whatsappBtnText}>
                        Open WhatsApp to Verify
                      </Text>
                      <ExternalLink size={14} color="#FFFFFF" />
                    </Pressable>
                  ) : (
                    <View style={styles.warnBox}>
                      <Text style={styles.warnText}>
                        WhatsApp Business number is not configured yet. Please
                        contact support or sign in with mobile OTP.
                      </Text>
                    </View>
                  )}

                  <View style={styles.codeCard}>
                    <Text style={styles.codeLabel}>
                      OR SEND THIS EXACT MESSAGE
                    </Text>
                    <Text selectable style={styles.codeText}>
                      {challenge.prefill_text}
                    </Text>
                    {challenge.business_phone ? (
                      <Text style={styles.businessPhoneText}>
                        To: {challenge.business_phone}
                      </Text>
                    ) : null}
                  </View>

                  <View style={styles.waitingRow}>
                    <View style={styles.waitingLeft}>
                      <ActivityIndicator size="small" color={COLORS.accent} />
                      <Text style={styles.waitingText}>
                        Waiting for your WhatsApp message...
                      </Text>
                    </View>
                    <Text style={styles.timerText}>
                      {formatRemaining(remainingMs)}
                    </Text>
                  </View>
                </>
              ) : null}

              {isConflict || isExpired ? (
                <Pressable
                  disabled={loading}
                  onPress={() => {
                    void startChallenge();
                  }}
                  style={styles.primaryBtn}
                >
                  {loading ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <>
                      <RefreshCw size={16} color="#FFFFFF" />
                      <Text style={styles.primaryBtnText}>
                        Generate New Code
                      </Text>
                    </>
                  )}
                </Pressable>
              ) : null}

              {error ? <Text style={styles.inlineError}>{error}</Text> : null}

              <View style={styles.footerNote}>
                <ShieldCheck size={13} color={COLORS.accent} />
                <Text style={styles.footerNoteText}>
                  Used only for order &amp; delivery updates. Free forever.
                </Text>
              </View>
            </View>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.52)",
    justifyContent: "flex-end",
  },
  sheet: {
    backgroundColor: COLORS.white,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    padding: 18,
    gap: 14,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
  },
  iconCircle: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: "rgba(37,211,102,0.16)",
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    fontSize: 16,
    fontWeight: "800",
    color: COLORS.primary,
  },
  subtitle: {
    fontSize: 11,
    fontWeight: "600",
    color: COLORS.textMuted,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: COLORS.surfaceSubtle,
    alignItems: "center",
    justifyContent: "center",
  },
  centerBox: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 28,
    gap: 10,
  },
  verifiedTitle: {
    fontSize: 16,
    fontWeight: "800",
    color: COLORS.primary,
  },
  mutedText: {
    fontSize: 13,
    color: COLORS.textMuted,
    textAlign: "center",
  },
  bodyGap: {
    gap: 12,
  },
  desc: {
    fontSize: 13,
    lineHeight: 19,
    color: COLORS.textMuted,
  },
  whatsappBtn: {
    height: 48,
    borderRadius: 12,
    backgroundColor: "#25D366",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  whatsappBtnText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "800",
  },
  primaryBtn: {
    height: 46,
    borderRadius: 12,
    backgroundColor: COLORS.accent,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  primaryBtnText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "800",
  },
  codeCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceMuted,
    padding: 12,
    gap: 6,
  },
  codeLabel: {
    fontSize: 10,
    fontWeight: "800",
    color: COLORS.textMuted,
    letterSpacing: 0.4,
  },
  codeText: {
    backgroundColor: COLORS.white,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
    fontWeight: "800",
    color: COLORS.primary,
  },
  businessPhoneText: {
    fontSize: 11,
    fontWeight: "600",
    color: COLORS.textMuted,
  },
  waitingRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: "rgba(0,168,89,0.09)",
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  waitingLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
  },
  waitingText: {
    fontSize: 12,
    fontWeight: "700",
    color: "#008F4C",
    flexShrink: 1,
  },
  timerText: {
    fontSize: 12,
    fontWeight: "800",
    color: "#008F4C",
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "rgba(211,47,47,0.25)",
    backgroundColor: COLORS.dangerSoft,
    padding: 12,
  },
  errorText: {
    flex: 1,
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.danger,
  },
  warnBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#FCD34D",
    backgroundColor: "#FFFBEB",
    padding: 12,
  },
  warnText: {
    flex: 1,
    fontSize: 12,
    fontWeight: "700",
    color: "#92400E",
  },
  inlineError: {
    fontSize: 12,
    fontWeight: "600",
    color: COLORS.danger,
    textAlign: "center",
  },
  footerNote: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingTop: 2,
  },
  footerNoteText: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
});
