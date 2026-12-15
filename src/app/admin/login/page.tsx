"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { SESSION_EXPIRED_MESSAGE } from "@/lib/auth/session-config";
import { supabase } from "@/lib/supabase";

export default function AdminLoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("expired") === "1") {
      setError(SESSION_EXPIRED_MESSAGE);
    }
  }, []);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);

    const { error: signInError } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });

    if (signInError) {
      setLoading(false);
      setError(signInError.message || "Invalid email or password");
      return;
    }

    const sessionRes = await fetch("/api/admin/auth/session", {
      method: "POST",
      credentials: "include",
    });
    const sessionData = (await sessionRes.json().catch(() => ({}))) as {
      ok?: boolean;
      message?: string;
    };

    setLoading(false);

    if (!sessionRes.ok || !sessionData.ok) {
      await supabase.auth.signOut();
      setError(sessionData.message || "Unable to start an admin session. Please try again.");
      return;
    }

    router.replace("/admin");
    router.refresh();
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-homigo-bg px-4 py-12">
      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-homigo-secondary text-xl font-bold text-white">
            H
          </div>
          <h1 className="text-2xl font-semibold text-homigo-primary">Homigo Admin</h1>
          <p className="mt-2 text-sm text-slate-600">
            Sign in with your administrator account
          </p>
        </div>

        <form
          onSubmit={handleLogin}
          className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8"
        >
          <label className="block">
            <span className="text-sm font-medium text-slate-700">Email</span>
            <input
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@homigo.com"
              className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-homigo-primary outline-none transition-all placeholder:text-slate-400 focus:border-homigo-secondary focus:bg-white focus:ring-2 focus:ring-homigo-secondary/20"
              required
            />
          </label>

          <label className="mt-4 block">
            <span className="text-sm font-medium text-slate-700">Password</span>
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-homigo-primary outline-none transition-all placeholder:text-slate-400 focus:border-homigo-secondary focus:bg-white focus:ring-2 focus:ring-homigo-secondary/20"
              required
            />
          </label>

          {error && (
            <p className="mt-4 rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="mt-6 w-full rounded-xl bg-homigo-secondary py-3 text-sm font-semibold text-white transition-colors hover:bg-blue-900 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </div>
    </div>
  );
}
