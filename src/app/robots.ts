import type { MetadataRoute } from "next";

const SITE_URL = "https://food-direct-rosy.vercel.app";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: [
          "/admin",
          "/admin/",
          "/api/",
          "/auth/",
          "/driver",
          "/driver/",
          "/merchant",
          "/merchant/",
          "/pay/",
          "/login",
        ],
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
