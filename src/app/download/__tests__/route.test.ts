import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET } from "../route";

const FALLBACK_URL = "https://food-direct-rosy.vercel.app/app";
const VALID_APK_URL = "https://expo.dev/artifacts/eas/example.apk";
const VALID_IOS_URL = "https://apps.apple.com/in/app/food-direct/id123456789";

function makeRequest(userAgent?: string): Request {
  const headers = new Headers();
  if (userAgent) headers.set("user-agent", userAgent);
  return new Request("https://food-direct-rosy.vercel.app/download", {
    headers,
  });
}

describe("GET /download", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.ANDROID_APK_URL;
    delete process.env.IOS_DOWNLOAD_URL;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("redirects Android UA to valid https ANDROID_APK_URL with 307 and no-store", async () => {
    process.env.ANDROID_APK_URL = VALID_APK_URL;
    const res = await GET(
      makeRequest(
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0"
      )
    );
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(VALID_APK_URL);
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  it("falls back to web app for Android UA when ANDROID_APK_URL is unset or non-https", async () => {
    const unsetRes = await GET(makeRequest("Mozilla/5.0 (Linux; Android 14)"));
    expect(unsetRes.status).toBe(307);
    expect(unsetRes.headers.get("location")).toBe(FALLBACK_URL);

    process.env.ANDROID_APK_URL = "http://insecure.example.com/app.apk";
    const httpRes = await GET(makeRequest("Mozilla/5.0 (Linux; Android 14)"));
    expect(httpRes.status).toBe(307);
    expect(httpRes.headers.get("location")).toBe(FALLBACK_URL);

    process.env.ANDROID_APK_URL = "javascript:alert(1)";
    const jsRes = await GET(makeRequest("Mozilla/5.0 (Linux; Android 14)"));
    expect(jsRes.status).toBe(307);
    expect(jsRes.headers.get("location")).toBe(FALLBACK_URL);
  });

  it("redirects iOS UA to valid https IOS_DOWNLOAD_URL", async () => {
    process.env.IOS_DOWNLOAD_URL = VALID_IOS_URL;
    const res = await GET(
      makeRequest(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15"
      )
    );
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(VALID_IOS_URL);
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  it("redirects desktop UA to web app fallback even when ANDROID_APK_URL is set", async () => {
    process.env.ANDROID_APK_URL = VALID_APK_URL;
    const res = await GET(
      makeRequest(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0"
      )
    );
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(FALLBACK_URL);
    expect(res.headers.get("cache-control")).toContain("no-store");
  });
});
