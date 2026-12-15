import type { NextConfig } from "next";

const nextConfig: NextConfig = {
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
    ];
  },
};

export default nextConfig;
