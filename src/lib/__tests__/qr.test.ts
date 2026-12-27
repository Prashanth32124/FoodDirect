import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  generateQrDataUrl,
  generateQrNonce,
  generateSignedQrPayload,
  verifySignedQrPayload,
} from "@/lib/qr";

const RESTAURANT_ID = "a1111111-1111-4111-8111-111111111101";
const OTHER_RESTAURANT_ID = "a1111111-1111-4111-8111-111111111102";

describe("cryptographic counter QR helpers", () => {
  beforeEach(() => {
    vi.stubEnv("QR_HMAC_SECRET", "test-qr-hmac-secret-key-at-least-32-chars");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("signs and verifies a valid payload roundtrip", () => {
    const payload = generateSignedQrPayload(RESTAURANT_ID);
    expect(payload).toMatch(
      /^fd:\/\/pay\?mid=a1111111-1111-4111-8111-111111111101&v=1&sig=[0-9a-f]{24}$/
    );

    const result = verifySignedQrPayload(payload);
    expect(result).toEqual({
      valid: true,
      restaurantId: RESTAURANT_ID,
    });
  });

  it("rejects tampered mid, tampered sig, wrong scheme, wrong version, and invalid URLs", () => {
    const payload = generateSignedQrPayload(RESTAURANT_ID);

    const tamperedMid = payload.replace(RESTAURANT_ID, OTHER_RESTAURANT_ID);
    expect(verifySignedQrPayload(tamperedMid).valid).toBe(false);

    const tamperedSig = `${payload.slice(0, -1)}${payload.endsWith("0") ? "1" : "0"}`;
    expect(verifySignedQrPayload(tamperedSig).valid).toBe(false);

    const wrongVersion = payload.replace("v=1", "v=2");
    expect(verifySignedQrPayload(wrongVersion).valid).toBe(false);

    const wrongScheme = payload.replace("fd://", "https://");
    expect(verifySignedQrPayload(wrongScheme).valid).toBe(false);

    const missingSig = `fd://pay?mid=${RESTAURANT_ID}&v=1`;
    expect(verifySignedQrPayload(missingSig).valid).toBe(false);

    expect(verifySignedQrPayload("not-a-url").valid).toBe(false);
    expect(verifySignedQrPayload("fd://pay?mid=bad-uuid&v=1&sig=000000000000000000000000").valid).toBe(
      false
    );
  });

  it("invalidates rotated/old signed QRs when expectedToken is provided (Safeguard #1)", () => {
    const oldPayload = generateSignedQrPayload(RESTAURANT_ID);
    const rotatedNonce = generateQrNonce();
    const newPayload = generateSignedQrPayload(RESTAURANT_ID, rotatedNonce);

    expect(newPayload).not.toBe(oldPayload);

    // Both signatures are cryptographically valid on their own
    expect(verifySignedQrPayload(oldPayload).valid).toBe(true);
    expect(verifySignedQrPayload(newPayload).valid).toBe(true);

    // When checked against active DB token, the old standee QR MUST be rejected
    const oldAgainstActive = verifySignedQrPayload(oldPayload, newPayload);
    expect(oldAgainstActive.valid).toBe(false);
    expect(oldAgainstActive.reason).toMatch(/revoked|rotated/i);

    const newAgainstActive = verifySignedQrPayload(newPayload, newPayload);
    expect(newAgainstActive.valid).toBe(true);
    expect(newAgainstActive.restaurantId).toBe(RESTAURANT_ID);
    expect(newAgainstActive.nonce).toBe(rotatedNonce);
  });

  it("generates a valid PNG data URL", async () => {
    const payload = generateSignedQrPayload(RESTAURANT_ID);
    const dataUrl = await generateQrDataUrl(payload);

    expect(dataUrl.startsWith("data:image/png;base64,")).toBe(true);
    const base64 = dataUrl.slice("data:image/png;base64,".length);
    const bytes = Buffer.from(base64, "base64");
    // PNG magic signature: 89 50 4E 47
    expect(bytes.subarray(0, 4).toString("hex")).toBe("89504e47");
  });
});
