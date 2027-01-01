import type { Metadata, Viewport } from "next";
import { Geist_Mono, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

const plusJakartaSans = Plus_Jakarta_Sans({
  variable: "--font-plus-jakarta",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  metadataBase: new URL("https://food-direct-rosy.vercel.app"),
  title: {
    default: "Food Direct",
    template: "%s | Food Direct",
  },
  description:
    "Zero-commission direct food delivery at exact dine-in prices with verified counter QR pickup and transparent settlement.",
  applicationName: "Food Direct",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "Food Direct",
  },
  icons: {
    icon: [
      { url: "/icons/favicon-16x16.png?v=3", sizes: "16x16", type: "image/png" },
      { url: "/icons/favicon-32x32.png?v=3", sizes: "32x32", type: "image/png" },
      { url: "/icons/icon-192x192.png?v=3", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512x512.png?v=3", sizes: "512x512", type: "image/png" },
    ],
    shortcut: "/favicon.ico?v=3",
    apple: [
      { url: "/icons/apple-touch-icon.png?v=3", sizes: "180x180", type: "image/png" },
    ],
  },
  openGraph: {
    type: "website",
    siteName: "Food Direct",
    locale: "en_IN",
    title: "Food Direct",
    description:
      "Zero-commission direct food delivery at exact dine-in prices with verified counter QR pickup and transparent settlement.",
    images: [{ url: "/icons/og-icon.png?v=3", width: 512, height: 512, alt: "Food Direct" }],
  },
  twitter: {
    card: "summary",
    title: "Food Direct",
    description:
      "Zero-commission direct food delivery at exact dine-in prices with verified counter QR pickup and transparent settlement.",
    images: ["/icons/og-icon.png?v=3"],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#009E59",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body
        className={`${plusJakartaSans.variable} ${geistMono.variable} min-h-dvh overflow-x-hidden bg-background font-sans text-foreground antialiased`}
      >
        {children}
      </body>
    </html>
  );
}
