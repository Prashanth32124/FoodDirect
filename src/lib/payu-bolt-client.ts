"use client";

export interface PayuBoltPayload {
  actionUrl: string;
  sdkUrl: string;
  mode: "live" | "test";
  key: string;
  txnid: string;
  amount: string;
  productinfo: string;
  firstname: string;
  email: string;
  phone: string;
  surl: string;
  furl: string;
  udf1: string;
  udf2: string;
  udf3: string;
  udf4: string;
  udf5: string;
  hash: string;
}

export interface PayuBoltResponseData {
  key?: string;
  txnid?: string;
  amount?: string;
  productinfo?: string;
  firstname?: string;
  email?: string;
  status?: string;
  txnStatus?: string;
  txnMessage?: string;
  mihpayid?: string;
  udf1?: string;
  udf2?: string;
  udf3?: string;
  udf4?: string;
  udf5?: string;
  additionalCharges?: string;
  hash?: string;
}

interface PayuBoltEvent {
  response?: PayuBoltResponseData;
  message?: string;
}

interface PayuBoltGlobal {
  launch: (
    data: Record<string, string>,
    handlers: {
      responseHandler: (event: PayuBoltEvent) => void;
      catchException: (event: PayuBoltEvent) => void;
    }
  ) => void;
}

declare global {
  interface Window {
    bolt?: PayuBoltGlobal;
  }
}

export type PayuBoltLoadPhase =
  | "sdk_load_error"
  | "sdk_load_timeout"
  | "sdk_global_missing";

export interface PayuBoltLoadResult {
  ok: boolean;
  phase?: PayuBoltLoadPhase;
  reason?: string;
}

export type PayuBoltCheckoutOutcome =
  | { status: "verified" }
  | { status: "cancelled" }
  | { status: "failed"; error: string }
  | { status: "fallback"; error: string; phase?: string };

const BOLT_SDK_TIMEOUT_MS = 15_000;
const scriptLoadPromises = new Map<string, Promise<PayuBoltLoadResult>>();

function sanitizeDiagnosticDetail(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  if (!cleaned) return undefined;
  return cleaned.length > 160 ? `${cleaned.slice(0, 157)}...` : cleaned;
}

function logBoltDiagnostic(phase: string, detail?: string): void {
  const safeDetail = sanitizeDiagnosticDetail(detail);
  if (safeDetail) {
    console.warn("[FoodDirect][PayU Bolt]", { phase, detail: safeDetail });
  } else {
    console.warn("[FoodDirect][PayU Bolt]", { phase });
  }
}

function formatSdkLoadFallbackError(phase: PayuBoltLoadPhase | undefined): string {
  switch (phase) {
    case "sdk_load_timeout":
      return "PayU in-page modal timed out while loading. Retry the modal or use the hosted checkout page.";
    case "sdk_global_missing":
      return "PayU in-page modal did not initialize cleanly. Retry the modal or use the hosted checkout page.";
    case "sdk_load_error":
    default:
      return "PayU in-page modal script failed to load. Retry the modal or use the hosted checkout page.";
  }
}

function hasBoltLaunch(): boolean {
  return Boolean(
    typeof window !== "undefined" &&
      window.bolt &&
      typeof window.bolt.launch === "function"
  );
}

/**
 * Clears cached in-flight SDK load promises (used in unit tests).
 */
export function resetPayuBoltSdkStateForTest(): void {
  scriptLoadPromises.clear();
}

/**
 * Dynamically and idempotently loads PayU Checkout Plus (Bolt) JS SDK and returns
 * safe, non-secret diagnostic details on failure.
 * Never sets crossOrigin because jssdk.payu.in does not send CORS headers.
 */
