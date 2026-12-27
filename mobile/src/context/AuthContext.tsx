import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import * as WebBrowser from "expo-web-browser";
import { z } from "zod";

import {
  ApiError,
  apiGet,
  apiPost,
  setApiAccessToken,
  setApiTokenProvider,
} from "@/lib/api";
import { registerForPushNotificationsAsync } from "@/lib/notifications";
import { ChunkedSecureStoreAdapter, getSupabaseClient } from "@/lib/supabase";

WebBrowser.maybeCompleteAuthSession();

const DEV_TOKEN_STORAGE_KEY = "fd_mobile_dev_token";
const GOOGLE_OAUTH_REDIRECT_URL = "fooddirect://auth/callback";

export type MobileRole = "customer" | "driver" | "merchant" | "admin";

export interface AuthUser {
  id: string;
  phone: string;
  full_name: string | null;
  role: MobileRole;
  is_active: boolean;
  phone_verified: boolean;
  source?: "supabase" | "dev";
}

export interface WalletSummary {
  cached_balance_paise: number;
  held_balance_paise: number;
}

const userSchema = z.object({
  id: z.string(),
  phone: z.string(),
  full_name: z.string().nullable(),
  role: z.enum(["customer", "driver", "merchant", "admin"]),
  is_active: z.boolean(),
  phone_verified: z.boolean().default(false),
  source: z.enum(["supabase", "dev"]).optional(),
});

const walletSchema = z.object({
  cached_balance_paise: z.number().int().nonnegative(),
  held_balance_paise: z.number().int().nonnegative(),
});

const devLoginResponseSchema = z.object({
  token: z.string().min(1),
  user: userSchema,
});

const meResponseSchema = z.object({
  user: userSchema,
  wallet: walletSchema,
});

const EMPTY_WALLET: WalletSummary = {
  cached_balance_paise: 0,
  held_balance_paise: 0,
};

function isSupabaseConfigured(): boolean {
  return Boolean(
    process.env.EXPO_PUBLIC_SUPABASE_URL &&
      process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY
  );
}

interface AuthContextValue {
  user: AuthUser | null;
  wallet: WalletSummary;
  isLoading: boolean;
  isAuthenticated: boolean;
  error: string | null;
  clearError: () => void;
  signInWithDevRole: (
    role: "customer" | "driver" | "merchant"
  ) => Promise<AuthUser>;
  signInWithGoogle: () => Promise<AuthUser>;
  sendPhoneOtp: (phoneE164: string) => Promise<void>;
  verifyPhoneOtp: (phoneE164: string, otpToken: string) => Promise<AuthUser>;
  refreshMe: () => Promise<AuthUser | null>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [wallet, setWallet] = useState<WalletSummary>(EMPTY_WALLET);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Register Android notification channel + Expo push token once per signed-in user
  useEffect(() => {
    if (!user?.id) return;
    void registerForPushNotificationsAsync();
  }, [user?.id]);

  const clearError = useCallback(() => setError(null), []);

  const refreshMe = useCallback(async (): Promise<AuthUser | null> => {
    const me = await apiGet("/api/me", { schema: meResponseSchema });
    setUser(me.user);
    setWallet(me.wallet);
    return me.user;
  }, []);

