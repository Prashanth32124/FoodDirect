import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const DOWNLOAD_URL = "https://food-direct-rosy.vercel.app/download";
const NO_STORE_CACHE_CONTROL = "no-store, no-cache, must-revalidate";

function parseVersionCode(raw: string | undefined): number {
  const trimmed = raw?.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    return 0;
  }
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export async function GET() {
  const latestVersionCode = parseVersionCode(
    process.env.ANDROID_LATEST_VERSION_CODE
  );
  const latestVersionName =
    process.env.ANDROID_LATEST_VERSION_NAME?.trim() || "1.0.0";
  const forceUpdate =
    process.env.ANDROID_FORCE_UPDATE?.trim().toLowerCase() === "true";
  const releaseNotes = process.env.ANDROID_RELEASE_NOTES?.trim() ?? "";

  return NextResponse.json(
    {
      android: {
        latest_version_code: latestVersionCode,
        latest_version_name: latestVersionName,
        download_url: DOWNLOAD_URL,
        force_update: forceUpdate,
        release_notes: releaseNotes,
      },
    },
    {
      status: 200,
      headers: {
        "Cache-Control": NO_STORE_CACHE_CONTROL,
      },
    }
  );
}