export function loadPayuBoltSdkWithDiagnostics(
  sdkUrl: string,
  options?: { forceReload?: boolean }
): Promise<PayuBoltLoadResult> {
  if (typeof window === "undefined") {
    return Promise.resolve({ ok: false, phase: "sdk_load_error" });
  }
  const forceReload = options?.forceReload === true;

  if (!forceReload && hasBoltLaunch()) {
    return Promise.resolve({ ok: true });
  }

  if (forceReload) {
    scriptLoadPromises.delete(sdkUrl);
  } else {
    const existingPromise = scriptLoadPromises.get(sdkUrl);
    if (existingPromise) return existingPromise;
  }

  const promise = new Promise<PayuBoltLoadResult>((resolve) => {
    const existingEl = document.querySelector<HTMLScriptElement>(
      `script[src="${sdkUrl}"]`
    );

    if (existingEl) {
      const existingState = existingEl.getAttribute("data-bolt-state");
      const shouldReplace =
        forceReload ||
        existingState === "error" ||
        (existingState === "loaded" && !hasBoltLaunch());

      if (shouldReplace) {
        existingEl.remove();
      } else if (hasBoltLaunch()) {
        existingEl.setAttribute("data-bolt-state", "loaded");
        resolve({ ok: true });
        return;
      } else {
        let done = false;
        const timeoutId = window.setTimeout(() => {
          if (done) return;
          done = true;
          existingEl.setAttribute("data-bolt-state", "error");
          scriptLoadPromises.delete(sdkUrl);
          logBoltDiagnostic("sdk_load_timeout");
          resolve({ ok: false, phase: "sdk_load_timeout" });
        }, BOLT_SDK_TIMEOUT_MS);

        const finishExisting = (res: PayuBoltLoadResult) => {
          if (done) return;
          done = true;
          window.clearTimeout(timeoutId);
          if (!res.ok) {
            scriptLoadPromises.delete(sdkUrl);
            logBoltDiagnostic(res.phase ?? "sdk_load_error", res.reason);
          }
          resolve(res);
        };

        existingEl.addEventListener(
          "load",
          () => {
            if (hasBoltLaunch()) {
              existingEl.setAttribute("data-bolt-state", "loaded");
              finishExisting({ ok: true });
            } else {
              existingEl.setAttribute("data-bolt-state", "error");
              finishExisting({ ok: false, phase: "sdk_global_missing" });
            }
          },
          { once: true }
        );
        existingEl.addEventListener(
          "error",
          () => {
            existingEl.setAttribute("data-bolt-state", "error");
            finishExisting({ ok: false, phase: "sdk_load_error" });
          },
          { once: true }
        );
        return;
      }
    }

    const script = document.createElement("script");
    script.id = "bolt";
    script.src = sdkUrl;
    script.async = true;
    script.setAttribute("data-bolt-state", "loading");

    let settled = false;
    const timeoutId = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      script.setAttribute("data-bolt-state", "error");
      scriptLoadPromises.delete(sdkUrl);
      logBoltDiagnostic("sdk_load_timeout");
      resolve({ ok: false, phase: "sdk_load_timeout" });
    }, BOLT_SDK_TIMEOUT_MS);

    const finish = (res: PayuBoltLoadResult) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      if (!res.ok) {
        scriptLoadPromises.delete(sdkUrl);
        logBoltDiagnostic(res.phase ?? "sdk_load_error", res.reason);
      }
      resolve(res);
    };

    script.onload = () => {
      if (hasBoltLaunch()) {
        script.setAttribute("data-bolt-state", "loaded");
        finish({ ok: true });
      } else {
        script.setAttribute("data-bolt-state", "error");
        finish({ ok: false, phase: "sdk_global_missing" });
      }
    };
    script.onerror = () => {
      script.setAttribute("data-bolt-state", "error");
      finish({ ok: false, phase: "sdk_load_error" });
    };
    document.head.appendChild(script);
  });

  scriptLoadPromises.set(sdkUrl, promise);
  return promise;
}

/**
 * Dynamically and idempotently loads PayU Checkout Plus (Bolt) JS SDK.
 * Never throws — resolves to false if blocked by ad-blocker or network timeout.
 */
export async function preloadPayuBoltSdk(
  sdkUrl: string,
  options?: { forceReload?: boolean }
): Promise<boolean> {
  const result = await loadPayuBoltSdkWithDiagnostics(sdkUrl, options);
  return result.ok;
}

