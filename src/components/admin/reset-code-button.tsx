"use client";

import { useState } from "react";
import { canIssueResetCode } from "@/lib/auth/reset-permission";
import { usePermissions } from "@/lib/usePermissions";

/** Creates a one-time password reset code. Hidden from people who can't. */
export default function ResetCodeButton({ kind, id }: { kind: "member" | "staff"; id: string }) {
  const { role } = usePermissions();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ code: string; email: string; validMinutes: number } | null>(null);

  if (!canIssueResetCode(role, kind)) return null;

  async function create() {
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch("/api/admin/login-reset-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, id }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok) setResult(data);
      else setError(data?.error || "Couldn't create a code. Please try again.");
    } catch {
      setError("Couldn't connect. Please try again.");
    }
    setLoading(false);
  }

  return (
    <div className="rounded-xl border border-line bg-surface-2 p-4 space-y-2">
      <p className="text-sm font-semibold text-fg">Forgot their password?</p>
      <p className="text-xs text-fg-3">Check who they are first, then create a one-time code for them.</p>
      <button
        type="button"
        onClick={create}
        disabled={loading}
        className="px-3 py-2 rounded-xl border border-line bg-surface text-xs font-semibold text-fg hover:bg-hover disabled:opacity-50"
      >
        {loading ? "Creating..." : result ? "Create another code" : "Create reset code"}
      </button>
      {error && <p role="alert" className="text-xs font-semibold text-red-500">{error}</p>}
      {result && (
        <div role="status" className="text-xs text-fg-3 space-y-1">
          <p className="text-xl font-mono font-bold tracking-widest text-fg">{result.code}</p>
          <p className="break-all">For {result.email}. Works once, for {result.validMinutes} minutes.</p>
          <p>They choose Forgot password, then &ldquo;I have a code from the studio&rdquo;.</p>
        </div>
      )}
    </div>
  );
}
