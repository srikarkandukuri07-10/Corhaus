"use client";

import { useEffect, useState, useCallback, useTransition, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import { formatDate, formatTime, isClassStarted } from "@/lib/date-utils";

import Link from "next/link";

interface ClassData {
  id: string;
  title: string;
  instructor: string;
  class_date: string;
  class_time: string;
  max_capacity: number;
  created_at: string;
  status?: string;
}

interface BookingWithProfile {
  id: string;
  booking_status: string;
  created_at: string;
  member_id: string;
  cancelled_at?: string | null;
  attendance_status?: string;
  checked_in_at?: string | null;
  is_attended?: boolean;
  attendance?: any;
  approved_members?: {
    id: string;
    full_name: string;
    email: string;
    phone_number: string;
  } | null;
  profiles: {
    full_name: string;
    email: string;
    phone_number: string;
    avatar_url: string | null;
  } | null;
}

interface AttendanceWithProfile {
  id: string;
  scanned_at: string;
  member_id: string;
  approved_members?: {
    id: string;
    full_name: string;
    email: string;
    phone_number: string;
  } | null;
  profiles: {
    full_name: string;
    email: string;
    avatar_url: string | null;
  } | null;
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function getTodayIstString(): string {
  const now = new Date();
  const istDate = new Date(now.getTime() + (IST_OFFSET_MS - (-now.getTimezoneOffset() * 60 * 1000)));
  return istDate.toISOString().split("T")[0];
}

export default function AdminDashboard() {
  const [classes, setClasses] = useState<ClassData[]>([]);
  const [selectedClass, setSelectedClass] = useState<string | null>(null);
  const [bookings, setBookings] = useState<BookingWithProfile[]>([]);
  const [attended, setAttended] = useState<AttendanceWithProfile[]>([]);
  const [bookingsCountMap, setBookingsCountMap] = useState<Record<string, number>>({});
  const [allTrials, setAllTrials] = useState<any[]>([]);
  const trialsRef = useRef<any[]>([]);
  const classesRef = useRef<ClassData[]>([]);
  const [markingAttendanceId, setMarkingAttendanceId] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<{ id: string; text: string; success: boolean } | null>(null);
  
  // Real KPI Metrics
  const [todaysClassesCount, setTodaysClassesCount] = useState<number>(0);
  const [totalMembersCount, setTotalMembersCount] = useState<number>(0);
  const [todaysRevenue, setTodaysRevenue] = useState<number>(0);
  const [checkInsTodayCount, setCheckInsTodayCount] = useState<number>(0);

  // Search & Filter
  const [searchQuery, setSearchQuery] = useState("");
  const [rosterTab, setRosterTab] = useState<"bookings" | "attended">("bookings");
  const [rosterSearch, setRosterSearch] = useState("");

  const [loading, setLoading] = useState(true);
  const [bookingsLoading, setBookingsLoading] = useState(false);
  const [attendanceLoading, setAttendanceLoading] = useState(false);

  const supabase = createClient();
  useEffect(() => { trialsRef.current = allTrials; }, [allTrials]);
  useEffect(() => { classesRef.current = classes; }, [classes]);
  const [, startTransition] = useTransition();

  // Load KPI metrics and classes dynamically from Supabase
  const loadDashboardData = useCallback(async () => {
    try {
      setLoading(true);
      const todayStr = getTodayIstString();
      let bMap: Record<string, number> = {};
      let trialsList: any[] = [];

      // Shared session + KPI fetch kicked off concurrently with classes fetch
      const { data: { session } } = await supabase.auth.getSession();
      const headers: Record<string, string> = {};
      if (session?.access_token) headers["Authorization"] = `Bearer ${session.access_token}`;
      const dashboardP = fetch("/api/admin/dashboard", { headers, cache: "no-store" }).catch(() => null);

      // 1. Fetch Classes (for schedule) - try service-role API first for consistency
      let classData: any[] | null = null;
      let classError: any = null;
      try {
        const apiRes = await fetch("/api/admin/classes/data", { headers, cache: "no-store" });
        if (apiRes.ok) {
          const json = await apiRes.json();
          classData = json.sessions || json.data || [];
          if (Array.isArray(json.trials)) trialsList = json.trials;
          if (Array.isArray(json.bookings)) {
            json.bookings.forEach((b: any) => {
              if (b.class_id && b.booking_status !== "cancelled") {
                bMap[b.class_id] = (bMap[b.class_id] || 0) + 1;
              }
            });
          }
        } else {
          throw new Error("API failed");
        }
      } catch {
        const res = await supabase.from("classes").select("*").order("class_date", { ascending: true }).order("class_time", { ascending: true });
        classData = res.data;
        classError = res.error;
        try {
          const { data: trData } = await supabase.from("trial_members").select("id,full_name,phone_number,email,trial_date,trial_time,class_id,class_name,status,payment_status").in("status", ["Scheduled", "Attended"]);
          if (Array.isArray(trData)) trialsList = trData;
        } catch {}
      }

      if (classError) {
        console.error("Failed to load classes:", classError);
      }

      let upcomingClasses: ClassData[] = [];
      let todayCount = 0;

      if (classData) {
        upcomingClasses = classData.filter((c) => c.class_date === todayStr && c.status !== "cancelled");
        todayCount = upcomingClasses.length;
      }

      // 2-5. Fetch KPIs via service-role API (bypasses RLS, consistent across devices)
      let membersCount = 0;
      let revTotal = 0;
      let checkInsCount = 0;
      try {
        const res = await dashboardP;
        if (!res) throw new Error("dashboard API failed");
        if (res.ok) {
          const json = await res.json();
          membersCount = json.totalMembers ?? 0;
          revTotal = json.monthlyRevenue ?? 0;
          checkInsCount = json.checkInsToday ?? 0;
          todayCount = json.todaysClasses ?? todayCount;
          if (json.bookingsCountMap) {
            bMap = { ...bMap, ...json.bookingsCountMap };
          }
        } else {
          throw new Error("dashboard API failed");
        }
      } catch {
        // Fallback to direct queries if API fails
        const { data: allBookings } = await supabase.from("bookings").select("class_id").not("booking_status", "eq", "cancelled");
        if (allBookings) {
          allBookings.forEach((b) => { bMap[b.class_id] = (bMap[b.class_id] || 0) + 1; });
        }
        const { count } = await supabase.from("approved_members").select("*", { count: "exact", head: true });
        membersCount = count || 0;
        const istNow = new Date(new Date().getTime() + IST_OFFSET_MS - (-new Date().getTimezoneOffset() * 60 * 1000));
        const firstOfMonthIso = `${istNow.getFullYear()}-${String(istNow.getMonth() + 1).padStart(2, "0")}-01T00:00:00.000+05:30`;
        const { data: monthlyInvoices } = await supabase.from("invoices").select("amount_paid, grand_total, payment_status, created_at").gte("created_at", firstOfMonthIso);
        if (monthlyInvoices) {
          revTotal = monthlyInvoices.reduce((sum, inv) => {
            if (inv.created_at && new Date(inv.created_at).getTime() < new Date("2026-11-01T00:00:00+05:30").getTime()) return sum;
            const status = (inv.payment_status || "").toLowerCase();
            if (status === "paid" || status === "completed") {
              const paid = inv.amount_paid != null && Number(inv.amount_paid) > 0 ? Number(inv.amount_paid) : Number(inv.grand_total || 0);
              return sum + paid;
            }
            return sum;
          }, 0);
        }
        const { data: checkInsData } = await supabase.from("attendance").select("id, attendance_status, scanned_at, created_at");
        if (checkInsData) {
          checkInsCount = checkInsData.filter((a: any) => {
            const status = (a.attendance_status || "").toLowerCase();
            const isAttended = status === "attended" || status === "present";
            if (!isAttended) return false;
            const dt = a.scanned_at || a.created_at;
            if (!dt) return false;
            return dt.startsWith(todayStr);
          }).length;
        }
      }

      // Ensure bMap has counts from API if not set
      if (Object.keys(bMap).length === 0) {
        try {
          const { data: { session } } = await supabase.auth.getSession();
          const headers: Record<string, string> = {};
          if (session?.access_token) headers["Authorization"] = `Bearer ${session.access_token}`;
          const bksRes = await fetch("/api/admin/bookings", { headers, cache: "no-store" });
          if (bksRes.ok) {
            const bksJson = await bksRes.json();
            (bksJson.bookings || []).forEach((b: any) => {
              if (b.class_id && b.booking_status !== "cancelled") {
                bMap[b.class_id] = (bMap[b.class_id] || 0) + 1;
              }
            });
          }
        } catch {}
      }

      // Add trial holders to the per-class counts (they have no bookings rows)
      if (trialsList.length && classData) {
        const ids = new Set<string>((classData as any[]).map((c: any) => c.id));
        const firstBySlot: Record<string, string> = {};
        (classData as any[]).forEach((c: any) => {
          const k = `${c.class_date}|${String(c.class_time).slice(0, 5)}`;
          if (!firstBySlot[k]) firstBySlot[k] = c.id;
        });
        trialsList.forEach((t: any) => {
          const sid = t.class_id && ids.has(t.class_id) ? t.class_id : firstBySlot[`${t.trial_date}|${String(t.trial_time || "").slice(0, 5)}`];
          if (sid) bMap[sid] = (bMap[sid] || 0) + 1;
        });
      }

      startTransition(() => {
        setAllTrials(trialsList);
        setClasses(upcomingClasses);
        setTodaysClassesCount(todayCount);
        setBookingsCountMap(bMap);
        setTotalMembersCount(membersCount || 0);
        setTodaysRevenue(revTotal);
        setCheckInsTodayCount(checkInsCount || 0);
        setLoading(false);
      });
    } catch (err) {
      console.error("loadDashboardData exception:", err);
      setLoading(false);
    }
  }, [supabase]);

  const loadRoster = useCallback(
    async (classId: string) => {
      setBookingsLoading(true);
      setAttendanceLoading(true);
      try {
        let allBookings: any[] = [];
        const { data: { session } } = await supabase.auth.getSession();
        const headers: Record<string, string> = {};
        if (session?.access_token) headers["Authorization"] = `Bearer ${session.access_token}`;

        const bkRes = await fetch(`/api/admin/bookings`, { headers, cache: "no-store" });
        const bkJson = await bkRes.json();
        if (bkRes.ok && Array.isArray(bkJson?.bookings)) {
          allBookings = bkJson.bookings;
        } else {
          const [bkDataRes, amDataRes] = await Promise.all([
            supabase.from("bookings").select("*, profiles(id, full_name, email, phone_number)").eq("class_id", classId),
            supabase.from("approved_members").select("id, full_name, email, phone_number"),
          ]);
          const rawBks = bkDataRes.data || [];
          const amList = amDataRes.data || [];
          const amByEmail: Record<string, any> = {};
          amList.forEach((m: any) => {
            if (m.email) amByEmail[m.email.toLowerCase()] = m;
          });

          allBookings = rawBks.map((b: any) => {
            const p = b.profiles || {};
            const email = p.email || "";
            const am = email ? amByEmail[email.toLowerCase()] : null;
            return {
              ...b,
              approved_members: {
                id: am?.id || p.id || b.member_id,
                full_name: am?.full_name || p.full_name || (email ? email.split("@")[0] : "Member"),
                email: email,
                phone_number: am?.phone_number || p.phone_number || "N/A",
              },
            };
          });
        }

        const isAttended = (b: any) => {
          if (b.is_attended) return true;
          if (b.booking_status === "checked_in" || b.booking_status === "attended" || b.booking_status === "completed") return true;
          if (b.attendance_status === "present" || b.attendance_status === "attended" || Boolean(b.checked_in_at)) return true;
          return Boolean(b.attendance);
        };

        const classBookings = allBookings.filter(
          (b: any) =>
            (b.class_id === classId || b.classes?.id === classId) &&
            b.booking_status !== "cancelled"
        );

        const unattendedBookings = classBookings.filter((b: any) => !isAttended(b));
        const attendedBookings = classBookings.filter((b: any) => isAttended(b));

        // Trial holders for this class (no bookings rows): class_id match, else
        // date+time slot match. Skip anyone who already has a real booking.
        const sess = classesRef.current.find((c) => c.id === classId);
        const bookedEmails = new Set<string>();
        const bookedPhones = new Set<string>();
        classBookings.forEach((b: any) => {
          const em = (b.approved_members?.email || b.profiles?.email || "").toLowerCase();
          const ph = (b.approved_members?.phone_number || b.profiles?.phone_number || "").replace(/\D/g, "");
          if (em) bookedEmails.add(em);
          if (ph) bookedPhones.add(ph);
        });
        const sessionTrials = (trialsRef.current || []).filter((t: any) => {
          const match = t.class_id
            ? t.class_id === classId
            : !!sess && t.trial_date === sess.class_date && String(t.trial_time || "").slice(0, 5) === String(sess.class_time).slice(0, 5);
          if (!match) return false;
          const em = (t.email || "").toLowerCase();
          const ph = (t.phone_number || "").replace(/\D/g, "");
          if (em && bookedEmails.has(em)) return false;
          if (ph && bookedPhones.has(ph)) return false;
          return true;
        });
        const trialAsBooking = (t: any) => ({
          id: t.id,
          is_trial: true,
          trial_status: t.status,
          booking_status: t.status === "Attended" ? "checked_in" : "booked",
          created_at: "",
          member_id: t.id,
          approved_members: { id: t.id, full_name: t.full_name, email: t.email || "", phone_number: t.phone_number || "" },
          profiles: null,
        });
        const bookedTrials = sessionTrials.filter((t: any) => t.status !== "Attended").map(trialAsBooking);
        const attendedTrials = sessionTrials.filter((t: any) => t.status === "Attended").map(trialAsBooking);

        setBookings([...unattendedBookings, ...bookedTrials]);
        setAttended([...attendedBookings, ...attendedTrials]);

        // Keep capacity count strictly in sync with valid bookings + trials
        setBookingsCountMap((prev) => ({
          ...prev,
          [classId]: classBookings.length + sessionTrials.length,
        }));
      } catch (err) {
        console.error("loadRoster error:", err);
      } finally {
        setBookingsLoading(false);
        setAttendanceLoading(false);
      }
    },
    [supabase]
  );

  const loadBookings = loadRoster;
  const loadAttendance = loadRoster;

  const handleMarkAsAttended = async (booking: any) => {
    if (!selectedClass || markingAttendanceId || (booking as any)?.is_trial) return;
    setMarkingAttendanceId(booking.id);
    setActionNotice(null);

    try {
      const { data: { session } } = await supabase.auth.getSession();
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (session?.access_token) headers["Authorization"] = `Bearer ${session.access_token}`;

      const res = await fetch("/api/admin/attendance/manual", {
        method: "POST",
        headers,
        body: JSON.stringify({
          bookingId: booking.id,
          classId: selectedClass,
        }),
      });

      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Failed to mark attendance");
      }

      const nowIso = json.checkedInAt || new Date().toISOString();
      const attendedRecord: any = {
        ...booking,
        booking_status: "checked_in",
        attendance_status: "present",
        checked_in_at: nowIso,
        is_attended: true,
      };

      // 1. Immediately move from Booked Roster to Checked In
      setBookings((prev) => prev.filter((b) => b.id !== booking.id));
      setAttended((prev) => {
        if (prev.some((a) => a.id === booking.id)) return prev;
        return [attendedRecord, ...prev];
      });

      // 2. Increment check-ins today counter
      setCheckInsTodayCount((prev) => prev + 1);

      // 3. Show confirmation feedback
      setActionNotice({
        id: booking.id,
        text: "Attendance marked",
        success: true,
      });

      // 4. Background re-sync
      loadDashboardData();
    } catch (err: any) {
      console.error("handleMarkAsAttended error:", err);
      setActionNotice({
        id: booking.id,
        text: err.message || "Failed to mark attendance",
        success: false,
      });
    } finally {
      setMarkingAttendanceId(null);
    }
  };

  useEffect(() => {
    loadDashboardData();
  }, [loadDashboardData]);

  // Realtime subscriptions (debounced: bursts of bookings/check-ins coalesce
  // into one reload instead of hammering the API on every row change)
  useEffect(() => {
    let reloadTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleReload = () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        loadDashboardData();
        if (selectedClass) loadRoster(selectedClass);
      }, 2500);
    };
    const channel = supabase
      .channel("admin-dashboard-realtime")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "bookings" },
        () => scheduleReload()
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "classes" },
        () => scheduleReload()
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "attendance" },
        () => scheduleReload()
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "trial_members" },
        () => scheduleReload()
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "invoices" },
        () => scheduleReload()
      )
      .subscribe();

    return () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      supabase.removeChannel(channel);
    };
  }, [supabase, loadDashboardData, loadRoster, selectedClass]);

  function handleClassClick(classId: string) {
    if (selectedClass === classId) {
      setSelectedClass(null);
      setBookings([]);
      setAttended([]);
      setActionNotice(null);
    } else {
      setSelectedClass(classId);
      setActionNotice(null);
      loadRoster(classId);
    }
  }

  const todayFormatted = formatDate(new Date());
  const selectedClassData = classes.find((c) => c.id === selectedClass);


  const filteredClasses = classes.filter((c) => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return c.title.toLowerCase().includes(q) || c.instructor.toLowerCase().includes(q);
  });

  const filteredBookings = bookings.filter((b: any) => {
    if (!rosterSearch) return true;
    const q = rosterSearch.toLowerCase();
    const name = (b.approved_members?.full_name || b.profiles?.full_name || "").toLowerCase();
    const email = (b.approved_members?.email || b.profiles?.email || "").toLowerCase();
    const phone = (b.approved_members?.phone_number || b.profiles?.phone_number || "").toLowerCase();
    return name.includes(q) || email.includes(q) || phone.includes(q);
  });

  const filteredAttended = attended.filter((a: any) => {
    if (!rosterSearch) return true;
    const q = rosterSearch.toLowerCase();
    const name = (a.approved_members?.full_name || a.profiles?.full_name || "").toLowerCase();
    const email = (a.approved_members?.email || a.profiles?.email || "").toLowerCase();
    return name.includes(q) || email.includes(q);
  });

  return (
    <div className="space-y-6 animate-fade-in font-sans pb-12 min-w-0 max-w-full overflow-hidden">
      {/* Top Header & Quick Action Bar */}
      <div className="admin-card flex flex-col md:flex-row md:items-center justify-between gap-5 p-5 sm:p-6">
        <div className="max-w-2xl">
          <div className="flex items-center gap-2">
            <h1 className="text-2xl md:text-[32px] font-semibold text-fg tracking-tight leading-tight">
              Studio Overview
            </h1>
            <span className="admin-badge bg-emerald-500/10 text-emerald-700 border border-emerald-500/20">
              LIVE
            </span>
          </div>
          <p className="text-sm text-fg-3 mt-1.5 font-medium leading-6">
            {todayFormatted} Â· Today&apos;s classes, bookings, check-ins, and paid revenue at Corhaus.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap md:justify-end">
          <Link
            href="/admin/scanner"
            className="admin-button admin-button-secondary"
          >
            <svg className="w-4 h-4 text-green-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v1m6 11h2m-6 0h-2v4m0-11v3m0 0h.01M12 12h4.01M16 20h4M4 12h4m12 0h.01M5 8h2a1 1 0 001-1V5a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1zm12 0h2a1 1 0 001-1V5a1 1 0 00-1-1h-2a1 1 0 00-1 1v2a1 1 0 001 1zM5 20h2a1 1 0 001-1v-2a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1z" />
            </svg>
            <span>Scan QR</span>
          </Link>

          <Link
            href="/admin/members"
            className="admin-button admin-button-secondary"
          >
            <svg className="w-4 h-4 text-blue-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z" />
            </svg>
            <span>Members</span>
          </Link>

          <Link
            href="/admin/classes"
            className="admin-button admin-button-primary"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
            </svg>
            <span>New Class</span>
          </Link>
        </div>
      </div>

      {/* 4 Premium Metric KPI Cards — compact horizontal on mobile */}
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
        {/* Today's Classes */}
        <div className="admin-card admin-card-hover p-3 sm:p-5 flex flex-col sm:flex-col sm:justify-between items-stretch gap-2 sm:gap-3 group relative">
          <div className="flex sm:items-center sm:justify-between gap-2.5 w-full sm:w-auto min-w-0">
            <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-accent/10 text-accent flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
              <svg className="w-4 h-4 sm:w-5 sm:h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
            </div>
            <div className="min-w-0 flex-1">
              <span className="block text-[10px] sm:text-[11px] font-semibold text-fg-3 uppercase tracking-[0.08em] leading-tight truncate">
                <span className="sm:hidden">Classes</span>
                <span className="hidden sm:inline">Today&apos;s Classes</span>
              </span>
            </div>
          </div>
          <div className="flex sm:hidden items-center justify-between gap-2 pl-[42px]">
            {loading ? (
              <div className="h-5 w-10 bg-line/40 animate-pulse rounded" />
            ) : (
              <div className="text-xl font-bold text-fg leading-none min-w-0">{todaysClassesCount}</div>
            )}
            {!loading && <div className="text-[10px] font-bold text-accent leading-none shrink-0">View &rarr;</div>}
          </div>
          <div className="hidden sm:flex flex-col items-end sm:items-stretch sm:mt-4 shrink-0 sm:shrink text-right sm:text-left">
            {loading ? (
              <div className="hidden sm:block h-8 w-16 bg-line/40 animate-pulse rounded-md" />
            ) : (
              <div className="hidden sm:block text-[32px] font-semibold text-fg tracking-tight leading-none">
                {todaysClassesCount}
              </div>
            )}
            <div className="hidden sm:flex items-center justify-between mt-4 pt-3 border-t border-line/70">
              <span className="text-[11px] text-fg-4 font-medium">Scheduled Sessions</span>
              <Link href="/admin/classes" className="text-xs font-bold text-accent hover:underline flex items-center gap-1">
                View &rarr;
              </Link>
            </div>
          </div>
          <Link href="/admin/classes" className="absolute inset-0 sm:hidden" aria-label="View schedule" />
        </div>

        {/* Total Members */}
        <div className="admin-card admin-card-hover p-3 sm:p-5 flex flex-col sm:flex-col sm:justify-between items-stretch gap-2 sm:gap-3 group relative">
          <div className="flex sm:items-center sm:justify-between gap-2.5 w-full sm:w-auto min-w-0">
            <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-sky-500/10 text-sky-600 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
              <svg className="w-4 h-4 sm:w-5 sm:h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
              </svg>
            </div>
            <div className="min-w-0 flex-1">
              <span className="block text-[10px] sm:text-[11px] font-semibold text-fg-3 uppercase tracking-[0.08em] leading-tight truncate">
                <span className="sm:hidden">Members</span>
                <span className="hidden sm:inline">Approved Members</span>
              </span>
            </div>
          </div>
          <div className="flex sm:hidden items-center justify-between gap-2 pl-[42px]">
            {loading ? (
              <div className="h-5 w-10 bg-line/40 animate-pulse rounded" />
            ) : (
              <div className="text-xl font-bold text-fg leading-none min-w-0">{totalMembersCount}</div>
            )}
            {!loading && <div className="text-[10px] font-bold text-blue-500 leading-none shrink-0">Directory &rarr;</div>}
          </div>
          <div className="hidden sm:flex flex-col items-end sm:items-stretch sm:mt-4 shrink-0 sm:shrink text-right sm:text-left">
            {loading ? (
              <div className="hidden sm:block h-8 w-16 bg-line/40 animate-pulse rounded-md" />
            ) : (
              <div className="hidden sm:block text-[32px] font-semibold text-fg tracking-tight leading-none">
                {totalMembersCount}
              </div>
            )}
            <div className="hidden sm:flex items-center justify-between mt-4 pt-3 border-t border-line/70">
              <span className="text-[11px] text-fg-4 font-medium">Active Studio Roster</span>
              <Link href="/admin/members" className="text-xs font-bold text-blue-500 hover:underline flex items-center gap-1">
                Directory &rarr;
              </Link>
            </div>
          </div>
          <Link href="/admin/members" className="absolute inset-0 sm:hidden" aria-label="View members" />
        </div>

        {/* This Month's Revenue */}
        <div className="admin-card admin-card-hover p-3 sm:p-5 flex flex-col sm:flex-col sm:justify-between items-stretch gap-2 sm:gap-3 group relative">
          <div className="flex sm:items-center sm:justify-between gap-2.5 w-full sm:w-auto min-w-0">
            <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-gold/10 text-gold font-bold text-sm sm:text-base flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
              &#8377;
            </div>
            <div className="min-w-0 flex-1">
              <span className="block text-[10px] sm:text-[11px] font-semibold text-fg-3 uppercase tracking-[0.08em] leading-tight truncate">
                <span className="sm:hidden">Revenue</span>
                <span className="hidden sm:inline">Monthly Revenue</span>
              </span>
            </div>
          </div>
          <div className="flex sm:hidden items-center justify-between gap-2 pl-[42px]">
            {loading ? (
              <div className="h-5 w-14 bg-line/40 animate-pulse rounded" />
            ) : (
              <div className="text-xl font-bold text-fg leading-none min-w-0">&#8377;{todaysRevenue.toLocaleString("en-IN")}</div>
            )}
            {!loading && <div className="text-[10px] font-bold text-gold leading-none shrink-0">Invoices &rarr;</div>}
          </div>
          <div className="hidden sm:flex flex-col items-end sm:items-stretch sm:mt-4 shrink-0 sm:shrink text-right sm:text-left">
            {loading ? (
              <div className="hidden sm:block h-8 w-24 bg-line/40 animate-pulse rounded-md" />
            ) : (
              <div className="hidden sm:block text-[32px] font-semibold text-fg tracking-tight leading-none">
                &#8377;{todaysRevenue.toLocaleString("en-IN")}
              </div>
            )}
            <div className="hidden sm:flex items-center justify-between mt-4 pt-3 border-t border-line/70">
              <span className="text-[11px] text-fg-4 font-medium">Paid Invoices</span>
              <Link href="/admin/billing/invoices" className="text-xs font-bold text-gold hover:underline flex items-center gap-1">
                Invoices &rarr;
              </Link>
            </div>
          </div>
          <Link href="/admin/billing/invoices" className="absolute inset-0 sm:hidden" aria-label="View invoices" />
        </div>

        {/* Check-ins Today */}
        <div className="admin-card admin-card-hover p-3 sm:p-5 flex flex-col sm:flex-col sm:justify-between items-stretch gap-2 sm:gap-3 group relative">
          <div className="flex sm:items-center sm:justify-between gap-2.5 w-full sm:w-auto min-w-0">
            <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-emerald-500/10 text-emerald-600 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
              <svg className="w-4 h-4 sm:w-5 sm:h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
            <div className="min-w-0 flex-1">
              <span className="block text-[10px] sm:text-[11px] font-semibold text-fg-3 uppercase tracking-[0.08em] leading-tight truncate">
                <span className="sm:hidden">Check-ins</span>
                <span className="hidden sm:inline">Check-ins Today</span>
              </span>
            </div>
          </div>
          <div className="flex sm:hidden items-center justify-between gap-2 pl-[42px]">
            {loading ? (
              <div className="h-5 w-10 bg-line/40 animate-pulse rounded" />
            ) : (
              <div className="text-xl font-bold text-fg leading-none min-w-0">{checkInsTodayCount}</div>
            )}
            {!loading && <div className="text-[10px] font-bold text-emerald-600 leading-none shrink-0">Scanner &rarr;</div>}
          </div>
          <div className="hidden sm:flex flex-col items-end sm:items-stretch sm:mt-4 shrink-0 sm:shrink text-right sm:text-left">
            {loading ? (
              <div className="hidden sm:block h-8 w-16 bg-line/40 animate-pulse rounded-md" />
            ) : (
              <div className="hidden sm:block text-[32px] font-semibold text-fg tracking-tight leading-none">
                {checkInsTodayCount}
              </div>
            )}
            <div className="hidden sm:flex items-center justify-between mt-4 pt-3 border-t border-line/70">
              <span className="text-[11px] text-fg-4 font-medium">Scanned Attendances</span>
              <Link href="/admin/scanner" className="text-xs font-bold text-green-500 hover:underline flex items-center gap-1">
                Scanner &rarr;
              </Link>
            </div>
          </div>
          <Link href="/admin/scanner" className="absolute inset-0 sm:hidden" aria-label="Open scanner" />
        </div>
      </div>

      {/* Main Schedule & Roster Control Grid */}
      <div className="space-y-4">
        {/* Header & Filter Controls */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold text-fg tracking-tight">Today&apos;s Schedule</h2>
            <p className="text-sm text-fg-3 mt-0.5">Select a session to inspect bookings and check-ins.</p>
          </div>

          {classes.length > 0 && (
            <div className="relative w-full sm:w-64">
              <svg className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-fg-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by class or instructor..."
                className="admin-input w-full pl-9 pr-3 py-2 text-xs placeholder:text-fg-4 focus:border-accent"
              />
            </div>
          )}
        </div>

        {/* Loading Skeleton state */}
        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {[1, 2, 3].map((i) => (
              <div key={i} className="admin-card p-5 space-y-4 animate-pulse">
                <div className="flex justify-between">
                  <div className="h-5 w-32 bg-line/40 rounded-md" />
                  <div className="h-5 w-16 bg-line/40 rounded-md" />
                </div>
                <div className="h-4 w-24 bg-line/40 rounded-md" />
                <div className="h-2 w-full bg-line/40 rounded-full mt-4" />
              </div>
            ))}
          </div>
        ) : classes.length === 0 ? (
          <div className="admin-card p-10 sm:p-12 text-center space-y-4">
            <div className="w-14 h-14 rounded-2xl bg-accent/10 text-accent flex items-center justify-center mx-auto">
              <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
            </div>
            <div>
              <h3 className="text-base font-semibold text-fg">No classes scheduled for today</h3>
              <p className="text-sm text-fg-3 mt-1">Add a session to open booking slots for studio members.</p>
            </div>
            <Link
              href="/admin/classes"
              className="admin-button admin-button-primary"
            >
              <span>+</span> Create Today&apos;s First Class
            </Link>
          </div>
        ) : filteredClasses.length === 0 ? (
          <div className="admin-card p-8 text-center text-sm text-fg-3">
            No classes match &quot;{searchQuery}&quot;. Clear search to view all today&apos;s sessions.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredClasses.map((c) => {
              const bookedCount = bookingsCountMap[c.id] || 0;
              const isFull = bookedCount >= c.max_capacity;
              const fillPct = Math.min(100, Math.round((bookedCount / c.max_capacity) * 100));
              const isSelected = selectedClass === c.id;

              return (
                <div
                  key={c.id}
                  onClick={() => handleClassClick(c.id)}
                  className={`admin-card p-5 cursor-pointer transition-all ${
                    isSelected
                      ? "border-accent ring-2 ring-accent/20 shadow-sm scale-[1.005]"
                      : "hover:border-accent/35 hover:shadow-xs"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="font-semibold text-base text-fg tracking-tight leading-snug">{c.title}</h3>
                      <p className="text-xs text-fg-3 mt-0.5 font-medium">{c.instructor}</p>
                    </div>
                    <span
                      className={`admin-badge ${
                        isFull
                          ? "bg-red-500/10 text-red-500 border border-red-500/20"
                          : fillPct >= 80
                          ? "bg-amber-500/10 text-amber-500 border border-amber-500/20"
                          : "bg-green-500/10 text-green-500 border border-green-500/20"
                      }`}
                    >
                      {isFull ? "FULL" : `${c.max_capacity - bookedCount} left`}
                    </span>
                  </div>

                  {/* Capacity Progress Bar */}
                  <div className="mt-4 space-y-1.5">
                    <div className="flex justify-between text-[11px] font-medium text-fg-3">
                      <span>Capacity</span>
                      <span className="font-bold text-fg">{bookedCount} / {c.max_capacity}</span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-surface-2 overflow-hidden border border-line/40">
                      <div
                        className={`h-full rounded-full transition-all duration-500 ${
                          isFull ? "bg-red-500" : fillPct >= 80 ? "bg-amber-500" : "bg-accent"
                        }`}
                        style={{ width: `${fillPct}%` }}
                      />
                    </div>
                  </div>

                  <div className="mt-4 pt-3 border-t border-line/70 flex items-center justify-between text-xs text-fg">
                    <span className="text-fg-3 font-medium">
                      {formatDate(c.class_date)} @ {formatTime(c.class_time)}
                    </span>
                    <span className={`font-bold text-[11px] ${isSelected ? "text-accent" : "text-fg-4"}`}>
                      {isSelected ? "Selected \u2713" : "Tap to inspect"}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Selected Class Member Bookings & Attendance Roster Drawer/Panel */}
      {selectedClass && selectedClassData && (
        <div className="admin-card p-5 sm:p-6 space-y-5 animate-slide-up ring-1 ring-accent/15">
          {/* Header */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-line pb-4">
            <div>
              <div className="flex items-center gap-2">
                <span className="admin-badge bg-accent/10 text-accent border border-accent/20">
                  SESSION ROSTER
                </span>
                <h3 className="text-xl font-semibold text-fg tracking-tight">
                  {selectedClassData.title}
                </h3>
              </div>
              <p className="text-sm text-fg-3 mt-1">
                Instructor: <strong className="text-fg">{selectedClassData.instructor}</strong> · {formatDate(selectedClassData.class_date)} at {formatTime(selectedClassData.class_time)}
              </p>
            </div>

            <div className="flex items-center gap-3">
              <Link
                href="/admin/scanner"
                className="admin-button bg-emerald-500/10 text-emerald-700 border border-emerald-500/20 hover:bg-emerald-500/15"
              >
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v1m6 11h2m-6 0h-2v4m0-11v3m0 0h.01M12 12h4.01M16 20h4M4 12h4m12 0h.01M5 8h2a1 1 0 001-1V5a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1zm12 0h2a1 1 0 001-1V5a1 1 0 00-1-1h-2a1 1 0 00-1 1v2a1 1 0 001 1zM5 20h2a1 1 0 001-1v-2a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1z" />
                </svg>
                Launch QR Scanner
              </Link>
              <button
                onClick={() => setSelectedClass(null)}
                className="w-8 h-8 rounded-xl bg-surface hover:bg-hover text-fg-3 hover:text-fg border border-line flex items-center justify-center transition-colors text-sm font-bold"
              >
                ×
              </button>
            </div>
          </div>

          {/* Roster Controls: Tabs + Search */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 bg-surface-2 rounded-xl border border-line self-start overflow-x-auto">
              <button
                onClick={() => setRosterTab("bookings")}
                className={`px-4 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-all ${
                  rosterTab === "bookings"
                    ? "bg-accent text-white shadow-xs"
                    : "text-fg-3 hover:text-fg"
                }`}
              >
                Booked Roster ({bookings.length})
              </button>
              <button
                onClick={() => setRosterTab("attended")}
                className={`px-4 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-all ${
                  rosterTab === "attended"
                    ? "bg-green-600 text-white shadow-xs"
                    : "text-fg-3 hover:text-fg"
                }`}
              >
                Checked In ({attended.length})
              </button>
            </div>

            <div className="relative w-full sm:w-64">
              <input
                type="text"
                value={rosterSearch}
                onChange={(e) => setRosterSearch(e.target.value)}
                placeholder="Search roster..."
                className="admin-input w-full px-3 py-1.5 text-xs placeholder:text-fg-4 focus:border-accent"
              />
            </div>
          </div>

          {/* Tab Content */}
          {rosterTab === "bookings" ? (
            <div className="space-y-3">
              {bookingsLoading ? (
                <div className="py-8 text-center text-sm text-fg-4 animate-pulse">
                  Loading booked member roster...
                </div>
              ) : filteredBookings.length === 0 ? (
                <div className="py-10 text-center text-sm text-fg-4 bg-surface-2 rounded-2xl border border-line/60 space-y-1">
                  <p className="font-bold text-fg-3">No members match your roster search</p>
                  <p className="text-[11px] text-fg-4">Members who book this class will appear here automatically in real time.</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 max-h-80 overflow-y-auto pr-1">
                  {filteredBookings.map((b: any) => {
                    const memberName = b.approved_members?.full_name || b.profiles?.full_name || "Member";
                    const memberEmail = b.approved_members?.email || b.profiles?.email || "";
                    const initial = memberName ? memberName.charAt(0).toUpperCase() : "M";
                    const hasClassStarted = selectedClassData
                      ? isClassStarted(selectedClassData.class_date, selectedClassData.class_time)
                      : false;

                    return (
                      <div
                        key={b.id}
                        className="p-3.5 rounded-xl bg-surface-2 border border-line flex flex-col gap-2.5 text-xs hover:border-line-2 hover:bg-hover/35 transition-all"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-9 h-9 rounded-full bg-accent/20 text-accent font-bold flex items-center justify-center text-xs border border-accent/30 shrink-0">
                              {initial}
                            </div>
                            <div className="truncate">
                              <p className="font-bold text-fg truncate">{memberName}</p>
                              <p className="text-[11px] text-fg-3 truncate">{memberEmail || "No email"}</p>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {(b as any).is_trial && (
                              <span className="admin-badge bg-amber-500/15 text-amber-700 border border-amber-500/30">
                                Trial Member
                              </span>
                            )}
                            <span className="admin-badge bg-accent/10 text-accent border border-accent/20">
                              BOOKED
                            </span>
                          </div>
                        </div>

                        {/* Manual Attendance Override - only shown at or after class start time */}
                        {hasClassStarted && !(b as any).is_trial && (
                          <div className="pt-2 border-t border-line/60 flex items-center justify-between gap-2">
                            <span className="text-[11px] text-fg-3 font-medium">
                              Present but missed attendance?
                            </span>
                            <button
                              type="button"
                              disabled={markingAttendanceId === b.id}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleMarkAsAttended(b);
                              }}
                              className="admin-button px-3 py-1 text-xs font-semibold bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20 border border-emerald-500/30 transition-all rounded-lg disabled:opacity-50 whitespace-nowrap shadow-2xs"
                            >
                              {markingAttendanceId === b.id ? "Marking..." : "Mark as Attended"}
                            </button>
                          </div>
                        )}

                        {(b as any).is_trial && hasClassStarted && (
                          <div className="pt-2 border-t border-line/60 text-[11px] text-fg-3 font-medium">
                            Trial member — mark attendance from the Trial Members page.
                          </div>
                        )}

                        {actionNotice && actionNotice.id === b.id && (
                          <div className={`text-[11px] font-medium pt-1 ${actionNotice.success ? "text-emerald-600" : "text-red-500"}`}>
                            {actionNotice.text}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {attendanceLoading ? (
                <div className="py-8 text-center text-sm text-fg-4 animate-pulse">
                  Loading attendance check-ins...
                </div>
              ) : filteredAttended.length === 0 ? (
                <div className="py-10 text-center text-sm text-fg-4 bg-surface-2 rounded-2xl border border-line/60 space-y-1">
                  <p className="font-bold text-fg-3">No check-ins recorded yet</p>
                  <p className="text-[11px] text-fg-4">Members who scan their attendance QR code will show up here instantly.</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 max-h-80 overflow-y-auto pr-1">
                  {filteredAttended.map((a: any) => {
                    const memberName = a.approved_members?.full_name || a.profiles?.full_name || "Member";
                    const memberEmail = a.approved_members?.email || a.profiles?.email || "";
                    const initial = memberName ? memberName.charAt(0).toUpperCase() : "M";

                    return (
                      <div
                        key={a.id}
                        className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-between text-xs"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-9 h-9 rounded-full bg-emerald-500/20 text-emerald-600 font-bold flex items-center justify-center text-xs border border-emerald-500/30 shrink-0">
                            &#10003;
                          </div>
                          <div className="truncate">
                            <p className="font-bold text-fg truncate">{memberName}</p>
                            <p className="text-[11px] text-fg-3 truncate">{memberEmail || "No email"}</p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {(a as any).is_trial && (
                            <span className="admin-badge bg-amber-500/15 text-amber-700 border border-amber-500/30">
                              Trial Member
                            </span>
                          )}
                          <span className="admin-badge bg-emerald-500/20 text-emerald-700 border border-emerald-500/30">
                            ATTENDED
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
