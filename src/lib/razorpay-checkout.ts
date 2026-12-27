"use client";

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => {
      open: () => void;
      on: (event: string, handler: (response: unknown) => void) => void;
    };
  }
}

let scriptLoadPromise: Promise<boolean> | null = null;

export function loadRazorpayCheckoutScript(): Promise<boolean> {
  if (typeof window === "undefined") {
    return Promise.resolve(false);
  }
  if (window.Razorpay) {
    return Promise.resolve(true);
  }
  if (scriptLoadPromise) {
    return scriptLoadPromise;
  }

  scriptLoadPromise = new Promise<boolean>((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://checkout.razorpay.com/v1/checkout.js"]'
    );
    if (existing) {
      existing.addEventListener("load", () => resolve(Boolean(window.Razorpay)));
      existing.addEventListener("error", () => {
        scriptLoadPromise = null;
        resolve(false);
      });
      return;
    }

    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => resolve(Boolean(window.Razorpay));
    script.onerror = () => {
      script.remove();
      scriptLoadPromise = null;
      resolve(false);
    };
    document.body.appendChild(script);
  });

  return scriptLoadPromise;
}

export interface OpenRazorpayCheckoutParams {
  keyId: string;
  razorpayOrderId: string;
  amountPaise: number;
  currency?: string;
  description: string;
  orderId?: string;
  topupOrderId?: string;
  prefill?: {
    name?: string | null;
    contact?: string | null;
    email?: string | null;
  };
}

export type RazorpayCheckoutOutcome =
  | { status: "verified"; data: Record<string, unknown> }
  | { status: "dismissed" }
  | { status: "failed"; error: string };

export async function openAndVerifyRazorpayCheckout(
  params: OpenRazorpayCheckoutParams
): Promise<RazorpayCheckoutOutcome> {
  const loaded = await loadRazorpayCheckoutScript();
  if (!loaded || !window.Razorpay) {
    return {
      status: "failed",
      error: "Could not load Razorpay Checkout. Check your internet connection.",
    };
  }

  return new Promise<RazorpayCheckoutOutcome>((resolve) => {
    let settled = false;
    const finish = (outcome: RazorpayCheckoutOutcome) => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };

    const rzp = new window.Razorpay!({
      key: params.keyId,
      amount: params.amountPaise,
      currency: params.currency ?? "INR",
      name: "Food Direct",
      description: params.description,
      order_id: params.razorpayOrderId,
      prefill: {
        ...(params.prefill?.name ? { name: params.prefill.name } : {}),
        ...(params.prefill?.contact ? { contact: params.prefill.contact } : {}),
        ...(params.prefill?.email ? { email: params.prefill.email } : {}),
      },
      theme: {
        color: "#00A859",
      },
      modal: {
        ondismiss: () => finish({ status: "dismissed" }),
      },
      handler: async (response: {
        razorpay_order_id?: string;
        razorpay_payment_id?: string;
        razorpay_signature?: string;
      }) => {
        try {
          const verifyRes = await fetch("/api/payments/razorpay/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              razorpay_order_id:
                response.razorpay_order_id ?? params.razorpayOrderId,
              razorpay_payment_id: response.razorpay_payment_id ?? "",
              razorpay_signature: response.razorpay_signature ?? "",
              ...(params.orderId ? { order_id: params.orderId } : {}),
              ...(params.topupOrderId
                ? { topup_order_id: params.topupOrderId }
                : {}),
            }),
          });
          const json = (await verifyRes.json().catch(() => ({}))) as Record<
            string,
            unknown
          >;
          if (!verifyRes.ok) {
            finish({
              status: "failed",
              error:
                typeof json.error === "string"
                  ? json.error
                  : "Payment verification failed.",
            });
            return;
          }
          finish({ status: "verified", data: json });
        } catch (err) {
          finish({
            status: "failed",
            error:
              err instanceof Error
                ? err.message
                : "Could not verify payment with server.",
          });
        }
      },
    });

    rzp.on("payment.failed", (resp: unknown) => {
      const errObj =
        resp && typeof resp === "object" && "error" in resp
          ? (resp as { error?: { description?: string } }).error
          : undefined;
      finish({
        status: "failed",
        error:
          errObj?.description ??
          "Payment was declined or cancelled. Please try again.",
      });
    });

    rzp.open();
  });
}
