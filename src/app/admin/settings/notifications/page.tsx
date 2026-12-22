"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { SettingsSidebar } from "../invoice-settings/page";
import { usePermissions } from "@/lib/usePermissions";
import { usePushNotifications } from "@/lib/push/usePushNotifications";
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  type NotificationSettings,
  type NotificationToggleKey,
} from "@/lib/push/types";

interface ToggleItem {
  key: NotificationToggleKey;
  label: string;
  description: string;
  badge?: string;
}

const ADMIN_TOGGLES: ToggleItem[] = [
  {
    key: "admin_inbox_message",
    label: "Inbox WhatsApp Messages",
    description: "Notify Owners & Managers immediately when a customer sends a message in the Inbox tab.",
    badge: "Instant",
  },
  {
    key: "admin_new_lead",
    label: "New Lead Form Submissions",
    description: "Notify Owners & Managers immediately whenever someone submits the enquiry / lead form.",
    badge: "Instant",
  },
  {
    key: "admin_member_expiry",
    label: "Member Expiry Updates",
    description: "Send a daily summary of memberships expiring today or within the configured threshold.",
    badge: "Daily",
  },
  {
    key: "admin_no_classes_tomorrow",
    label: "No Classes Scheduled Tomorrow",
    description: "Remind Owners & Managers the day before when a branch has 0 classes scheduled for tomorrow.",
    badge: "Day Before",
  },
  {
    key: "admin_payment_received",
    label: "Billing & Online Payments",
    description: "Notify Owners & Managers immediately when billing, trial, or Razorpay payments complete.",
    badge: "Instant",
  },
];

const MEMBER_TOGGLES: ToggleItem[] = [
  {
    key: "member_booking_confirmed",
    label: "Class & PT Booking Confirmations",
    description: "Notify members when they book a class or when staff schedules a class/PT session for them.",
  },
  {
    key: "member_payment_confirmed",
    label: "Payment Confirmations",
    description: "Send a push receipt confirmation to members after studio or online invoice payments.",
  },
  {
    key: "member_session_reminder",
    label: "Session Balance & Validity Reminders",
    description: "Remind members periodically about remaining sessions and validity days left on their plan.",
  },
  {
    key: "member_studio_holiday",
    label: "Studio Holiday Announcements",
    description: "Broadcast a push alert to members whenever a studio holiday is declared.",
  },
];

function Switch({
  checked,
  onChange,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-accent/30 disabled:opacity-50 ${
        checked ? "bg-accent" : "bg-fg-5/30"
      }`}
    >
      <span
        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition duration-200 ease-in-out ${
          checked ? "translate-x-5" : "translate-x-0"
        }`}
      />
    </button>
  );
}

