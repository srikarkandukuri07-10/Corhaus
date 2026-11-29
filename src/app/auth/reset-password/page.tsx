"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Logo from "@/components/logo";
import { MIN_PASSWORD_LENGTH } from "@/lib/auth/password";

const inputCls =
  "w-full px-4 py-3 rounded-xl border border-line bg-surface-2/50 text-fg transition-all focus:outline-none focus:border-accent";

/** Where the emailed reset link lands. The link's token is in the URL hash. */
export default function ResetPasswordPage() {
  // undefined = still reading the link, null = the link has no token
  const [accessToken, setAccessToken] = useState<string | null | undefined>(undefined);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const token = new URLSearchParams(window.location.hash.slice(1)).get("access_token");
    // Keep the token out of browser history.
    window.history.replaceState(null, "", window.location.pathname);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the hash only exists in the browser
    setAccessToken((current) => current ?? token);
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (password !== confirm) {
      setError("The passwords don't match.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessToken, password }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.redirectUrl) {
        window.location.href = data.redirectUrl;
        return;
      }
      setError(data?.error || "Something went wrong. Please try again.");
    } catch {
      setError("We couldn't connect. Please check your internet and try again.");
    }
    setSaving(false);
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-surface-2 px-4 py-6">
      <div className="w-full max-w-md">
        <div className="mb-6 flex justify-center">
          <Logo href="/auth/login" variant="auto" size="lg" />
        </div>
        <div className="bg-surface rounded-2xl shadow-lg shadow-rail/5 p-4 sm:p-8 border border-line">
          <h1 className="text-xl font-medium text-fg mb-4">Set a new password</h1>
          {accessToken === null && (
            <p className="text-sm text-fg-3">This reset link is invalid or has expired. Please request a new one.</p>
          )}
          {accessToken && (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label htmlFor="new-password" className="block text-sm font-medium text-fg/70 mb-1.5">New password</label>
                <input id="new-password" type="password" required minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password"
                  value={password} onChange={(e) => setPassword(e.target.value)} className={inputCls} />
                <p className="text-[11px] text-fg-5 mt-1">At least {MIN_PASSWORD_LENGTH} characters.</p>
              </div>
              <div>
                <label htmlFor="confirm-password" className="block text-sm font-medium text-fg/70 mb-1.5">Confirm password</label>
                <input id="confirm-password" type="password" required minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password"
                  value={confirm} onChange={(e) => setConfirm(e.target.value)} className={inputCls} />
              </div>
              {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
              <button type="submit" disabled={saving}
                className="w-full py-3 rounded-xl bg-rail text-white font-medium hover:bg-rail/90 transition-colors disabled:opacity-50">
                {saving ? "Saving..." : "Save and sign in"}
              </button>
            </form>
          )}
          <Link href="/auth/login" className="mt-4 block text-xs text-center text-fg-4 hover:text-fg font-medium">
            &larr; Back to sign-in
          </Link>
        </div>
      </div>
    </div>
  );
}
