import { useState } from "react";
import { useRouter } from "expo-router";
import {
  Bike,
  Eye,
  EyeOff,
  MessageCircle,
  ShieldCheck,
  ShoppingBag,
  Store,
  UserRound,
} from "lucide-react-native";
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Linking,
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
  href: "/(customer)" | "/(driver)" | "/(merchant)";
  Icon: typeof ShoppingBag;
}[] = [
  {
    key: "customer",
    label: "Customer",
    href: "/(customer)",
    Icon: ShoppingBag,
  },
  {
    key: "driver",
    label: "Rider",
    href: "/(driver)",
    Icon: Bike,
  },
  {
    key: "merchant",
    label: "Merchant",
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
    signInWithPassword,
    refreshMe,
    error,
    clearError,
  } = useAuth();

  const [step, setStep] = useState<"auth" | "profile">("auth");
  const [partnerMode, setPartnerMode] = useState(false);

  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const [fullName, setFullName] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const devBypassEnabled = process.env.EXPO_PUBLIC_DEV_AUTH_BYPASS === "true";
  const displayError = localError ?? error;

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

  const handlePasswordSignIn = async () => {
    clearError();
    setLocalError(null);
    const trimmed = identifier.trim();
    if (!trimmed) {
      setLocalError("Enter your registered email or mobile number.");
      return;
    }
    if (!password) {
      setLocalError("Enter your password.");
      return;
    }
    const isEmail = trimmed.includes("@");
    const digits = trimmed.replace(/\D/g, "");
    if (!isEmail && (digits.length < 10 || digits.length > 15)) {
      setLocalError("Enter a valid email address or 10-digit mobile number.");
      return;
    }

    setBusyKey("password");
    try {
      const authedUser = await signInWithPassword(trimmed, password);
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
                <Image
                  source={require("../../../assets/images/logo-mark.png")}
                  style={styles.logoImage}
                />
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
            {step === "auth" && (
              <View style={styles.headingBlock}>
                <Text style={styles.heading}>
                  {partnerMode ? "Partner & Rider Sign In" : "Log in or sign up"}
                </Text>
                <Text style={styles.subheading}>
                  {partnerMode
                    ? "Sign in with your registered Kitchen or Rider email or mobile number and password."
                    : "Sign in with Google to order fresh food. Verify your WhatsApp number free in 1 tap before checkout."}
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

            {step === "auth" && !partnerMode && (
              <View style={styles.fieldGroup}>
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

                <View style={styles.waInfoBox}>
                  <MessageCircle size={16} color={BRAND.primary} />
                  <Text style={styles.waInfoText}>
                    <Text style={styles.waInfoBold}>Zero SMS wait:</Text> verify
                    your phone in 1 tap on WhatsApp after signing in (₹0 free).
                  </Text>
                </View>
              </View>
            )}

            {step === "auth" && partnerMode && (
              <View style={styles.fieldGroup}>
                <Text style={styles.label}>EMAIL OR MOBILE NUMBER</Text>
                <TextInput
                  value={identifier}
                  onChangeText={(text) => {
                    setIdentifier(text);
                    setLocalError(null);
                  }}
                  placeholder="name@example.com or 9876543210"
                  placeholderTextColor={BRAND.muted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={styles.textInput}
                />

                <Text style={styles.label}>PASSWORD</Text>
                <View style={styles.passwordWrap}>
                  <TextInput
                    value={password}
                    onChangeText={(text) => {
                      setPassword(text);
                      setLocalError(null);
                    }}
                    placeholder="Enter your password"
                    placeholderTextColor={BRAND.muted}
                    secureTextEntry={!showPassword}
                    style={styles.passwordInput}
                  />
                  <Pressable
                    onPress={() => setShowPassword((prev) => !prev)}
                    hitSlop={8}
                    accessibilityLabel={
                      showPassword ? "Hide password" : "Show password"
                    }
                  >
                    {showPassword ? (
                      <EyeOff size={18} color={BRAND.muted} />
                    ) : (
                      <Eye size={18} color={BRAND.muted} />
                    )}
                  </Pressable>
                </View>

                <Pressable
                  disabled={busyKey !== null || !identifier.trim() || !password}
                  onPress={() => {
                    void handlePasswordSignIn();
                  }}
                  style={({ pressed }) => [
                    styles.primaryButton,
                    (busyKey !== null || !identifier.trim() || !password) &&
                      styles.disabledButton,
                    pressed && styles.buttonPressed,
                  ]}
                >
                  {busyKey === "password" ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Text style={styles.primaryButtonText}>Sign In</Text>
                  )}
                </Pressable>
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
                  style={styles.textInput}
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

            {step === "auth" && (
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
                      Back to customer Continue with Google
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

            {devBypassEnabled && step === "auth" && (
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
            <View style={styles.legalLinksRow}>
              <Pressable
                onPress={() => {
                  void Linking.openURL("https://food-direct-rosy.vercel.app/privacy");
                }}
              >
                <Text style={styles.legalLink}>Privacy Policy</Text>
              </Pressable>
              <Text style={styles.legalDot}>•</Text>
              <Pressable
                onPress={() => {
                  void Linking.openURL("https://food-direct-rosy.vercel.app/terms");
                }}
              >
                <Text style={styles.legalLink}>Terms &amp; Conditions</Text>
              </Pressable>
            </View>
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
  logoImage: {
    width: 36,
    height: 36,
    borderRadius: 8,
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
  textInput: {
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
  passwordWrap: {
    flexDirection: "row",
    alignItems: "center",
    height: 50,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: BRAND.border,
    backgroundColor: BRAND.surface,
    paddingHorizontal: 14,
    gap: 10,
  },
  passwordInput: {
    flex: 1,
    fontSize: 15,
    fontWeight: "600",
    color: BRAND.ink,
  },
  googleButton: {
    height: 52,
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
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: "#F4F5F7",
    alignItems: "center",
    justifyContent: "center",
  },
  googleBadgeText: {
    color: "#4285F4",
    fontSize: 15,
    fontWeight: "900",
  },
  googleButtonText: {
    color: BRAND.ink,
    fontSize: 15,
    fontWeight: "800",
  },
  waInfoBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "rgba(0,168,89,0.22)",
    backgroundColor: "rgba(0,168,89,0.06)",
    padding: 12,
  },
  waInfoText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 18,
    color: BRAND.ink,
    fontWeight: "500",
  },
  waInfoBold: {
    fontWeight: "800",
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
  legalLinksRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingTop: 4,
  },
  legalLink: {
    fontSize: 12,
    fontWeight: "700",
    color: BRAND.primary,
    textDecorationLine: "underline",
  },
  legalDot: {
    fontSize: 12,
    color: BRAND.muted,
  },
});