  useEffect(() => {
    let active = true;
    let unsubscribeAuth: (() => void) | undefined;

    setApiTokenProvider(async (forceRefresh = false) => {
      const savedDevToken =
        await ChunkedSecureStoreAdapter.getItem(DEV_TOKEN_STORAGE_KEY);
      if (savedDevToken) {
        return savedDevToken;
      }

      if (!isSupabaseConfigured()) {
        return null;
      }

      const supabase = getSupabaseClient();
      if (forceRefresh) {
        const { data, error: refreshError } =
          await supabase.auth.refreshSession();
        if (refreshError) {
          return null;
        }
        return data.session?.access_token ?? null;
      }

      const {
        data: { session },
      } = await supabase.auth.getSession();
      return session?.access_token ?? null;
    });

    if (isSupabaseConfigured()) {
      try {
        const supabase = getSupabaseClient();
        const {
          data: { subscription },
        } = supabase.auth.onAuthStateChange((event, session) => {
          if (!active) return;

          if (
            event === "SIGNED_IN" ||
            event === "TOKEN_REFRESHED" ||
            event === "USER_UPDATED"
          ) {
            if (session?.access_token) {
              setApiAccessToken(session.access_token);
            }
          } else if (event === "SIGNED_OUT") {
            void (async () => {
              const savedDevToken =
                await ChunkedSecureStoreAdapter.getItem(DEV_TOKEN_STORAGE_KEY);
              if (!savedDevToken && active) {
                setApiAccessToken(null);
                setUser(null);
                setWallet(EMPTY_WALLET);
              }
            })();
          }
        });
        unsubscribeAuth = () => subscription.unsubscribe();
      } catch {
        // Ignore listener setup errors if Supabase env is incomplete
      }
    }

    async function restoreSession() {
      try {
        const savedDevToken =
          await ChunkedSecureStoreAdapter.getItem(DEV_TOKEN_STORAGE_KEY);

        if (savedDevToken) {
          setApiAccessToken(savedDevToken);
          try {
            const me = await apiGet("/api/me", { schema: meResponseSchema });
            if (active) {
              setUser(me.user);
              setWallet(me.wallet);
            }
            return;
          } catch {
            await ChunkedSecureStoreAdapter.removeItem(DEV_TOKEN_STORAGE_KEY);
            setApiAccessToken(null);
          }
        }

        if (isSupabaseConfigured()) {
          const supabase = getSupabaseClient();
          const {
            data: { session },
          } = await supabase.auth.getSession();

          if (session?.access_token) {
            setApiAccessToken(session.access_token);
            try {
              const me = await apiGet("/api/me", { schema: meResponseSchema });
              if (active) {
                setUser(me.user);
                setWallet(me.wallet);
              }
            } catch {
              setApiAccessToken(null);
            }
          }
        }
      } catch {
        // Leave user unauthenticated on restore failure
      } finally {
        if (active) {
          setIsLoading(false);
        }
      }
    }

    void restoreSession();
    return () => {
      active = false;
      setApiTokenProvider(null);
      if (unsubscribeAuth) {
        unsubscribeAuth();
      }
    };
  }, []);

  const signInWithDevRole = useCallback(
    async (role: "customer" | "driver" | "merchant"): Promise<AuthUser> => {
      setError(null);
      try {
        const loginRes = await apiPost(
          "/api/auth/dev-login",
          { role },
          { schema: devLoginResponseSchema }
        );

        await ChunkedSecureStoreAdapter.setItem(
          DEV_TOKEN_STORAGE_KEY,
          loginRes.token
        );
        setApiAccessToken(loginRes.token);

        const me = await apiGet("/api/me", {
          accessToken: loginRes.token,
          schema: meResponseSchema,
        });

        setUser(me.user);
        setWallet(me.wallet);
        return me.user;
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : "Failed to sign in via local dev login.";
        setError(message);
        throw err;
      }
    },
    []
  );

  const signInWithGoogle = useCallback(async (): Promise<AuthUser> => {
    setError(null);
    try {
      const supabase = getSupabaseClient();
      const { data, error: oauthError } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: GOOGLE_OAUTH_REDIRECT_URL,
          skipBrowserRedirect: true,
        },
      });

      if (oauthError || !data?.url) {
        throw oauthError ?? new Error("Could not start Google sign-in.");
      }

      const result = await WebBrowser.openAuthSessionAsync(
        data.url,
        GOOGLE_OAUTH_REDIRECT_URL
      );

      if (result.type !== "success" || !result.url) {
        const cancelErr = new Error("Google sign-in was cancelled.");
        cancelErr.name = "GOOGLE_CANCELLED";
        throw cancelErr;
      }

      const returnedUrl = new URL(result.url);
      const queryParams = returnedUrl.searchParams;
      const hashFragment = returnedUrl.hash.startsWith("#")
        ? returnedUrl.hash.slice(1)
        : returnedUrl.hash;
      const hashParams = new URLSearchParams(hashFragment);

      const urlError =
        queryParams.get("error_description") ||
        hashParams.get("error_description") ||
        queryParams.get("error") ||
        hashParams.get("error");
      if (urlError) {
        throw new Error(urlError);
      }

