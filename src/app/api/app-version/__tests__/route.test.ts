import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET } from "../route";

describe("GET /api/app-version", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.ANDROID_LATEST_VERSION_CODE;
    delete process.env.ANDROID_LATEST_VERSION_NAME;
    delete process.env.ANDROID_FORCE_UPDATE;
    delete process.env.ANDROID_RELEASE_NOTES;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("returns safe defaults when env vars are unset", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const json = await res.json();
    expect(json).toEqual({
      android: {
        latest_version_code: 0,
        latest_version_name: "1.0.0",
        download_url: "https://food-direct-rosy.vercel.app/download",
        force_update: false,
        release_notes: "",
      },
    });
  });

  it("returns configured release metadata and fixed download_url", async () => {
    process.env.ANDROID_LATEST_VERSION_CODE = "9";
    process.env.ANDROID_LATEST_VERSION_NAME = "1.1.0";
    process.env.ANDROID_FORCE_UPDATE = "true";
    process.env.ANDROID_RELEASE_NOTES = "OTA updates and faster checkout.";

    const res = await GET();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      android: {
        latest_version_code: 9,
        latest_version_name: "1.1.0",
        download_url: "https://food-direct-rosy.vercel.app/download",
        force_update: true,
        release_notes: "OTA updates and faster checkout.",
      },
    });
  });

  it("defaults non-numeric version code safely to 0", async () => {
    process.env.ANDROID_LATEST_VERSION_CODE = "9.5abc";
    const res = await GET();
    const json = await res.json();
    expect(json.android.latest_version_code).toBe(0);
  });
});
