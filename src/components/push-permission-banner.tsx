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
  const {
    ready,
    isSupported,
    serverConfigured,
    permission,
    isSubscribed,
    loading,
    subscribe,
    sendTestNotification,
  } = usePushNotifications();

  const [suggestionDismissed, setSuggestionDismissed] = useState(false);
  const [testBannerDismissed, setTestBannerDismissed] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testFeedback, setTestFeedback] = useState<string | null>(null);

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

  if (!ready || !isSupported || permission === "denied") {
    return null;
  }

  // TEMPORARY TEST UI — shown only after user enables notifications so they can verify delivery.
  // Can be cleanly removed once testing is confirmed.
  if (isSubscribed) {
    if (testBannerDismissed) return null;

    const handleSendTest = async () => {
      setTesting(true);
      setTestFeedback(null);
      const res = await sendTestNotification();
      if (res.ok) {
        setTestFeedback("Test notification sent!");
      } else {
        setTestFeedback(res.error || "Could not send test alert.");
      }
      setTesting(false);
      setTimeout(() => setTestFeedback(null), 5000);
    };

    return (
      <div
        className={`px-3.5 py-2.5 rounded-2xl bg-surface border border-line-2 flex flex-wrap items-center justify-between gap-2.5 shadow-xs mb-4 animate-fade-in ${className}`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
          <p className="text-xs font-semibold text-fg truncate">
            App notifications active
            {!serverConfigured && (
              <span className="text-amber-600 font-normal ml-1.5">
                (Server VAPID keys not configured yet)
              </span>
            )}
          </p>
          {testFeedback && (
            <span className="text-[11px] font-medium text-accent ml-1">
              • {testFeedback}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleSendTest}
            disabled={testing}
            className="px-3 py-1 rounded-xl bg-accent hover:bg-accent-dark text-white font-bold text-xs transition-colors disabled:opacity-50 cursor-pointer"
          >
            {testing ? "Sending..." : "Send Test Notification"}
          </button>
          <button
            type="button"
            onClick={() => setTestBannerDismissed(true)}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-fg-4 hover:text-fg hover:bg-hover transition-colors cursor-pointer"
            aria-label="Close test notification bar"
            title="Dismiss"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      </div>
    );
  }

  if (suggestionDismissed) {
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
