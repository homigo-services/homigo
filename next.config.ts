import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  distDir: process.env.HOMIGO_UI_FIXTURE === "true" ? ".next-fixture" : ".next",
  allowedDevOrigins: ["127.0.0.1"],
  async rewrites() {
    return [
      {
        source: "/api/worker/bookings/:id/request-completion-otp",
        destination: "/api/worker/bookings/:id?action=request-completion-otp",
      },
      {
        source: "/api/worker/bookings/:id/verify-completion-otp",
        destination: "/api/worker/bookings/:id?action=verify-completion-otp",
      },
      {
        source: "/api/worker/bookings/:id/confirm-cash",
        destination: "/api/worker/bookings/:id?action=confirm-cash",
      },
      {
        source: "/api/worker/bookings/:id/request-visit-only",
        destination: "/api/worker/bookings/:id?action=request-visit-only",
      },
    ];
  },
};

export default nextConfig;