      let accessToken: string | null = null;
      const authCode = queryParams.get("code");
      const hashAccessToken = hashParams.get("access_token");
      const hashRefreshToken = hashParams.get("refresh_token");

      if (authCode) {
        const { data: sessionData, error: exchangeError } =
          await supabase.auth.exchangeCodeForSession(authCode);
        if (exchangeError || !sessionData.session?.access_token) {
          throw (
            exchangeError ??
            new Error("Google sign-in could not establish a session.")
          );
        }
        accessToken = sessionData.session.access_token;
      } else if (hashAccessToken && hashRefreshToken) {
        const { data: sessionData, error: setSessionError } =
          await supabase.auth.setSession({
            access_token: hashAccessToken,
            refresh_token: hashRefreshToken,
          });
        if (setSessionError || !sessionData.session?.access_token) {
          throw (
            setSessionError ??
            new Error("Google sign-in could not establish a session.")
          );
        }
        accessToken = sessionData.session.access_token;
      } else {
        throw new Error("Google sign-in returned no authorization token.");
      }

      await ChunkedSecureStoreAdapter.removeItem(DEV_TOKEN_STORAGE_KEY);
      setApiAccessToken(accessToken);

      const me = await apiGet("/api/me", {
        accessToken,
        schema: meResponseSchema,
      });

      setUser(me.user);
      setWallet(me.wallet);
      return me.user;
    } catch (err) {
      if (err instanceof Error && err.name === "GOOGLE_CANCELLED") {
        throw err;
      }
      const message =
        err instanceof Error ? err.message : "Failed to sign in with Google.";
      setError(message);
      throw err;
    }
  }, []);

  const sendPhoneOtp = useCallback(async (phoneE164: string): Promise<void> => {
    setError(null);
    try {
      const supabase = getSupabaseClient();
      const { error: otpError } = await supabase.auth.signInWithOtp({
        phone: phoneE164,
        options: { shouldCreateUser: true },
      });
      if (otpError) {
        throw otpError;
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to send OTP.";
      setError(message);
      throw err;
    }
  }, []);

  const verifyPhoneOtp = useCallback(
    async (phoneE164: string, otpToken: string): Promise<AuthUser> => {
      setError(null);
      try {
        const supabase = getSupabaseClient();
        const { data, error: verifyError } = await supabase.auth.verifyOtp({
          phone: phoneE164,
          token: otpToken,
          type: "sms",
        });

        if (verifyError || !data.session?.access_token) {
          throw verifyError ?? new Error("OTP verification returned no session.");
        }

        await ChunkedSecureStoreAdapter.removeItem(DEV_TOKEN_STORAGE_KEY);
        setApiAccessToken(data.session.access_token);

        const me = await apiGet("/api/me", {
          accessToken: data.session.access_token,
          schema: meResponseSchema,
        });

        setUser(me.user);
        setWallet(me.wallet);
        return me.user;
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Failed to verify OTP.";
        setError(message);
        throw err;
      }
    },
    []
  );

  const signOut = useCallback(async (): Promise<void> => {
    setError(null);

    // Explicitly block driver logout via server guard when an active order exists.
    // Ignore 401/network errors so expired tokens can always clear locally.
    if (user?.role === "driver") {
      try {
        await apiPost("/api/auth/logout");
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          setError(err.message);
          throw err;
        }
      }
    }

    await ChunkedSecureStoreAdapter.removeItem(DEV_TOKEN_STORAGE_KEY);

    if (isSupabaseConfigured()) {
      try {
        await getSupabaseClient().auth.signOut();
      } catch {
        // Ignore signOut errors if offline or session already expired
      }
    }

    setApiAccessToken(null);
    setUser(null);
    setWallet(EMPTY_WALLET);
  }, [user?.role]);

  return (
    <AuthContext.Provider
      value={{
        user,
        wallet,
        isLoading,
        isAuthenticated: user !== null,
        error,
        clearError,
        signInWithDevRole,
        signInWithGoogle,
        sendPhoneOtp,
        verifyPhoneOtp,
        refreshMe,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside an AuthProvider.");
  }
  return ctx;
}
