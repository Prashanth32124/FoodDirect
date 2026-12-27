import { useEffect, useRef, useState } from "react";
import { useRouter } from "expo-router";
import {
  Bike,
  ShieldCheck,
  ShoppingBag,
  Store,
  UserRound,
} from "lucide-react-native";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useAuth } from "@/context/AuthContext";
import { apiPatch } from "@/lib/api";

type DevRole = "customer" | "driver" | "merchant";

const OTP_LENGTH = 6;
const RESEND_SECONDS = 30;

const BRAND = {
  bg: "#FFFFFF",
  surface: "#F4F5F7",
  border: "#EAECEF",
  primary: "#00A859",
  ink: "#111827",
  muted: "#686B78",
  danger: "#D32F2F",
  dangerSoft: "#FEF2F2",
  accentPill: "#FF2E7E",
};

const DEV_ROLES: {
  key: DevRole;
  label: string;
  subtitle: string;
  href: "/(customer)" | "/(driver)" | "/(merchant)";
  Icon: typeof ShoppingBag;
}[] = [
  {
    key: "customer",
    label: "Customer",
    subtitle: "Browse menus & order",
    href: "/(customer)",
    Icon: ShoppingBag,
  },
  {
    key: "driver",
    label: "Rider",
    subtitle: "Accept trips & scan QR",
    href: "/(driver)",
    Icon: Bike,
  },
  {
    key: "merchant",
    label: "Merchant",
    subtitle: "Incoming orders & QR",
    href: "/(merchant)",
    Icon: Store,
  },
];

function routeForRole(role: string): "/(customer)" | "/(driver)" | "/(merchant)" {
  if (role === "driver") return "/(driver)";
  if (role === "merchant") return "/(merchant)";
  return "/(customer)";
}

