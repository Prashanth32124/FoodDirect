import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const FALLBACK_APP_URL = "https://food-direct-rosy.vercel.app/app";
const NO_STORE_CACHE_CONTROL = "no-store, no-cache, must-revalidate";

function parseSafeHttpsUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  const ua = request.headers.get("user-agent") ?? "";
  const isAndroid = /android/i.test(ua);
  const isIos = /\b(iphone|ipad|ipod)\b/i.test(ua);

  let target = FALLBACK_APP_URL;
  if (isAndroid) {
    target = parseSafeHttpsUrl(process.env.ANDROID_APK_URL) ?? FALLBACK_APP_URL;
  } else if (isIos) {
    target =
      parseSafeHttpsUrl(process.env.IOS_DOWNLOAD_URL) ?? FALLBACK_APP_URL;
  }

  return NextResponse.redirect(target, {
    status: 307,
    headers: {
      "Cache-Control": NO_STORE_CACHE_CONTROL,
    },
  });
}
