import type { NextConfig } from "next";

const isProduction = process.env.NODE_ENV === "production";

const csp = [
  "default-src 'self'",
  isProduction
    ? "script-src 'self' 'unsafe-inline' https://jssdk.payu.in https://jssdk-uat.payu.in https://*.payu.in https://*.citruspay.com https://checkout.razorpay.com https://*.razorpay.com https://sdk.cashfree.com https://*.cashfree.com"
    : "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://jssdk.payu.in https://jssdk-uat.payu.in https://*.payu.in https://*.citruspay.com https://checkout.razorpay.com https://*.razorpay.com https://sdk.cashfree.com https://*.cashfree.com",
  "style-src 'self' 'unsafe-inline' https://jssdk.payu.in https://jssdk-uat.payu.in https://*.payu.in https://*.citruspay.com",
  "img-src 'self' data: blob: https://tile.openstreetmap.org https://*.tile.openstreetmap.org https://*.basemaps.cartocdn.com https://*.supabase.co https://jssdk.payu.in https://jssdk-uat.payu.in https://*.payu.in https://*.citruspay.com https://cdn.razorpay.com https://*.razorpay.com",
  "font-src 'self' data: https://jssdk.payu.in https://jssdk-uat.payu.in https://*.payu.in https://*.citruspay.com",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://secure.payu.in https://test.payu.in https://jssdk.payu.in https://jssdk-uat.payu.in https://*.payu.in https://*.citruspay.com https://api.razorpay.com https://checkout.razorpay.com https://lumberjack.razorpay.com https://*.razorpay.com https://www.instamojo.com https://test.instamojo.com https://*.instamojo.com https://*.cashfree.com https://sdk.cashfree.com",
  "frame-src 'self' https://secure.payu.in https://test.payu.in https://jssdk.payu.in https://jssdk-uat.payu.in https://*.payu.in https://*.citruspay.com https://api.razorpay.com https://checkout.razorpay.com https://*.razorpay.com https://www.instamojo.com https://test.instamojo.com https://*.instamojo.com https://*.cashfree.com https://sdk.cashfree.com",
  "frame-ancestors 'none'",
  "form-action 'self' https://secure.payu.in https://test.payu.in https://jssdk.payu.in https://jssdk-uat.payu.in https://*.payu.in https://*.citruspay.com https://api.razorpay.com https://checkout.razorpay.com https://*.razorpay.com https://www.instamojo.com https://test.instamojo.com https://*.instamojo.com https://*.cashfree.com",
  "object-src 'none'",
  "base-uri 'self'",
].join("; ");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(self)" },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  { key: "Content-Security-Policy", value: csp },
];

const nextConfig: NextConfig = {
  images: {
    remotePatterns: [{ protocol: "https", hostname: "**" }],
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