export default function LoginScreen() {
  const router = useRouter();
  const {
    signInWithDevRole,
    signInWithGoogle,
    sendPhoneOtp,
    verifyPhoneOtp,
    refreshMe,
    error,
    clearError,
  } = useAuth();

  const [step, setStep] = useState<"phone" | "otp" | "profile">("phone");
  const [partnerMode, setPartnerMode] = useState(false);

  const [phoneDigits, setPhoneDigits] = useState("");
  const [otpDigits, setOtpDigits] = useState<string[]>(
    Array(OTP_LENGTH).fill("")
  );
  const otpRefs = useRef<Array<{ focus: () => void } | null>>([]);
  const [resendSeconds, setResendSeconds] = useState(0);

  const [fullName, setFullName] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const devBypassEnabled = process.env.EXPO_PUBLIC_DEV_AUTH_BYPASS === "true";
  const normalizedPhone = `+91${phoneDigits}`;
  const otpCode = otpDigits.join("");
  const displayError = localError ?? error;

  useEffect(() => {
    if (step !== "otp" || resendSeconds <= 0) return;
    const timer = setInterval(() => {
      setResendSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [step, resendSeconds]);

  const handleSendOtp = async () => {
    clearError();
    setLocalError(null);
    if (phoneDigits.length !== 10) {
      setLocalError("Please enter a valid 10-digit Indian mobile number.");
      return;
    }
    setBusyKey("send-otp");
    try {
      await sendPhoneOtp(normalizedPhone);
      setOtpDigits(Array(OTP_LENGTH).fill(""));
      setStep("otp");
      setResendSeconds(RESEND_SECONDS);
      setTimeout(() => otpRefs.current[0]?.focus(), 80);
    } catch {
      // Surfaced via AuthContext
    } finally {
      setBusyKey(null);
    }
  };

  const handleResendOtp = async () => {
    if (resendSeconds > 0 || busyKey !== null) return;
    clearError();
    setLocalError(null);
    setBusyKey("resend-otp");
    try {
      await sendPhoneOtp(normalizedPhone);
      setOtpDigits(Array(OTP_LENGTH).fill(""));
      setResendSeconds(RESEND_SECONDS);
      otpRefs.current[0]?.focus();
    } catch {
      // Surfaced via AuthContext
    } finally {
      setBusyKey(null);
    }
  };

  const applyOtpChange = (index: number, raw: string) => {
    setLocalError(null);
    const cleaned = raw.replace(/\D/g, "");
    if (!cleaned) {
      setOtpDigits((prev) => {
        const next = [...prev];
        next[index] = "";
        return next;
      });
      return;
    }

    const startIdx = cleaned.length >= OTP_LENGTH ? 0 : index;
    setOtpDigits((prev) => {
      const next = [...prev];
      const chars = cleaned.slice(0, OTP_LENGTH - startIdx).split("");
      chars.forEach((ch, offset) => {
        next[startIdx + offset] = ch;
      });
      return next;
    });

    const nextIdx = Math.min(OTP_LENGTH - 1, startIdx + cleaned.length);
    otpRefs.current[nextIdx]?.focus();
  };

  const handleVerifyOtp = async () => {
    clearError();
    setLocalError(null);
    if (otpCode.length !== OTP_LENGTH) {
      setLocalError("Enter the 6-digit OTP sent to your phone.");
      return;
    }
    setBusyKey("verify-otp");
    try {
      const authedUser = await verifyPhoneOtp(normalizedPhone, otpCode);
      if (authedUser.role === "customer" && !authedUser.full_name?.trim()) {
        setStep("profile");
        return;
      }
      router.replace(routeForRole(authedUser.role));
    } catch {
      // Surfaced via AuthContext
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveProfile = async () => {
    clearError();
    setLocalError(null);
    const trimmed = fullName.trim();
    if (trimmed.length < 2) {
      setLocalError("Please enter your name (at least 2 characters).");
      return;
    }
    setBusyKey("save-profile");
    try {
      await apiPatch("/api/me", { full_name: trimmed });
      await refreshMe().catch(() => undefined);
      router.replace("/(customer)");
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : "Could not save your name."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleGoogleSignIn = async () => {
    clearError();
    setLocalError(null);
    setBusyKey("google");
    try {
      const authedUser = await signInWithGoogle();
      if (authedUser.role === "customer" && !authedUser.full_name?.trim()) {
        setStep("profile");
        return;
      }
      router.replace(routeForRole(authedUser.role));
    } catch (err) {
      if (err instanceof Error && err.name === "GOOGLE_CANCELLED") {
        return;
      }
      // Other errors surfaced via AuthContext
    } finally {
      setBusyKey(null);
    }
  };

  const handleDevRolePress = async (
    role: DevRole,
    href: "/(customer)" | "/(driver)" | "/(merchant)"
  ) => {
    clearError();
    setLocalError(null);
    setBusyKey(role);
    try {
      await signInWithDevRole(role);
      router.replace(href);
    } catch {
      // Surfaced via AuthContext
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={["top", "bottom", "left", "right"]}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          {/* Appetizing Light Food Direct Header */}
          <View style={styles.heroBanner}>
            <View style={styles.heroTopRow}>
              <View style={styles.brandRow}>
                <View style={styles.logoMark}>
                  <Text style={styles.logoText}>FD</Text>
                </View>
                <Text style={styles.brandName}>Food Direct</Text>
              </View>
              <View style={styles.markupPill}>
                <Text style={styles.markupPillText}>0% MARKUP</Text>
              </View>
            </View>
            <Text style={styles.heroTitle}>
              Exact restaurant menu prices.{"\n"}Delivered fresh in Vijayawada.
            </Text>
            <Text style={styles.heroSubtitle}>
              ₹0 platform fee • Instant Counter QR settlement • Live order map
            </Text>
          </View>

          <View style={styles.formSection}>
            {step === "phone" && (
              <View style={styles.headingBlock}>
                <Text style={styles.heading}>
                  {partnerMode ? "Partner & Rider Sign In" : "Log in or sign up"}
                </Text>
                <Text style={styles.subheading}>
                  {partnerMode
                    ? "Sign in with your registered Kitchen or Rider mobile number."
                    : "Enter your 10-digit mobile number to continue."}
                </Text>
              </View>
            )}

            {step === "otp" && (
              <View style={styles.headingBlock}>
                <Text style={styles.heading}>Enter verification code</Text>
                <Text style={styles.subheading}>
                  Sent to +91 {phoneDigits.slice(0, 5)} {phoneDigits.slice(5)}{" "}
                  <Text
                    style={styles.linkText}
                    onPress={() => {
                      setStep("phone");
                      setOtpDigits(Array(OTP_LENGTH).fill(""));
                      setLocalError(null);
                      clearError();
                    }}
                  >
                    Change number
                  </Text>
                </Text>
              </View>
            )}

            {step === "profile" && (
              <View style={styles.headingBlock}>
                <View style={styles.profileIconBox}>
                  <UserRound size={22} color={BRAND.primary} />
                </View>
                <Text style={styles.heading}>Finish setting up your profile</Text>
                <Text style={styles.subheading}>
                  Tell us what to call you on receipts and delivery updates.
                </Text>
              </View>
            )}

            {displayError && (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>{displayError}</Text>
              </View>
            )}

            {step === "phone" && (
              <View style={styles.fieldGroup}>
                {!partnerMode && (
                  <>
                    <Pressable
                      disabled={busyKey !== null}
                      onPress={() => {
                        void handleGoogleSignIn();
                      }}
                      style={({ pressed }) => [
                        styles.googleButton,
                        busyKey !== null && styles.disabledButton,
                        pressed && styles.buttonPressed,
                      ]}
                    >
                      {busyKey === "google" ? (
                        <ActivityIndicator size="small" color={BRAND.primary} />
                      ) : (
                        <>
                          <View style={styles.googleBadge}>
                            <Text style={styles.googleBadgeText}>G</Text>
                          </View>
                          <Text style={styles.googleButtonText}>
                            Continue with Google
                          </Text>
                        </>
                      )}
                    </Pressable>

                    <View style={styles.orRow}>
                      <View style={styles.orLine} />
                      <Text style={styles.orText}>OR MOBILE OTP</Text>
                      <View style={styles.orLine} />
                    </View>
                  </>
                )}

                <Text style={styles.label}>MOBILE NUMBER</Text>
                <View style={styles.phoneWrap}>
                  <View style={styles.prefixBox}>
                    <Text style={styles.prefixText}>IN +91</Text>
                  </View>
                  <TextInput
                    value={phoneDigits}
                    onChangeText={(text) => {
                      setPhoneDigits(text.replace(/\D/g, "").slice(0, 10));
                      setLocalError(null);
                    }}
                    placeholder="98765 43210"
                    placeholderTextColor={BRAND.muted}
                    keyboardType="number-pad"
                    maxLength={10}
                    style={styles.phoneInput}
                  />
                </View>

                <Pressable
                  disabled={busyKey !== null || phoneDigits.length !== 10}
                  onPress={() => {
                    void handleSendOtp();
                  }}
                  style={({ pressed }) => [
                    styles.primaryButton,
                    (busyKey !== null || phoneDigits.length !== 10) &&
                      styles.disabledButton,
                    pressed && styles.buttonPressed,
                  ]}
                >
                  {busyKey === "send-otp" ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Text style={styles.primaryButtonText}>Continue</Text>
                  )}
                </Pressable>
              </View>
            )}

            {step === "otp" && (
              <View style={styles.fieldGroup}>
                <View style={styles.otpRow}>
                  {otpDigits.map((digit, index) => (
                    <TextInput
                      key={index}
                      ref={(el) => {
                        otpRefs.current[index] = el as { focus: () => void } | null;
                      }}
                      value={digit}
                      onChangeText={(text) => applyOtpChange(index, text)}
                      onKeyPress={({ nativeEvent }) => {
                        if (nativeEvent.key === "Backspace" && !digit && index > 0) {
                          setOtpDigits((prev) => {
                            const next = [...prev];
                            next[index - 1] = "";
                            return next;
                          });
                          otpRefs.current[index - 1]?.focus();
                        }
                      }}
                      keyboardType="number-pad"
                      maxLength={index === 0 ? OTP_LENGTH : 1}
                      textContentType={index === 0 ? "oneTimeCode" : "none"}
                      autoComplete={index === 0 ? "sms-otp" : "off"}
                      style={styles.otpBox}
                    />
                  ))}
                </View>

                <Pressable
                  disabled={busyKey !== null || otpCode.length !== OTP_LENGTH}
                  onPress={() => {
                    void handleVerifyOtp();
                  }}
                  style={({ pressed }) => [
                    styles.primaryButton,
                    (busyKey !== null || otpCode.length !== OTP_LENGTH) &&
                      styles.disabledButton,
                    pressed && styles.buttonPressed,
                  ]}
                >
                  {busyKey === "verify-otp" ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Text style={styles.primaryButtonText}>
                      Verify &amp; Continue
                    </Text>
                  )}
                </Pressable>

                <Text style={styles.resendLine}>
                  Didn&apos;t get the code?{" "}
                  {resendSeconds > 0 ? (
                    <Text style={styles.resendTimer}>
                      Resend OTP in {resendSeconds}s
                    </Text>
                  ) : (
                    <Text
                      style={styles.linkText}
                      onPress={() => {
                        void handleResendOtp();
                      }}
                    >
                      {busyKey === "resend-otp" ? "Sending..." : "Resend OTP"}
                    </Text>
                  )}
                </Text>
              </View>
            )}

            {step === "profile" && (
              <View style={styles.fieldGroup}>
                <Text style={styles.label}>FULL NAME</Text>
                <TextInput
                  value={fullName}
                  onChangeText={(text) => {
                    setFullName(text);
                    setLocalError(null);
                  }}
                  placeholder="e.g. Arjun Rao"
                  placeholderTextColor={BRAND.muted}
                  autoFocus
                  maxLength={80}
                  style={styles.nameInput}
                />

                <Pressable
                  disabled={busyKey !== null || fullName.trim().length < 2}
                  onPress={() => {
                    void handleSaveProfile();
                  }}
                  style={({ pressed }) => [
                    styles.primaryButton,
                    (busyKey !== null || fullName.trim().length < 2) &&
                      styles.disabledButton,
                    pressed && styles.buttonPressed,
                  ]}
                >
                  {busyKey === "save-profile" ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Text style={styles.primaryButtonText}>Start Ordering</Text>
                  )}
                </Pressable>

                <Pressable
                  onPress={() => router.replace("/(customer)")}
                  style={styles.skipBtn}
                >
                  <Text style={styles.skipText}>Skip for now</Text>
                </Pressable>
              </View>
            )}

            {step === "phone" && (
              <View style={styles.partnerToggleRow}>
                <Pressable
                  onPress={() => {
                    setPartnerMode((p) => !p);
                    setLocalError(null);
                    clearError();
                  }}
                >
                  {partnerMode ? (
                    <Text style={styles.linkText}>
                      Back to customer log in / sign up
                    </Text>
                  ) : (
                    <Text style={styles.partnerPrompt}>
                      Partner or Rider?{" "}
                      <Text style={styles.linkText}>Sign in here</Text>
                    </Text>
                  )}
                </Pressable>
              </View>
            )}

            {devBypassEnabled && step === "phone" && (
              <View style={styles.devPanel}>
                <View style={styles.devHeader}>
                  <ShieldCheck size={14} color={BRAND.primary} />
                  <Text style={styles.devTitle}>LOCAL DEV AUTH BYPASS</Text>
                </View>
                <View style={styles.devGrid}>
                  {DEV_ROLES.map(({ key, label, href, Icon }) => {
                    const isBusy = busyKey === key;
                    return (
                      <Pressable
                        key={key}
                        disabled={busyKey !== null}
                        onPress={() => {
                          void handleDevRolePress(key, href);
                        }}
                        style={styles.devRoleBtn}
                      >
                        {isBusy ? (
                          <ActivityIndicator size="small" color={BRAND.primary} />
                        ) : (
                          <Icon size={15} color={BRAND.ink} />
                        )}
                        <Text style={styles.devRoleLabel}>{label}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: BRAND.ink,
  },
  flex: {
    flex: 1,
    backgroundColor: BRAND.bg,
  },
  scrollContent: {
    flexGrow: 1,
    backgroundColor: BRAND.bg,
  },
  heroBanner: {
    backgroundColor: BRAND.ink,
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: 24,
    gap: 10,
  },
  heroTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  logoMark: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: BRAND.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  logoText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "800",
  },
  brandName: {
    color: "#FFFFFF",
    fontSize: 18,
    fontWeight: "800",
  },
  markupPill: {
    backgroundColor: BRAND.accentPill,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  markupPillText: {
    color: "#FFFFFF",
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  heroTitle: {
    color: "#FFFFFF",
    fontSize: 22,
    fontWeight: "800",
    lineHeight: 28,
    marginTop: 4,
  },
  heroSubtitle: {
    color: "rgba(255,255,255,0.8)",
    fontSize: 12,
    fontWeight: "600",
  },
  formSection: {
    padding: 20,
    gap: 18,
  },
  headingBlock: {
    gap: 6,
  },
  heading: {
    fontSize: 24,
    fontWeight: "800",
    color: BRAND.ink,
  },
  subheading: {
    fontSize: 14,
    color: BRAND.muted,
    lineHeight: 20,
  },
  profileIconBox: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: "rgba(0,168,89,0.1)",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  errorBox: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "rgba(211,47,47,0.25)",
    backgroundColor: BRAND.dangerSoft,
    padding: 12,
  },
  errorText: {
    color: BRAND.danger,
    fontSize: 13,
    fontWeight: "600",
  },
  fieldGroup: {
    gap: 12,
  },
  label: {
    fontSize: 11,
    fontWeight: "800",
    color: BRAND.muted,
    letterSpacing: 0.5,
  },
  phoneWrap: {
    flexDirection: "row",
    alignItems: "center",
    height: 50,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: BRAND.border,
    backgroundColor: BRAND.surface,
    paddingHorizontal: 12,
    gap: 10,
  },
  prefixBox: {
    borderRightWidth: 1,
    borderRightColor: BRAND.border,
    paddingRight: 10,
  },
  prefixText: {
    fontSize: 14,
    fontWeight: "800",
    color: BRAND.ink,
  },
  phoneInput: {
    flex: 1,
    fontSize: 15,
    fontWeight: "700",
    color: BRAND.ink,
  },
  nameInput: {
    height: 50,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: BRAND.border,
    backgroundColor: BRAND.surface,
    paddingHorizontal: 14,
    fontSize: 15,
    fontWeight: "600",
    color: BRAND.ink,
  },
  otpRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 8,
  },
  otpBox: {
    flex: 1,
    height: 54,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: BRAND.border,
    backgroundColor: BRAND.surface,
    textAlign: "center",
    fontSize: 20,
    fontWeight: "800",
    color: BRAND.ink,
  },
  primaryButton: {
    height: 50,
    borderRadius: 12,
    backgroundColor: BRAND.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryButtonText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "800",
  },
  disabledButton: {
    opacity: 0.5,
  },
  buttonPressed: {
    opacity: 0.88,
  },
  resendLine: {
    textAlign: "center",
    fontSize: 13,
    color: BRAND.muted,
  },
  resendTimer: {
    fontWeight: "800",
    color: BRAND.ink,
  },
  linkText: {
    fontWeight: "800",
    color: BRAND.primary,
  },
  skipBtn: {
    alignItems: "center",
    paddingVertical: 8,
  },
  skipText: {
    fontSize: 13,
    fontWeight: "600",
    color: BRAND.muted,
  },
  partnerToggleRow: {
    borderTopWidth: 1,
    borderTopColor: BRAND.border,
    paddingTop: 16,
    alignItems: "center",
  },
  partnerPrompt: {
    fontSize: 13,
    color: BRAND.muted,
    fontWeight: "600",
  },
  devPanel: {
    borderRadius: 14,
    borderWidth: 1,
    borderColor: BRAND.border,
    backgroundColor: BRAND.surface,
    padding: 12,
    gap: 10,
  },
  devHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  devTitle: {
    fontSize: 11,
    fontWeight: "800",
    color: BRAND.ink,
    letterSpacing: 0.4,
  },
  devGrid: {
    flexDirection: "row",
    gap: 8,
  },
  devRoleBtn: {
    flex: 1,
    height: 40,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: BRAND.border,
    backgroundColor: "#FFFFFF",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  devRoleLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: BRAND.ink,
  },
  googleButton: {
    height: 50,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: BRAND.border,
    backgroundColor: "#FFFFFF",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  googleBadge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: "#F4F5F7",
    alignItems: "center",
    justifyContent: "center",
  },
  googleBadgeText: {
    color: "#4285F4",
    fontSize: 14,
    fontWeight: "900",
  },
  googleButtonText: {
    color: BRAND.ink,
    fontSize: 15,
    fontWeight: "700",
  },
  orRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginVertical: 2,
  },
  orLine: {
    flex: 1,
    height: 1,
    backgroundColor: BRAND.border,
  },
  orText: {
    fontSize: 10,
    fontWeight: "800",
    color: BRAND.muted,
    letterSpacing: 0.6,
  },
});
