import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeCheckoutWalletState } from "@/lib/checkout-helpers";
import {
  openAndVerifyPayuBoltCheckout,
  preloadPayuBoltSdk,
  resetPayuBoltSdkStateForTest,
  type PayuBoltPayload,
} from "@/lib/payu-bolt-client";

interface FakeScript {
  id: string;
  src: string;
  async: boolean;
  crossOrigin?: string;
  attrs: Record<string, string>;
  listeners: Record<string, Array<() => void>>;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  removed: boolean;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  addEventListener: (event: string, cb: () => void) => void;
  remove: () => void;
}

function makeFakePayload(sdkUrl: string): PayuBoltPayload {
  return {
    actionUrl: "https://secure.payu.in/_payment",
    sdkUrl,
    mode: "live",
    key: "SYNTHETIC_KEY",
    txnid: "TXN_SYNTHETIC_001",
    amount: "61.95",
    productinfo: "Food Direct Order",
    firstname: "Test User",
    email: "test@example.com",
    phone: "9999999999",
    surl: "https://food-direct-rosy.vercel.app/api/payments/payu/callback",
    furl: "https://food-direct-rosy.vercel.app/api/payments/payu/callback",
    udf1: "order-1",
    udf2: "order",
    udf3: "",
    udf4: "",
    udf5: "",
    hash: "SYNTHETIC_HASH_NEVER_LOGGED",
  };
}

describe("payu-bolt-client", () => {
  const sdkUrl = "https://jssdk.payu.in/bolt/bolt.min.js";
  let scripts: FakeScript[] = [];
  let fakeWindow: {
    bolt?: {
      launch: ReturnType<typeof vi.fn>;
    };
    setTimeout: typeof setTimeout;
    clearTimeout: typeof clearTimeout;
  };
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    scripts = [];
    resetPayuBoltSdkStateForTest();
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    fakeWindow = {
      bolt: undefined,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };

    const fakeDocument = {
      createElement(tag: string): FakeScript {
        if (tag !== "script") throw new Error(`Unexpected tag: ${tag}`);
        const el: FakeScript = {
          id: "",
          src: "",
          async: false,
          crossOrigin: undefined,
          attrs: {},
          listeners: {},
          onload: null,
          onerror: null,
          removed: false,
          setAttribute(k, v) {
            this.attrs[k] = v;
          },
          getAttribute(k) {
            return this.attrs[k] ?? null;
          },
          addEventListener(event, cb) {
            this.listeners[event] = [...(this.listeners[event] ?? []), cb];
          },
          remove() {
            this.removed = true;
            scripts = scripts.filter((s) => s !== this);
          },
        };
        return el;
      },
      querySelector(selector: string) {
        const match = /^script\[src="(.+)"\]$/.exec(selector);
        if (!match) return null;
        return scripts.find((s) => s.src === match[1]) ?? null;
      },
      head: {
        appendChild(el: FakeScript) {
          scripts.push(el);
        },
      },
    };

    vi.stubGlobal("window", fakeWindow);
    vi.stubGlobal("document", fakeDocument);
  });

  afterEach(() => {
    warnSpy.mockRestore();
    resetPayuBoltSdkStateForTest();
    vi.unstubAllGlobals();
  });

  it("injects bolt.min.js without crossOrigin and resolves true when window.bolt.launch is ready", async () => {
    const loadPromise = preloadPayuBoltSdk(sdkUrl);
    expect(scripts).toHaveLength(1);
    const script = scripts[0]!;
    expect(script.id).toBe("bolt");
    expect(script.src).toBe(sdkUrl);
    expect(script.async).toBe(true);
    expect(script.crossOrigin).toBeUndefined();
    expect(script.getAttribute("data-bolt-state")).toBe("loading");

    fakeWindow.bolt = { launch: vi.fn() };
    script.onload?.();

    const ok = await loadPromise;
    expect(ok).toBe(true);
    expect(script.getAttribute("data-bolt-state")).toBe("loaded");
  });

  it("removes failed script tags and retries cleanly on subsequent preload", async () => {
    const firstPromise = preloadPayuBoltSdk(sdkUrl);
    const firstScript = scripts[0]!;
    firstScript.onerror?.();
    const firstOk = await firstPromise;
    expect(firstOk).toBe(false);
    expect(firstScript.getAttribute("data-bolt-state")).toBe("error");

    const retryPromise = preloadPayuBoltSdk(sdkUrl);
    expect(firstScript.removed).toBe(true);
    expect(scripts).toHaveLength(1);
    const secondScript = scripts[0]!;
    expect(secondScript).not.toBe(firstScript);
    expect(secondScript.crossOrigin).toBeUndefined();

    fakeWindow.bolt = { launch: vi.fn() };
    secondScript.onload?.();
    const secondOk = await retryPromise;
    expect(secondOk).toBe(true);
  });

  it("surfaces safe fallback phase and PayU catchException message without logging secrets", async () => {
    const payload = makeFakePayload(sdkUrl);

    const loadFailPromise = openAndVerifyPayuBoltCheckout({
      boltPayload: payload,
      orderId: "order-1",
    });
    scripts[0]!.onerror?.();
    const loadFail = await loadFailPromise;
    expect(loadFail.status).toBe("fallback");
    if (loadFail.status === "fallback") {
      expect(loadFail.phase).toBe("sdk_load_error");
      expect(loadFail.error).toMatch(/failed to load/i);
    }

    const launchMock = vi.fn(
      (
        _data: Record<string, string>,
        handlers: { catchException: (e: { message?: string }) => void }
      ) => {
        handlers.catchException({
          message: "Bolt is not enabled for this merchant",
        });
      }
    );
    fakeWindow.bolt = { launch: launchMock };

    const boltEx = await openAndVerifyPayuBoltCheckout({
      boltPayload: payload,
      orderId: "order-1",
    });
    expect(boltEx.status).toBe("fallback");
    if (boltEx.status === "fallback") {
      expect(boltEx.phase).toBe("bolt_exception");
      expect(boltEx.error).toContain("Bolt is not enabled for this merchant");
    }

    const loggedText = JSON.stringify(warnSpy.mock.calls);
    expect(loggedText).not.toContain(payload.key);
    expect(loggedText).not.toContain(payload.hash);
    expect(loggedText).not.toContain(payload.txnid);
  });
});

describe("computeCheckoutWalletState", () => {
  it("hides and disables credit toggle when cached balance is zero", () => {
    const state = computeCheckoutWalletState({
      cachedBalancePaise: 0,
      grandTotalPaise: 6195,
      useWallet: true,
    });
    expect(state).toEqual({
      availableWalletPaise: 0,
      showCreditToggle: false,
      shouldUseWallet: false,
      walletAppliedPaise: 0,
      remainingUpiPaise: 6195,
    });
  });

  it("applies exact available Refund Credits when toggled on and respects opt-out", () => {
    const applied = computeCheckoutWalletState({
      cachedBalancePaise: 6195,
      grandTotalPaise: 6195,
      useWallet: true,
    });
    expect(applied).toEqual({
      availableWalletPaise: 6195,
      showCreditToggle: true,
      shouldUseWallet: true,
      walletAppliedPaise: 6195,
      remainingUpiPaise: 0,
    });

    const skipped = computeCheckoutWalletState({
      cachedBalancePaise: 6195,
      grandTotalPaise: 6195,
      useWallet: false,
    });
    expect(skipped).toEqual({
      availableWalletPaise: 6195,
      showCreditToggle: true,
      shouldUseWallet: false,
      walletAppliedPaise: 0,
      remainingUpiPaise: 6195,
    });
  });
});