export default function NotificationSettingsPage() {
  const router = useRouter();
  const { role, loading: permLoading } = usePermissions();
  const {
    ready: pushReady,
    isSupported: pushSupported,
    permission: pushPermission,
    isSubscribed,
    loading: pushActionLoading,
    subscribe,
    unsubscribe,
    sendTestNotification,
  } = usePushNotifications();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState<NotificationSettings>(DEFAULT_NOTIFICATION_SETTINGS);
  const [envStatus, setEnvStatus] = useState<{
    vapidConfigured: boolean;
    cronSecretConfigured: boolean;
  } | null>(null);

  // TEMPORARY TEST UI state
  const [testSending, setTestSending] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);

  useEffect(() => {
    if (!permLoading && role && role !== "Owner" && role !== "Manager") {
      router.push("/admin/access-denied");
    }
  }, [permLoading, role, router]);

  useEffect(() => {
    async function load() {
      try {
        setLoading(true);
        const res = await fetch("/api/admin/settings/notifications", { cache: "no-store" });
        const data = await res.json();
        if (res.ok && data?.settings) {
          setSettings({ ...DEFAULT_NOTIFICATION_SETTINGS, ...data.settings });
          if (data.envStatus) setEnvStatus(data.envStatus);
        } else if (!res.ok) {
          setError(data?.error || "Failed to load notification settings.");
        }
      } catch {
        setError("Failed to load notification settings.");
      } finally {
        setLoading(false);
      }
    }
    load();
  }, []);

  const handleToggle = async (key: NotificationToggleKey, value: boolean) => {
    const prev = settings;
    const updated = { ...settings, [key]: value };
    setSettings(updated);
    setError(null);
    setSaveSuccess(null);

    try {
      setSaving(true);
      const res = await fetch("/api/admin/settings/notifications", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [key]: value }),
      });
      const data = await res.json();
      if (!res.ok) {
        setSettings(prev);
        setError(data?.error || "Failed to update notification setting.");
      } else {
        if (data?.settings) setSettings({ ...DEFAULT_NOTIFICATION_SETTINGS, ...data.settings });
        setSaveSuccess("Notification preferences saved.");
        setTimeout(() => setSaveSuccess(null), 3000);
      }
    } catch {
      setSettings(prev);
      setError("Failed to save notification setting.");
    } finally {
      setSaving(false);
    }
  };

  const handleSaveExpiryDays = async (e: React.FormEvent) => {
    e.preventDefault();
    const safeDays = Math.max(1, Math.min(30, Number(settings.admin_expiry_days) || 7));
    setError(null);
    setSaveSuccess(null);

    try {
      setSaving(true);
      const res = await fetch("/api/admin/settings/notifications", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ admin_expiry_days: safeDays }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error || "Failed to save expiry threshold.");
      } else {
        if (data?.settings) setSettings({ ...DEFAULT_NOTIFICATION_SETTINGS, ...data.settings });
        setSaveSuccess(`Expiry alert window updated to ${safeDays} day${safeDays > 1 ? "s" : ""}.`);
        setTimeout(() => setSaveSuccess(null), 4000);
      }
    } catch {
      setError("Failed to save expiry threshold.");
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTestSending(true);
    setTestResult(null);
    const res = await sendTestNotification();
    setTestResult({
      ok: res.ok,
      msg: res.ok
        ? "Test push sent! Check your device notifications."
        : res.error || "Could not send test notification.",
    });
    setTestSending(false);
  };

  return (
    <div className="animate-fade-in flex flex-col md:flex-row gap-6 items-start">
      <SettingsSidebar />

      <div className="flex-1 space-y-6 max-w-4xl min-w-0 w-full">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-fg">Notification Settings</h1>
          <p className="text-xs text-fg-4 mt-1">
            Control which app push notifications are sent to Owners &amp; Admins and Members.
          </p>
        </div>

        {saveSuccess && (
          <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 text-xs sm:text-sm font-semibold flex items-center gap-2">
            <svg className="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
            </svg>
            <span>{saveSuccess}</span>
          </div>
        )}

        {error && (
          <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-400/20 text-red-500 text-xs sm:text-sm font-medium">
            {error}
          </div>
        )}

        {envStatus && (!envStatus.vapidConfigured || !envStatus.cronSecretConfigured) && (
          <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-amber-700 dark:text-amber-300 text-xs space-y-1.5">
            <p className="font-bold text-sm">Server Environment Setup Needed</p>
            {!envStatus.vapidConfigured && (
              <p>
                • Push keys (<code>NEXT_PUBLIC_VAPID_PUBLIC_KEY</code> &amp; <code>VAPID_PRIVATE_KEY</code>) are not configured on this server yet.
              </p>
            )}
            {!envStatus.cronSecretConfigured && (
              <p>
                • <code>CRON_SECRET</code> is not configured on this server yet (needed for automated daily evening Vercel cron runs).
              </p>
            )}
          </div>
        )}

        {/* This Device Subscription & Temporary Test Card */}
        <div className="bg-surface rounded-2xl border border-line p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-fg">This Device</h2>
              <p className="text-xs text-fg-4 mt-0.5">
                {!pushReady
                  ? "Checking notification status..."
                  : !pushSupported
                  ? "Push notifications are unavailable in this browser or VAPID public key is missing."
                  : pushPermission === "denied"
                  ? "Notifications are blocked in your browser site settings."
                  : isSubscribed
                  ? "This device is subscribed to receive Owner/Admin push alerts."
                  : "Notifications are not enabled on this device yet."}
              </p>
            </div>
            {pushReady && pushSupported && pushPermission !== "denied" && (
              <div className="flex items-center gap-2 shrink-0">
                {isSubscribed ? (
                  <button
                    type="button"
                    onClick={unsubscribe}
                    disabled={pushActionLoading}
                    className="px-3.5 py-2 rounded-xl border border-line bg-surface-2 hover:bg-hover text-xs font-semibold text-fg-2 transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    {pushActionLoading ? "Updating..." : "Disable on This Device"}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={subscribe}
                    disabled={pushActionLoading}
                    className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    {pushActionLoading ? "Enabling..." : "Enable Notifications"}
                  </button>
                )}
              </div>
            )}
          </div>

          {/* TEMPORARY TEST UI */}
          {isSubscribed && (
            <div className="pt-3 border-t border-line flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-fg">Test Push Delivery (Temporary)</p>
                <p className="text-[11px] text-fg-4">
                  Send a test notification to this device to verify end-to-end delivery.
                </p>
                {testResult && (
                  <p className={`text-xs font-medium mt-1 ${testResult.ok ? "text-emerald-600" : "text-amber-600"}`}>
                    {testResult.msg}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={handleTest}
                disabled={testSending}
                className="px-3.5 py-2 rounded-xl bg-accent hover:bg-accent-dark text-white text-xs font-bold transition-colors disabled:opacity-50 cursor-pointer shrink-0"
              >
                {testSending ? "Sending..." : "Send Test Notification"}
              </button>
            </div>
          )}
        </div>

        {loading ? (
          <div className="bg-surface rounded-2xl border border-line p-12 text-center">
            <div className="w-8 h-8 border-2 border-accent/30 border-t-accent rounded-full animate-spin mx-auto mb-3" />
            <p className="text-xs text-fg-4">Loading notification preferences...</p>
          </div>
        ) : (
          <>
            {/* Admin & Owner Notifications */}
            <div className="bg-surface rounded-2xl border border-line overflow-hidden">
              <div className="px-5 py-4 border-b border-line bg-surface-2/40">
                <h2 className="text-sm font-bold text-fg">Admin &amp; Owner Alerts</h2>
                <p className="text-xs text-fg-4 mt-0.5">
                  Delivered exclusively to Owner and Manager (Admin) devices.
                </p>
              </div>
              <div className="divide-y divide-line">
                {ADMIN_TOGGLES.map((item) => (
                  <div key={item.key} className="px-5 py-4 space-y-3">
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="text-sm font-semibold text-fg">{item.label}</p>
                          {item.badge && (
                            <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-accent/10 text-accent">
                              {item.badge}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-fg-4 mt-0.5">{item.description}</p>
                      </div>
                      <Switch
                        checked={Boolean(settings[item.key])}
                        onChange={(val) => handleToggle(item.key, val)}
                        disabled={saving}
                      />
                    </div>

                    {item.key === "admin_member_expiry" && settings.admin_member_expiry && (
                      <form
                        onSubmit={handleSaveExpiryDays}
                        className="pt-2 flex flex-wrap items-center gap-2.5 text-xs"
                      >
                        <span className="text-fg-3 font-medium">Notify when expiring within:</span>
                        <div className="flex items-center gap-1.5">
                          {[3, 7, 14].map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() =>
                                setSettings((s) => ({ ...s, admin_expiry_days: preset }))
                              }
                              className={`px-2.5 py-1 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                                settings.admin_expiry_days === preset
                                  ? "bg-accent text-white border-accent"
                                  : "bg-surface-2 border-line text-fg-3 hover:text-fg"
                              }`}
                            >
                              {preset}d
                            </button>
                          ))}
                        </div>
                        <input
                          type="number"
                          min={1}
                          max={30}
                          value={settings.admin_expiry_days}
                          onChange={(e) =>
                            setSettings((s) => ({
                              ...s,
                              admin_expiry_days: parseInt(e.target.value || "7", 10),
                            }))
                          }
                          className="w-16 px-2.5 py-1 rounded-lg border border-line bg-surface-2 text-fg text-xs font-semibold text-center"
                        />
                        <span className="text-fg-4">days</span>
                        <button
                          type="submit"
                          disabled={saving}
                          className="px-3 py-1 rounded-lg bg-rail text-white font-semibold text-xs hover:bg-rail/90 disabled:opacity-50 cursor-pointer"
                        >
                          Apply
                        </button>
                      </form>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Member Notifications */}
            <div className="bg-surface rounded-2xl border border-line overflow-hidden">
              <div className="px-5 py-4 border-b border-line bg-surface-2/40">
                <h2 className="text-sm font-bold text-fg">Member App Alerts</h2>
                <p className="text-xs text-fg-4 mt-0.5">
                  Delivered to members on their installed app or subscribed browser.
                </p>
              </div>
              <div className="divide-y divide-line">
                {MEMBER_TOGGLES.map((item) => (
                  <div
                    key={item.key}
                    className="px-5 py-4 flex items-start justify-between gap-4"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-fg">{item.label}</p>
                      <p className="text-xs text-fg-4 mt-0.5">{item.description}</p>
                    </div>
                    <Switch
                      checked={Boolean(settings[item.key])}
                      onChange={(val) => handleToggle(item.key, val)}
                      disabled={saving}
                    />
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
