import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Never ship source maps to production; they let anyone reconstruct
  // original source including any inlined secrets.
  productionBrowserSourceMaps: false,
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
          { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Content-Security-Policy",
            value: "default-src 'self'; script-src 'self' 'unsafe-inline' https://checkout.razorpay.com https://api.razorpay.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://zmzevqorbdogwishiahw.supabase.co; font-src 'self' data:; connect-src 'self' https://zmzevqorbdogwishiahw.supabase.co wss://zmzevqorbdogwishiahw.supabase.co https://api.razorpay.com https://checkout.razorpay.com; frame-src 'self' https://accounts.google.com https://checkout.razorpay.com https://api.razorpay.com;",
          },
          { key: "X-DNS-Prefetch-Control", value: "on" },
        ],
      },
    ];
  },
};

export default nextConfig;
