"use client";

import { usePushNotifications } from "@/lib/push/usePushNotifications";
import { useEffect, useState } from "react";

const SUGGESTION_DISMISSED_KEY = "corhaus_push_suggestion_dismissed";

export default function PushPermissionBanner({
  role = "member",
  className = "",
}: {
  role?: "admin" | "staff" | "member" | "developer";
  className?: string;
}) {
  const { ready, isSupported, permission, isSubscribed, loading, subscribe } =
    usePushNotifications();

  const [suggestionDismissed, setSuggestionDismissed] = useState(false);

  useEffect(() => {
    try {
      if (localStorage.getItem(SUGGESTION_DISMISSED_KEY) === "1") {
        setSuggestionDismissed(true);
      }
    } catch {}
  }, []);

  const handleDismissSuggestion = () => {
    setSuggestionDismissed(true);
    try {
      localStorage.setItem(SUGGESTION_DISMISSED_KEY, "1");
    } catch {}
  };

  if (!ready || !isSupported || isSubscribed || permission === "denied" || suggestionDismissed) {
    return null;
  }

  const roleText =
    role === "admin"
      ? "inbox messages, new leads, member expiry updates, tomorrow's schedule, and payments"
      : role === "staff"
      ? "important studio updates and schedule notices"
      : role === "developer"
      ? "support ticket and maintenance updates"
      : "class bookings, session balance, payments, and studio holiday notices";

  return (
    <div
      className={`p-3 sm:p-3.5 rounded-2xl bg-emerald-600/10 border border-emerald-600/25 flex items-center justify-between gap-3 shadow-xs mb-4 animate-fade-in ${className}`}
    >
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0 font-bold text-sm shadow-xs">
          🔔
        </div>
        <div className="min-w-0">
          <p className="text-xs sm:text-sm font-bold text-fg leading-tight">
            Enable App Notifications
          </p>
          <p className="text-[11px] sm:text-xs text-fg-3 leading-snug">
            Get instant updates for {roleText}.
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={subscribe}
          disabled={loading}
          className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-xs transition-all disabled:opacity-50 cursor-pointer whitespace-nowrap"
        >
          {loading ? "Enabling..." : "Enable Alerts"}
        </button>
        <button
          type="button"
          onClick={handleDismissSuggestion}
          className="w-8 h-8 rounded-xl flex items-center justify-center text-fg-4 hover:text-fg hover:bg-emerald-600/10 transition-colors cursor-pointer shrink-0"
          aria-label="Dismiss notification suggestion"
          title="Close"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
    </div>
  );
}
