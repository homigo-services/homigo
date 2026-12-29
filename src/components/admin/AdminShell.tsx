"use client";

import { useEffect } from "react";
import { isUiFixtureClient } from "@/lib/dev/ui-fixture";
import { AdminHeader } from "@/components/admin/AdminHeader";
import {
  AdminSidebar,
  useAdminSidebar,
} from "@/components/admin/AdminSidebar";

export function AdminShell({ children }: { children: React.ReactNode }) {
  const { mobileOpen, openMobile, closeMobile } = useAdminSidebar();

  useEffect(() => {
    if (isUiFixtureClient()) return;
    let cancelled = false;

    async function checkSession() {
      const res = await fetch("/api/admin/auth/session", { credentials: "include" });
      if (cancelled) return;
      if (res.status === 401) {
        window.location.href = "/admin/login?expired=1";
      }
    }

    void checkSession();
    const timer = window.setInterval(() => {
      void checkSession();
    }, 60_000);

    function onFocus() {
      void checkSession();
    }
    window.addEventListener("focus", onFocus);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  return (
    <div className="min-h-screen overflow-x-hidden bg-homigo-bg">
      <AdminSidebar mobileOpen={mobileOpen} onClose={closeMobile} />

      <div className="flex min-h-screen flex-col lg:pl-64">
        <AdminHeader onMenuClick={openMobile} />
        <main className="mx-auto w-full max-w-[1920px] flex-1 p-4 sm:p-5 md:p-6 lg:p-8">
          {children}
        </main>
      </div>
    </div>
  );
}
