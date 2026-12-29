import "react-native-url-polyfill/auto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import * as SecureStore from "expo-secure-store";
import { AppState, type AppStateStatus } from "react-native";

/**
 * Android's Keystore-backed expo-secure-store enforces a ~2,048-byte limit per key.
 * Chunking values into <= 1,800 UTF-8-byte slices keeps Supabase sessions
 * safely encrypted inside SecureStore without hitting size exceptions.
 */
const MAX_CHUNK_BYTES = 1800;

function sanitizeKey(key: string): string {
  return key.replace(/[^A-Za-z0-9._-]/g, "_");
}

function getCountKey(baseKey: string): string {
  return `${baseKey}__count`;
}

function getChunkKey(baseKey: string, index: number): string {
  return `${baseKey}__chunk_${index}`;
}

function utf8CharByteLength(codePoint: number): number {
  if (codePoint <= 0x7f) return 1;
  if (codePoint <= 0x7ff) return 2;
  if (codePoint <= 0xffff) return 3;
  return 4;
}

function splitIntoUtf8Chunks(value: string, maxBytes: number): string[] {
  if (value.length === 0) {
    return [""];
  }

  const chunks: string[] = [];
  let start = 0;
  let currentBytes = 0;
  let index = 0;

  while (index < value.length) {
    const codePoint = value.codePointAt(index) ?? 0;
    const charLen = codePoint > 0xffff ? 2 : 1;
    const byteLen = utf8CharByteLength(codePoint);

    if (currentBytes > 0 && currentBytes + byteLen > maxBytes) {
      chunks.push(value.slice(start, index));
      start = index;
      currentBytes = 0;
    }

    currentBytes += byteLen;
    index += charLen;
  }

  if (start < value.length) {
    chunks.push(value.slice(start));
  }

  return chunks;
}

async function readChunkCount(baseKey: string): Promise<number | null> {
  const raw = await SecureStore.getItemAsync(getCountKey(baseKey));
  if (raw === null) {
    return null;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    return null;
  }
  return parsed;
}

export const ChunkedSecureStoreAdapter = {
  async getItem(key: string): Promise<string | null> {
    const baseKey = sanitizeKey(key);
    const count = await readChunkCount(baseKey);

    if (count === null) {
      return SecureStore.getItemAsync(baseKey);
    }

    const parts: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const chunk = await SecureStore.getItemAsync(getChunkKey(baseKey, i));
      if (chunk === null) {
        return null;
      }
      parts.push(chunk);
    }

    return parts.join("");
  },

  async setItem(key: string, value: string): Promise<void> {
    const baseKey = sanitizeKey(key);
    const previousCount = (await readChunkCount(baseKey)) ?? 0;
    const chunks = splitIntoUtf8Chunks(value, MAX_CHUNK_BYTES);

    for (let i = 0; i < chunks.length; i += 1) {
      await SecureStore.setItemAsync(getChunkKey(baseKey, i), chunks[i]);
    }

    await SecureStore.setItemAsync(getCountKey(baseKey), String(chunks.length));

    for (let i = chunks.length; i < previousCount; i += 1) {
      await SecureStore.deleteItemAsync(getChunkKey(baseKey, i));
    }

    await SecureStore.deleteItemAsync(baseKey);
  },

  async removeItem(key: string): Promise<void> {
    const baseKey = sanitizeKey(key);
    const count = (await readChunkCount(baseKey)) ?? 0;

    for (let i = 0; i < count; i += 1) {
      await SecureStore.deleteItemAsync(getChunkKey(baseKey, i));
    }

    await SecureStore.deleteItemAsync(getCountKey(baseKey));
    await SecureStore.deleteItemAsync(baseKey);
  },
};

let supabaseInstance: SupabaseClient | null = null;
let appStateListenerRegistered = false;

/**
 * Returns the lazily initialized public Supabase client for the mobile app.
 * Uses ONLY EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY.
 * Privileged service-role operations stay strictly on the Next.js backend.
 */
export function getSupabaseClient(): SupabaseClient {
  if (supabaseInstance) {
    return supabaseInstance;
  }

  const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error(
      "Missing EXPO_PUBLIC_SUPABASE_URL or EXPO_PUBLIC_SUPABASE_ANON_KEY. Copy mobile/.env.example to mobile/.env."
    );
  }

  supabaseInstance = createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      storage: ChunkedSecureStoreAdapter,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    },
  });

  if (!appStateListenerRegistered && typeof AppState?.addEventListener === "function") {
    appStateListenerRegistered = true;
    AppState.addEventListener("change", (state: AppStateStatus) => {
      if (!supabaseInstance) return;
      if (state === "active") {
        void supabaseInstance.auth.startAutoRefresh();
      } else {
        void supabaseInstance.auth.stopAutoRefresh();
      }
    });
  }

  return supabaseInstance;
}
