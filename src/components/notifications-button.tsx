"use client";

import { useEffect, useState, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import { formatDate } from "@/lib/date-utils";

import { useRouter } from "next/navigation";

interface Notification {
  id: string;
  message: string;
  time?: string;
  type?: string;
  email?: string;
}

interface NotificationsButtonProps {
  role: "admin" | "member";
}

export default function NotificationsButton({ role }: NotificationsButtonProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const supabase = createClient();
  const router = useRouter();

  useEffect(() => {
    async function fetchNotifications() {
      if (role === "admin") {
        try {
          const res = await fetch("/api/admin/notifications");
          const json = await res.json();
          if (json.notifications) {
            setNotifications(
              json.notifications.map((n: any) => ({
                id: n.id,
                message: n.message,
                type: n.type,
                email: n.email,
                time: new Date(n.created_at).toLocaleTimeString("en-IN", {
                  hour: "2-digit",
                  minute: "2-digit",
                }),
              }))
            );
          }
        } catch (e) {
          console.error("[Admin Notifications] fetch error:", e);
        }
        return;
      }

      if (role === "member") {
        const { data: userData } = await supabase.auth.getUser();
        if (!userData.user) return;

        const today = new Date();
        const todayStr = today.getFullYear() + "-" + String(today.getMonth() + 1).padStart(2, '0') + "-" + String(today.getDate()).padStart(2, '0');

        const { data, error } = await supabase
          .from("bookings")
          .select("id, classes!inner(id, title, class_date, class_time)")
          .eq("member_id", userData.user.id)
          .eq("booking_status", "booked")
          .eq("classes.class_date", todayStr);

        if (!error && data) {
          const newNotifications: Notification[] = [];
          const now = new Date();
          
          data.forEach((booking: any) => {
            const classTimeStr = booking.classes.class_time;
            if (!classTimeStr) return;
            
            const [hours, minutes] = classTimeStr.split(':').map(Number);
            const classDate = new Date();
            classDate.setHours(hours, minutes, 0, 0);

            const diffMs = classDate.getTime() - now.getTime();
            const diffMins = Math.floor(diffMs / 60000);

            if (diffMins > 0 && diffMins <= 45) {
              newNotifications.push({
                id: booking.id,
                message: `Reminder: Your class "${booking.classes.title}" starts in ${diffMins} minutes!`,
                time: classTimeStr.substring(0, 5)
              });
            }
          });
          
          setNotifications(newNotifications);
        }
      }
    }

    fetchNotifications();

    const interval = setInterval(fetchNotifications, role === "admin" ? 15000 : 60000);
    return () => clearInterval(interval);
  }, [role, supabase]);

  async function markAllRead() {
    if (role !== "admin") return;
    const unreadIds = notifications.map((n) => n.id);
    if (unreadIds.length === 0) return;
    try {
      await fetch("/api/admin/notifications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: unreadIds }),
      });
    } catch { }
    setNotifications([]);
    setIsOpen(false);
  }

  useEffect(() => {
    function handleClickOutside(event: MouseEvent | TouchEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("touchstart", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("touchstart", handleClickOutside);
    };
  }, []);

  return (
    <div className="relative flex-shrink-0" ref={dropdownRef}>
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="p-2 rounded-full text-fg-3 hover:text-fg hover:bg-brand-sand/30 transition-colors relative"
        title="Notifications"
      >
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
        </svg>
        {notifications.length > 0 && (
          <span className="absolute top-1.5 right-1.5 w-2 h-2 bg-red-500 rounded-full border-2 border-white"></span>
        )}
      </button>

      {isOpen && (
        <div className="fixed left-3 right-3 top-16 sm:absolute sm:inset-auto sm:right-0 sm:top-full sm:mt-2 sm:w-80 sm:max-w-sm bg-surface rounded-2xl shadow-2xl border border-line overflow-hidden z-50 animate-fade-in">
          <div className="px-4 py-3 border-b border-line bg-surface-2/30 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-fg">Notifications</h3>
            {role === "admin" && notifications.length > 0 && (
              <button onClick={markAllRead} className="text-xs text-accent hover:text-accent-dark font-medium">
                Mark all read
              </button>
            )}
          </div>
          <div className="max-h-80 overflow-y-auto">
            {notifications.length === 0 ? (
              <div className="px-4 py-6 text-center text-sm text-fg-4">
                No new notifications
              </div>
            ) : (
              notifications.map((notif) => {
                if (notif.type === "referral_request") {
                  return (
                    <ReferralRequestNotificationItem
                      key={notif.id}
                      notification={notif}
                      onResolved={() => {
                        setNotifications((prev) => prev.filter((n) => n.id !== notif.id));
                      }}
                    />
                  );
                }
                if (notif.type === "freeze_request") {
                  return (
                    <FreezeRequestNotificationItem
                      key={notif.id}
                      notification={notif}
                      onResolved={() => {
                        setNotifications((prev) => prev.filter((n) => n.id !== notif.id));
                      }}
                    />
                  );
                }
                if (notif.type === "new_lead") {
                  return (
                    <div
                      key={notif.id}
                      className="px-4 py-3 border-b border-line hover:bg-surface-2/30 transition-colors last:border-0 cursor-pointer"
                      onClick={() => {
                        router.push("/admin/leads");
                        setIsOpen(false);
                      }}
                    >
                      <div className="flex items-start gap-2.5">
                        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent/10 border border-accent/25">
                          <svg className="w-3.5 h-3.5 text-accent" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M18 9v3m0 0v3m0-3h3m-3 0h-3M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18Z" />
                          </svg>
                        </span>
                        <div className="min-w-0">
                          <p className="text-sm text-fg">{notif.message}</p>
                          {notif.time && (
                            <span className="text-xs text-fg-4 mt-1 block">{notif.time}</span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                }
                if (notif.type === "member_expiry") {
                  return (
                    <div
                      key={notif.id}
                      className="px-4 py-3 border-b border-line hover:bg-surface-2/30 transition-colors last:border-0 cursor-pointer"
                      onClick={() => {
                        router.push("/admin/members");
                        setIsOpen(false);
                      }}
                    >
                      <div className="flex items-start gap-2.5">
                        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-amber-500/10 border border-amber-500/25">
                          <svg className="w-3.5 h-3.5 text-amber-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                          </svg>
                        </span>
                        <div className="min-w-0">
                          <p className="text-sm text-fg">{notif.message}</p>
                          {notif.time && (
                            <span className="text-xs text-fg-4 mt-1 block">{notif.time}</span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                }
                return (
                  <div key={notif.id} className="px-4 py-3 border-b border-line hover:bg-surface-2/30 transition-colors last:border-0">
                    <p className="text-sm text-fg">{notif.message}</p>
                    {notif.time && (
                      <span className="text-xs text-fg-4 mt-1 block">{notif.time}</span>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ReferralRequestNotificationItem({
  notification,
  onResolved,
}: {
  notification: Notification;
  onResolved: () => void;
}) {
  const [request, setRequest] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [resolving, setResolving] = useState(false);
  const supabase = createClient();
  const router = useRouter();

  useEffect(() => {
    async function fetchDetails() {
      try {
        const { data, error } = await supabase
          .from("referral_requests")
          .select("*")
          .eq("applicant_email", notification.email)
          .eq("status", "pending")
          .maybeSingle();

        if (error) throw error;
        setRequest(data);
      } catch (err: any) {
        console.error("Failed to fetch referral request details:", err);
        setError("Failed to load details");
      } finally {
        setLoading(false);
      }
    }
    if (notification.email) {
      fetchDetails();
    } else {
      setLoading(false);
    }
  }, [notification.email, supabase]);

  const markNotificationRead = async () => {
    try {
      await fetch("/api/admin/notifications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [notification.id] }),
      });
    } catch (e) {
      console.error("Failed to mark notification read:", e);
    }
  };

  const handleResolve = async (action: "approve" | "reject") => {
    if (!request) return;
    setResolving(true);

    try {
      const res = await fetch("/api/referral/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: request.id, action }),
      });
      const json = await res.json();

      if (!res.ok) {
        alert(json.error || `Failed to ${action} request.`);
      } else {
        await markNotificationRead();
        onResolved();

        if (action === "approve") {
          const params = new URLSearchParams({
            prefill_name: json.data.applicant_name,
            prefill_email: json.data.applicant_email,
            prefill_phone: json.data.applicant_phone,
            referral_code: json.data.referral_code,
            referrer_name: json.data.referrer_name,
            referrer_email: json.data.referrer_email,
          });
          router.push(`/admin/members?${params.toString()}`);
        }
      }
    } catch (err) {
      console.error(`Error resolving referral request:`, err);
      alert("Something went wrong.");
    } finally {
      setResolving(false);
    }
  };

  if (loading) {
    return (
      <div className="px-4 py-3 border-b border-line text-xs text-fg-4 flex items-center justify-center gap-2">
        <div className="w-3 h-3 border border-accent/30 border-t-text-gold rounded-full animate-spin" />
        Loading request details...
      </div>
    );
  }

  if (error || !request) {
    return (
      <div className="px-4 py-3 border-b border-line hover:bg-surface-2/30 transition-colors">
        <p className="text-sm text-fg">{notification.message}</p>
        <span className="text-xs text-fg-5 mt-1 block">Referral Request (Details unavailable)</span>
      </div>
    );
  }

  return (
    <div className="px-4 py-4 border-b border-line bg-surface-2/10 space-y-3">
      <div className="flex justify-between items-start">
        <span className="text-[10px] font-semibold text-accent uppercase tracking-wider bg-accent/10 px-2 py-0.5 rounded-full">
          Referral Request
        </span>
        {notification.time && (
          <span className="text-xs text-fg-5">{notification.time}</span>
        )}
      </div>

      <div className="space-y-1.5 text-xs text-fg-2">
        <div>
          <span className="font-semibold text-fg-3">Applicant:</span> {request.applicant_name}
        </div>
        <div>
          <span className="font-semibold text-fg-3">Phone:</span> {request.applicant_phone}
        </div>
        <div>
          <span className="font-semibold text-fg-3">Email:</span> {request.applicant_email}
        </div>
        <div>
          <span className="font-semibold text-fg-3">Code:</span> {request.referral_code}
        </div>
        <div>
          <span className="font-semibold text-fg-3">Referred by:</span> {request.referrer_name}
        </div>
        <div>
          <span className="font-semibold text-fg-3">Date:</span> {formatDate(request.created_at)}

        </div>
      </div>

      <div className="flex gap-2 pt-1">
        <button
          onClick={() => handleResolve("approve")}
          disabled={resolving}
          className="flex-1 py-1.5 rounded-lg bg-green-500 text-white font-medium text-xs hover:bg-green-500/90 transition-colors disabled:opacity-50"
        >
          Approve
        </button>
        <button
          onClick={() => handleResolve("reject")}
          disabled={resolving}
          className="flex-1 py-1.5 rounded-lg border border-red-400 text-red-500 font-medium text-xs hover:bg-red-500/5 transition-colors disabled:opacity-50"
        >
          Reject
        </button>
      </div>
    </div>
  );
}

function FreezeRequestNotificationItem({
  notification,
  onResolved,
}: {
  notification: Notification;
  onResolved: () => void;
}) {
  const [request, setRequest] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [resolving, setResolving] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editStartDate, setEditStartDate] = useState("");
  const [editDays, setEditDays] = useState(7);
  const supabase = createClient();
  const router = useRouter();

  useEffect(() => {
    async function fetchDetails() {
      try {
        const { data: member } = await supabase
          .from("approved_members")
          .select("id, full_name")
          .eq("email", notification.email)
          .maybeSingle();

        if (member) {
          const { data: req } = await supabase
            .from("freeze_requests")
            .select("*, approved_members(full_name)")
            .eq("member_id", member.id)
            .eq("status", "pending")
            .order("requested_at", { ascending: false })
            .maybeSingle();

          if (req) {
            setRequest(req);
            setEditStartDate(req.requested_start_date);
            setEditDays(req.requested_days || 7);
          }
        }
      } catch (err: any) {
        console.error("Failed to fetch freeze request details:", err);
        setError("Failed to load request details");
      } finally {
        setLoading(false);
      }
    }
    if (notification.email) {
      fetchDetails();
    } else {
      setLoading(false);
    }
  }, [notification.email, supabase]);

  const markNotificationRead = async () => {
    try {
      await fetch("/api/admin/notifications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [notification.id] }),
      });
    } catch (e) {
      console.error("Failed to mark notification read:", e);
    }
  };

  const handleResolve = async (action: "approve" | "reject") => {
    if (!request) {
      await markNotificationRead();
      onResolved();
      return;
    }
    setResolving(true);

    try {
      const res = await fetch("/api/admin/freeze/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: request.id,
          action,
          freezeStart: isEditing ? editStartDate : request.requested_start_date,
          freezeDays: isEditing ? editDays : request.requested_days,
        }),
      });

      const json = await res.json();
      if (!res.ok) {
        alert(json.error || `Failed to ${action} freeze request.`);
      } else {
        await markNotificationRead();
        onResolved();
      }
    } catch (err: any) {
      alert(`Error resolving request: ${err.message}`);
    } finally {
      setResolving(false);
    }
  };

  if (loading) {
    return (
      <div className="px-4 py-3 border-b border-line text-xs text-fg-3">
        Loading request details...
      </div>
    );
  }

  if (error || !request) {
    return (
      <div className="px-4 py-3 border-b border-line flex items-center justify-between">
        <p className="text-xs text-fg">{notification.message}</p>
        <button
          onClick={async () => {
            await markNotificationRead();
            onResolved();
          }}
          className="text-[10px] text-text-gold font-semibold"
        >
          Dismiss
        </button>
      </div>
    );
  }

  const memberName = request.approved_members?.full_name || "Member";

  return (
    <div className="px-4 py-3 border-b border-line hover:bg-surface-2/30 transition-colors last:border-0 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold text-fg">Membership Freeze Request</span>
        {notification.time && (
          <span className="text-[10px] text-fg-5">{notification.time}</span>
        )}
      </div>

      <div className="space-y-1 text-xs text-fg-2 bg-surface-2/40 p-2.5 rounded-lg border border-line">
        <div>
          <span className="font-semibold text-fg-3">Member Name:</span> {memberName}
        </div>
        <div>
          <span className="font-semibold text-fg-3">Membership Type:</span> {request.package_type}
        </div>
        <div>
          <span className="font-semibold text-fg-3">Requested Start Date:</span> {request.requested_start_date}
        </div>
        <div>
          <span className="font-semibold text-fg-3">Requested Days:</span> {request.requested_days} Days
        </div>
        {request.reason && (
          <div>
            <span className="font-semibold text-fg-3">Reason:</span> {request.reason}
          </div>
        )}
      </div>

      {isEditing ? (
        <div className="space-y-2 pt-1 border-t border-line text-xs">
          <div>
            <label className="block text-[10px] font-bold text-fg mb-0.5">Edit Start Date:</label>
            <input
              type="date"
              value={editStartDate}
              onChange={(e) => setEditStartDate(e.target.value)}
              className="w-full p-1.5 border border-line rounded text-xs text-fg"
            />
          </div>
          <div>
            <label className="block text-[10px] font-bold text-fg mb-0.5">Edit Days (2-15):</label>
            <input
              type="number"
              min="2"
              max="15"
              value={editDays}
              onChange={(e) => setEditDays(parseInt(e.target.value, 10))}
              className="w-full p-1.5 border border-line rounded text-xs text-fg font-mono"
            />
          </div>
          <div className="flex gap-2">
            <button
              onClick={() => handleResolve("approve")}
              disabled={resolving}
              className="flex-1 py-1 rounded bg-bg-button text-white font-medium text-xs hover:bg-bg-button-hover"
            >
              Confirm Approval
            </button>
            <button
              onClick={() => setIsEditing(false)}
              className="px-2 py-1 rounded border border-line text-fg text-xs"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="flex gap-2 pt-1">
          <button
            onClick={() => setIsEditing(true)}
            disabled={resolving}
            className="flex-1 py-1.5 rounded-lg bg-bg-gold text-white font-medium text-xs hover:bg-bg-gold-hover transition-colors disabled:opacity-50"
          >
            Approve
          </button>
          <button
            onClick={() => handleResolve("reject")}
            disabled={resolving}
            className="flex-1 py-1.5 rounded-lg border border-red-300 text-red-700 font-medium text-xs hover:bg-red-50 transition-colors disabled:opacity-50"
          >
            Reject
          </button>
        </div>
      )}
    </div>
  );
}
