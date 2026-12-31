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

export type PayuBoltCheckoutOutcome =
  | { status: "verified" }
  | { status: "cancelled" }
  | { status: "failed"; error: string }
  | { status: "fallback"; error: string };

const scriptLoadPromises = new Map<string, Promise<boolean>>();

/**
 * Dynamically and idempotently loads PayU Checkout Plus (Bolt) JS SDK.
 * Never throws — resolves to false if blocked by ad-blocker or network timeout.
 */
export function preloadPayuBoltSdk(sdkUrl: string): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  if (window.bolt && typeof window.bolt.launch === "function") {
    return Promise.resolve(true);
  }

  const existingPromise = scriptLoadPromises.get(sdkUrl);
  if (existingPromise) return existingPromise;

  const promise = new Promise<boolean>((resolve) => {
    const existingEl = document.querySelector<HTMLScriptElement>(
      `script[src="${sdkUrl}"]`
    );
    const timeoutId = window.setTimeout(() => {
      scriptLoadPromises.delete(sdkUrl);
      resolve(false);
    }, 10_000);

    const finish = (ok: boolean) => {
      window.clearTimeout(timeoutId);
      if (!ok) scriptLoadPromises.delete(sdkUrl);
      resolve(ok);
    };

    if (existingEl) {
      if (window.bolt && typeof window.bolt.launch === "function") {
        finish(true);
        return;
      }
      existingEl.addEventListener(
        "load",
        () => finish(Boolean(window.bolt && typeof window.bolt.launch === "function")),
        { once: true }
      );
      existingEl.addEventListener("error", () => finish(false), { once: true });
      return;
    }

    const script = document.createElement("script");
    script.id = "bolt";
    script.src = sdkUrl;
    script.async = true;
    script.crossOrigin = "anonymous";
    script.onload = () =>
      finish(Boolean(window.bolt && typeof window.bolt.launch === "function"));
    script.onerror = () => finish(false);
    document.head.appendChild(script);
  });

  scriptLoadPromises.set(sdkUrl, promise);
  return promise;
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

  const loaded = await preloadPayuBoltSdk(boltPayload.sdkUrl);
  if (!loaded || !window.bolt || typeof window.bolt.launch !== "function") {
    return {
      status: "fallback",
      error: "PayU in-page modal could not load. Use the hosted checkout page to continue.",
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
                  resp.txnMessage?.trim() ||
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
            finish({
              status: "fallback",
              error:
                event?.message?.trim() ||
                "PayU modal hit an error. Try again or use the hosted checkout page.",
            });
          },
        }
      );
    } catch (err) {
      finish({
        status: "fallback",
        error:
          err instanceof Error
            ? err.message
            : "Could not open PayU in-page checkout.",
      });
    }
  });
}
