"use client";

import Link from "next/link";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "#F4F5F7",
          color: "#111827",
          fontFamily:
            'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
          padding: "16px",
        }}
      >
        <div
          style={{
            width: "100%",
            maxWidth: "420px",
            backgroundColor: "#FFFFFF",
            border: "1px solid #EAECEF",
            borderRadius: "24px",
            padding: "32px",
            textAlign: "center",
            boxShadow: "0 1px 3px rgba(17, 24, 39, 0.06)",
          }}
        >
          <div
            style={{
              width: "48px",
              height: "48px",
              margin: "0 auto 16px",
              borderRadius: "16px",
              backgroundColor: "rgba(211, 47, 47, 0.1)",
              color: "#D32F2F",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: "24px",
              fontWeight: 800,
            }}
          >
            !
          </div>
          <h1
            style={{
              margin: 0,
              fontSize: "20px",
              fontWeight: 800,
              color: "#111827",
            }}
          >
            Food Direct hit an unexpected error
          </h1>
          <p
            style={{
              margin: "8px 0 0",
              fontSize: "13px",
              lineHeight: 1.5,
              color: "#686B78",
            }}
          >
            We couldn&apos;t load the app right now. Please try again or return
            to the home page.
          </p>
          {error.digest && (
            <p
              style={{
                display: "inline-block",
                margin: "12px 0 0",
                padding: "4px 12px",
                borderRadius: "999px",
                backgroundColor: "#F4F5F7",
                color: "#686B78",
                fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                fontSize: "11px",
                fontWeight: 600,
              }}
            >
              Reference: {error.digest}
            </p>
          )}
          <div
            style={{
              marginTop: "20px",
              display: "flex",
              gap: "10px",
              justifyContent: "center",
              flexWrap: "wrap",
            }}
          >
            <button
              type="button"
              onClick={reset}
              style={{
                height: "42px",
                padding: "0 20px",
                borderRadius: "12px",
                border: "none",
                backgroundColor: "#00A859",
                color: "#FFFFFF",
                fontSize: "13px",
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              Try Again
            </button>
            <Link
              href="/"
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                height: "42px",
                padding: "0 20px",
                borderRadius: "12px",
                border: "1px solid #EAECEF",
                backgroundColor: "#FFFFFF",
                color: "#111827",
                fontSize: "13px",
                fontWeight: 700,
                textDecoration: "none",
              }}
            >
              Go Home
            </Link>
          </div>
        </div>
      </body>
    </html>
  );
}