/**
 * Opens PayU Checkout Plus (Bolt) in-page modal overlay without redirecting away.
 * SECURITY: Never trusts BOLT.response.txnStatus on the client — always posts
 * response fields to the backend for reverse SHA-512 + server-to-server verification.
 */
export async function openAndVerifyPayuBoltCheckout(params: {
  boltPayload: PayuBoltPayload;
  orderId?: string;
  topupOrderId?: string;
  onVerifying?: () => void;
}): Promise<PayuBoltCheckoutOutcome> {
  const { boltPayload, orderId, topupOrderId, onVerifying } = params;

  const loadResult = await loadPayuBoltSdkWithDiagnostics(boltPayload.sdkUrl);
  if (!loadResult.ok || !hasBoltLaunch()) {
    const phase = loadResult.phase ?? "sdk_global_missing";
    return {
      status: "fallback",
      phase,
      error: formatSdkLoadFallbackError(phase),
    };
  }

  return new Promise<PayuBoltCheckoutOutcome>((resolve) => {
    let settled = false;
    const finish = (outcome: PayuBoltCheckoutOutcome) => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };

    try {
      window.bolt!.launch(
        {
          key: boltPayload.key,
          txnid: boltPayload.txnid,
          amount: boltPayload.amount,
          productinfo: boltPayload.productinfo,
          firstname: boltPayload.firstname,
          email: boltPayload.email,
          phone: boltPayload.phone,
          surl: boltPayload.surl,
          furl: boltPayload.furl,
          udf1: boltPayload.udf1,
          udf2: boltPayload.udf2,
          udf3: boltPayload.udf3,
          udf4: boltPayload.udf4,
          udf5: boltPayload.udf5,
          hash: boltPayload.hash,
        },
        {
          responseHandler: (event) => {
            const resp = event?.response ?? {};
            const txnStatus = String(resp.txnStatus ?? resp.status ?? "")
              .trim()
              .toUpperCase();

            if (txnStatus === "CANCEL") {
              finish({ status: "cancelled" });
              return;
            }
            if (txnStatus === "FAILED") {
              finish({
                status: "failed",
                error:
                  sanitizeDiagnosticDetail(resp.txnMessage) ||
                  "Payment failed at PayU India. No amount was deducted.",
              });
              return;
            }

            onVerifying?.();
            void (async () => {
              try {
                const verifyEndpoint = orderId
                  ? `/api/orders/${encodeURIComponent(orderId)}/verify-payment`
                  : "/api/wallet/topup/verify";

                const verifyBody = orderId
                  ? { payu_response: resp }
                  : {
                      topup_order_id: topupOrderId,
                      payu_response: resp,
                    };

                const res = await fetch(verifyEndpoint, {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify(verifyBody),
                });
                const json = (await res.json().catch(() => ({}))) as {
                  paid?: boolean;
                  credited?: boolean;
                  error?: string;
                };

                if (res.ok && (orderId ? json.paid === true : json.credited === true)) {
                  finish({ status: "verified" });
                  return;
                }
                finish({
                  status: "failed",
                  error:
                    json.error ??
                    "Payment could not be confirmed yet. Check your Orders page before retrying.",
                });
              } catch {
                finish({
                  status: "failed",
                  error:
                    "Could not verify payment right now. Check your Orders page before retrying.",
                });
              }
            })();
          },
          catchException: (event) => {
            const detail = sanitizeDiagnosticDetail(event?.message);
            logBoltDiagnostic("bolt_exception", detail);
            finish({
              status: "fallback",
              phase: "bolt_exception",
              error: detail
                ? `PayU modal error: ${detail}`
                : "PayU modal hit an error. Retry the modal or use the hosted checkout page.",
            });
          },
        }
      );
    } catch (err) {
      const detail = sanitizeDiagnosticDetail(
        err instanceof Error ? err.message : undefined
      );
      logBoltDiagnostic("launch_throw", detail);
      finish({
        status: "fallback",
        phase: "launch_throw",
        error: detail
          ? `Could not open PayU in-page checkout: ${detail}`
          : "Could not open PayU in-page checkout.",
      });
    }
  });
}
