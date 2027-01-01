"use client";

import { useEffect, useState, useCallback, useMemo, useTransition, useRef } from "react";
import { useActiveLocation } from "@/lib/useActiveLocation";
import { formatYmdLocal, generateRecurringDates } from "@/lib/businessDates";
import { useLockBody } from "@/lib/useLockBody";
import { createPortal } from "react-dom";
import { createClient } from "@/lib/supabase/client";
import Link from "next/link";
import { usePermissions } from "@/lib/usePermissions";
import { formatDate, formatTime } from "@/lib/date-utils";


function Modal({ children }: { children: React.ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  if (!mounted) return null;
  return createPortal(children, document.body);
}

// ─── TYPES ───────────────────────────────────────────────────────────────────

interface ClassType {
  id: string;
  name: string;
  category: string;
  description: string | null;
  difficulty: string;
  duration_minutes: number;
  max_capacity: number;
  trainer: string;
  location_room: string;
  allow_member_booking: boolean;
  booking_opens_before_hours: number;
  booking_closes_before_hours: number;
  waitlist_enabled: boolean;
  cancellation_window_hours: number;
  is_active: boolean;
}

interface ScheduledSession {
  id: string;
  class_type_id?: string | null;
  title: string;
  instructor: string;
  class_date: string;
  class_time: string;
  end_time?: string | null;
  buffer_minutes?: number | null;
  max_capacity: number;
  category: string;
  location_room: string;
  difficulty?: string | null;
  duration_minutes?: number | null;
  status: "scheduled" | "completed" | "cancelled";
  is_active: boolean;
  created_at: string;
}

interface BookingRecord {
  id: string;
  class_id: string;
  member_id: string;
  booking_status: "booked" | "confirmed" | "checked_in" | "completed" | "cancelled" | "no_show" | "waitlisted";
  attendance_status: "pending" | "present" | "no_show" | "late";
  purchased_plan_id: string | null;
  checked_in_at: string | null;
  created_at: string;
  classes?: ScheduledSession | null;
  approved_members?: {
    full_name: string;
    email: string;
    phone_number: string;
  } | null;
  member_purchased_plans?: {
    plan_name: string;
    category: string;
    sessions_remaining: number | null;
    status: string;
  } | null;
}

interface TrialRecord {
  id: string;
  full_name: string;
  phone_number: string | null;
  email: string | null;
  trial_date: string;
  trial_time: string;
  class_id: string | null;
  class_name: string | null;
  status: string;
  payment_status: string | null;
}

interface MemberOption {
  id: string;
  full_name: string;
  email: string;
  phone_number: string;
  plans: {
    id: string;
    plan_name: string;
    category: string;
    sessions_remaining: number | null;
    sessions_total: number | null;
    valid_until: string | null;
    status: string;
  }[];
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function parseAsIst(dateStr: string, timeStr: string): number {
  const iso = `${dateStr}T${timeStr}`;
  const d = new Date(iso);
  const browserOffset = -d.getTimezoneOffset() * 60 * 1000;
  return d.getTime() + (IST_OFFSET_MS - browserOffset);
}

function getTodayIstString(): string {
  const now = new Date();
  const istDate = new Date(now.getTime() + (IST_OFFSET_MS - (-now.getTimezoneOffset() * 60 * 1000)));
  return istDate.toISOString().split("T")[0];
}

const TIME_SLOTS = [
  "06:00", "07:00", "08:00", "09:00", "10:00", "11:00", "12:00", 
  "13:00", "14:00", "15:00", "16:00", "17:00", "18:00", "19:00", "20:00", "21:00"
];

export default function AdminClassesModulePage() {
  const { hasPerm } = usePermissions();
  const [activeTab, setActiveTab] = useState<"class_types" | "schedule" | "sessions" | "holidays">("schedule");
  const [calendarView, setCalendarView] = useState<"day" | "week" | "month">("week");
  const [weekOffset, setWeekOffset] = useState(0);
  const [mobileDayOffset, setMobileDayOffset] = useState(0);
  const [monthOffset, setMonthOffset] = useState(0);
  const [navDirection, setNavDirection] = useState<"next" | "prev" | "none">("none");
  
  // Realtime Supabase Data
  const [classTypes, setClassTypes] = useState<ClassType[]>([]);
  const [sessions, setSessions] = useState<ScheduledSession[]>([]);
  const [bookings, setBookings] = useState<BookingRecord[]>([]);
  const [membersList, setMembersList] = useState<MemberOption[]>([]);
  const [trials, setTrials] = useState<TrialRecord[]>([]);
  
  const [loading, setLoading] = useState(true);
  const isInitialLoadRef = useRef(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Modals state
  const [showCreateClassTypeModal, setShowCreateClassTypeModal] = useState(false);
  const [editingClassType, setEditingClassType] = useState<ClassType | null>(null);

  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [editingSession, setEditingSession] = useState<ScheduledSession | null>(null);

  const [showAssignMemberModal, setShowAssignMemberModal] = useState(false);
  const [targetSessionForAssign, setTargetSessionForAssign] = useState<ScheduledSession | null>(null);
  const [selectedAssignMemberId, setSelectedAssignMemberId] = useState("");

  // Session Detail Modal State
  const [showSessionDetailModal, setShowSessionDetailModal] = useState(false);
  const [selectedSessionForDetail, setSelectedSessionForDetail] = useState<ScheduledSession | null>(null);

  // Lock background scroll while any dialog is open
  useLockBody(
    showCreateClassTypeModal ||
      !!editingClassType ||
      showScheduleModal ||
      !!editingSession ||
      showAssignMemberModal ||
      showSessionDetailModal
  );

  // Class Type Form state
  const [ctName, setCtName] = useState("");
  const [ctCategory, setCtCategory] = useState("Reformer Pilates");
  const [ctDescription, setCtDescription] = useState("");
  const [ctDifficulty, setCtDifficulty] = useState("All Levels");
  const [ctDuration, setCtDuration] = useState(60);
  const [ctCapacity, setCtCapacity] = useState(10);
  const [ctTrainer, setCtTrainer] = useState("Rahul Sharma");
  const [ctRoom, setCtRoom] = useState("Studio Room A");
  const [ctAllowBooking, setCtAllowBooking] = useState(true);
  const [ctWaitlistEnabled, setCtWaitlistEnabled] = useState(true);
  const [ctOpensHours, setCtOpensHours] = useState(168);
  const [ctClosesHours, setCtClosesHours] = useState(2);
  const [ctCancelWindow, setCtCancelWindow] = useState(4);

  // Schedule Session Form state
  const [sessClassTypeId, setSessClassTypeId] = useState("");
  const [sessTitle, setSessTitle] = useState("");
  const [sessTrainer, setSessTrainer] = useState("Rahul Sharma");
  const [sessDate, setSessDate] = useState(getTodayIstString());
  const [sessTime, setSessTime] = useState("09:00");
  const [sessDuration, setSessDuration] = useState(60);
  const [sessBuffer, setSessBuffer] = useState(15);
  const [sessCapacity, setSessCapacity] = useState(10);
  const [sessRoom, setSessRoom] = useState("Studio Room A");
  const [isRecurring, setIsRecurring] = useState(false);
  // NEW: day-of-week toggles (0=Sun,1=Mon,...,6=Sat) + number of weeks
  const [recurringDays, setRecurringDays] = useState<number[]>([]);
  const [recurringWeeks, setRecurringWeeks] = useState(4);
  // Sessions tab date filter (default today)
  const [selectedSessionDate, setSelectedSessionDate] = useState(getTodayIstString());

  const supabase = createClient();
  const [isPending, startTransition] = useTransition();
  // Active branch (server-verified): direct-query fallbacks filter to it.
  const { activeLocationId } = useActiveLocation();

  // Helper: toggle a day in recurringDays
  const toggleRecurringDay = (day: number) => {
    setRecurringDays(prev =>
      prev.includes(day) ? prev.filter(d => d !== day) : [...prev, day]
    );
  };

  // Prevent background scroll when any modal is open
  const isAnyModalOpen = showCreateClassTypeModal || showScheduleModal || showAssignMemberModal || showSessionDetailModal;
  useEffect(() => {
    if (isAnyModalOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "unset";
    }
    return () => { document.body.style.overflow = "unset"; };
  }, [isAnyModalOpen]);

  // ─── GOOGLE CALENDAR WEEK DAYS COMPUTATION ─────────────────────────────────
  const currentWeekDays = useMemo(() => {
    const today = new Date();
    today.setDate(today.getDate() + weekOffset * 7);
    const day = today.getDay();
    const diff = today.getDate() - day + (day === 0 ? -6 : 1); // Monday start
    const monday = new Date(today.setDate(diff));

    const days = [];
    const todayIso = getTodayIstString();

    for (let i = 0; i < 7; i++) {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      const isoDate = formatYmdLocal(d);
      const dayName = d.toLocaleDateString("en-US", { weekday: "short" });
      const dayNum = d.getDate();
      const isToday = isoDate === todayIso;
      days.push({ isoDate, dayName, dayNum, isToday, fullDate: d });
    }
    return days;
  }, [weekOffset]);

  const weekHeaderDateRange = useMemo(() => {
    if (currentWeekDays.length === 0) return "";
    const start = formatDate(currentWeekDays[0].isoDate);
    const end = formatDate(currentWeekDays[6].isoDate);
    return `${start} – ${end}`;
  }, [currentWeekDays]);

  // Board model: sessions grouped by class title (e.g. Morning / Evening
  // Reformer), each group listing its start times as rows. Titles and times
  // come from the viewed week only, so one-off sessions elsewhere in the
  // loaded window don't add stray rows; groups order by earliest start.
  const boardGroups = useMemo(() => {
    const weekStart = currentWeekDays[0]?.isoDate || "";
    const weekEnd = currentWeekDays[6]?.isoDate || "";
    const inWeek = sessions.filter((s) => s.class_date >= weekStart && s.class_date <= weekEnd);
    const titlesInWeek = [...new Set(inWeek.map((s) => s.title))];
    const groups = titlesInWeek
      .map((title) => {
        const times = [...new Set(
          inWeek.filter((s) => s.title === title).map((s) => String(s.class_time || "").slice(0, 5))
        )].filter(Boolean).sort();
        return { title, times };
      })
      .filter((g) => g.times.length > 0);
    groups.sort((a, b) => a.times[0].localeCompare(b.times[0]) || a.title.localeCompare(b.title));
    return groups;
  }, [sessions, currentWeekDays]);

  // End label for a board row's time range (from any loaded session of the
  // same title+start; falls back to a 60-minute duration).
  const slotEndLabel = (title: string, start: string) => {
    const rep = sessions.find((s) => s.title === title && String(s.class_time).slice(0, 5) === start);
    if (rep?.end_time) return formatTime(rep.end_time);
    const [h, m] = start.split(":").map(Number);
    const end = (h * 60 + (m || 0) + (rep?.duration_minutes || 60)) % 1440;
    return formatTime(`${String(Math.floor(end / 60)).padStart(2, "0")}:${String(end % 60).padStart(2, "0")}`);
  };

  // Slide animation for ←/→ navigation: remount key changes per position,
  // direction picks slide-from-right (next) or slide-from-left (prev).
  const boardAnimKey = `${calendarView}|${weekOffset}|${monthOffset}|${mobileDayOffset}`;
  const boardAnimClass =
    navDirection === "next" ? "board-slide-next" : navDirection === "prev" ? "board-slide-prev" : "";

  // ─── MOBILE DAY VIEW: single-day focus derived from week grid ─────────────
  const mobileSelectedDay = useMemo(() => {
    const days = currentWeekDays;
    if (days.length === 0) return null;
    const idx = Math.min(Math.max(mobileDayOffset, 0), 6);
    return days[idx];
  }, [currentWeekDays, mobileDayOffset]);

  const mobileDayLabel = useMemo(() => {
    if (!mobileSelectedDay) return "";
    return `${mobileSelectedDay.dayName} ${formatDate(mobileSelectedDay.isoDate)}`;
  }, [mobileSelectedDay]);

  // ─── MONTH VIEW GRID ───────────────────────────────────────────────────────
  const monthGridDays = useMemo(() => {
    const base = new Date();
    base.setDate(1);
    base.setMonth(base.getMonth() + monthOffset);
    const year = base.getFullYear();
    const month = base.getMonth();
    const firstOfMonth = new Date(year, month, 1);
    // Monday-start week grid
    const startOffset = (firstOfMonth.getDay() + 6) % 7;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const todayIso = getTodayIstString();

    const cells: { isoDate: string; dayNum: number; inMonth: boolean; isToday: boolean }[] = [];
    for (let i = 0; i < startOffset; i++) cells.push({ isoDate: "", dayNum: 0, inMonth: false, isToday: false });
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${year}-${String(month + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      cells.push({ isoDate: iso, dayNum: d, inMonth: true, isToday: iso === todayIso });
    }
    while (cells.length % 7 !== 0) cells.push({ isoDate: "", dayNum: 0, inMonth: false, isToday: false });
    return { cells, label: formatDate(`${year}-${String(month + 1).padStart(2, "0")}-01`) };
  }, [monthOffset]);

  const monthSessionCountMap = useMemo(() => {
    const map: Record<string, number> = {};
    for (const s of sessions) {
      if (s.status === "cancelled") continue;
      map[s.class_date] = (map[s.class_date] || 0) + 1;
    }
    return map;
  }, [sessions]);

  // ─── LOAD DATA FROM SUPABASE ───────────────────────────────────────────────
  const fetchAllData = useCallback(async (silent = false) => {
    try {
      // Only show loading spinner on the very first load
      if (!silent && isInitialLoadRef.current) {
        setLoading(true);
      }

      // Try service-role API first (consistent, bypasses RLS)
      let ctData: any[] | null = null;
      let sessData: any[] | null = null;
      let memData: any[] | null = null;
      let plansData: any[] | null = null;
      let profilesList: any[] | null = null;
      let apiSucceeded = false;
      let bookingsViaApi: any[] | null = null;
      let trialsData: any[] | null = null;
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const headers: Record<string, string> = {};
        if (session?.access_token) headers["Authorization"] = `Bearer ${session.access_token}`;
        // Classes/data and bookings are independent — fetch concurrently.
        const [apiRes, bkRes] = await Promise.all([
          fetch("/api/admin/classes/data", { headers, cache: "no-store" }),
          fetch("/api/admin/bookings?window=1", { headers, cache: "no-store" }),
        ]);
        if (apiRes.ok) {
          const json = await apiRes.json();
          ctData = json.classTypes;
          sessData = json.sessions;
          memData = json.members;
          plansData = json.plans;
          profilesList = json.profiles;
          if (Array.isArray(json.trials)) trialsData = json.trials;
          apiSucceeded = true;
        }
        if (bkRes.ok) {
          const bkJson = await bkRes.json();
          if (Array.isArray(bkJson.bookings)) bookingsViaApi = bkJson.bookings;
        }
      } catch {}

      if (!apiSucceeded) {
        const loc = activeLocationId;
        const ctRes = await supabase.from("class_types").select("*").order("name");
        let sessQ = supabase.from("classes").select("*").order("class_date", { ascending: true }).order("class_time", { ascending: true });
        if (loc) sessQ = sessQ.eq("location_id", loc);
        const sessRes = await sessQ;
        let memQ = supabase.from("approved_members").select("id, full_name, email, phone_number").order("full_name");
        if (loc) memQ = memQ.eq("location_id", loc);
        const memRes = await memQ;
        let plansQ = supabase.from("member_purchased_plans").select("id, approved_member_id, plan_name, category, sessions_remaining, sessions_total, valid_until, status");
        if (loc) plansQ = plansQ.eq("location_id", loc);
        const plansRes = await plansQ;
        const profRes = await supabase.from("profiles").select("id, email");
        ctData = ctRes.data;
        sessData = sessRes.data;
        memData = memRes.data;
        plansData = plansRes.data;
        profilesList = profRes.data;
        try {
          const winFrom = new Date(Date.now() - 30 * 86400000).toISOString().split("T")[0];
          const winTo = new Date(Date.now() + 90 * 86400000).toISOString().split("T")[0];
          let trQ = supabase.from("trial_members").select("id,full_name,phone_number,email,trial_date,trial_time,class_id,class_name,status,payment_status").gte("trial_date", winFrom).lte("trial_date", winTo).in("status", ["Scheduled", "Attended"]);
          if (loc) trQ = trQ.eq("location_id", loc);
          const trRes = await trQ;
          if (!trRes.error) trialsData = trRes.data;
        } catch {}
      }

      // Build member lookup maps (used in both API-path and fallback-path)
      const memberById: Record<string, any> = {};
      const memberByEmail: Record<string, any> = {};
      (memData || []).forEach((m: any) => {
        memberById[m.id] = m;
        if (m.email) memberByEmail[m.email.toLowerCase()] = m;
      });
      const profileEmailById: Record<string, string> = {};
      (profilesList || []).forEach((p: any) => {
        if (p.email) profileEmailById[p.id] = p.email.toLowerCase();
      });

      const enrichMember = (b: any) => {
        let member = memberById[b.member_id] || null;
        if (!member) {
          const email = profileEmailById[b.member_id];
          if (email) member = memberByEmail[email] || null;
        }
        return { ...b, approved_members: member };
      };

      // Bookings already fetched in parallel above; direct-query fallback only if that failed
      let enrichedBookings: any[] = bookingsViaApi || [];
      if (!bookingsViaApi) {
        try {
          const loc2 = activeLocationId;
          let bkQ = supabase.from("bookings").select("*").order("created_at", { ascending: false });
          if (loc2) bkQ = bkQ.eq("location_id", loc2);
          let clsQ = supabase.from("classes").select("*");
          if (loc2) clsQ = clsQ.eq("location_id", loc2);
          const [bkRes2, clsRes2] = await Promise.all([bkQ, clsQ]);
          const clsMap: Record<string, any> = {};
          (clsRes2.data || []).forEach((c: any) => { clsMap[c.id] = c; });
          enrichedBookings = (bkRes2.data || []).map((b: any) => enrichMember({ ...b, classes: clsMap[b.class_id] || null }));
        } catch (bkErr) {
          console.error("[Admin] Bookings fallback failed:", bkErr);
        }
      }

      const membersWithPlans = (memData || []).map((m: any) => {
        const userPlans = (plansData || []).filter((p: any) => p.approved_member_id === m.id);
        return { ...m, plans: userPlans };
      });

      startTransition(() => {
        if (ctData) setClassTypes(ctData as ClassType[]);
        if (sessData) setSessions(sessData as ScheduledSession[]);
        setBookings(enrichedBookings as BookingRecord[]);
        if (trialsData) setTrials(trialsData as TrialRecord[]);
        setMembersList(membersWithPlans as any[]);
        if (isInitialLoadRef.current) {
          setLoading(false);
          isInitialLoadRef.current = false;
        }
      });
    } catch (err) {
      console.error("Error fetching studio classes data:", err);
      if (isInitialLoadRef.current) setLoading(false);
    }
  }, [supabase, activeLocationId]);

  useEffect(() => {
    fetchAllData();
  }, [fetchAllData]);

  useEffect(() => {
    // Debounced: bursts of booking changes coalesce into one reload.
    let reloadTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleReload = () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => fetchAllData(true), 2500);
    };
    const channel = supabase
      .channel("studio-classes-realtime")
      .on("postgres_changes", { event: "*", schema: "public", table: "classes" }, () => scheduleReload())
      .on("postgres_changes", { event: "*", schema: "public", table: "bookings" }, () => scheduleReload())
      .on("postgres_changes", { event: "*", schema: "public", table: "class_types" }, () => scheduleReload())
      .on("postgres_changes", { event: "*", schema: "public", table: "trial_members" }, () => scheduleReload())
      .subscribe();

    return () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      supabase.removeChannel(channel);
    };
  }, [supabase, fetchAllData]);

  // 60-second polling as safety net in case Realtime misses an event
  // (was 5s: every open classes page hammered the DB constantly)
  useEffect(() => {
    const interval = setInterval(() => fetchAllData(true), 60000);
    return () => clearInterval(interval);
  }, [fetchAllData]);

  // ─── KPI METRICS ───────────────────────────────────────────────────────────
  const kpiMetrics = useMemo(() => {
    const activeClassTypes = classTypes.filter((c) => c.is_active).length || classTypes.length;
    const todayStr = getTodayIstString();
    const todaySessionsCount = sessions.filter((s) => s.class_date === todayStr && s.status !== "cancelled").length;
    const totalActiveBookings = bookings.filter((b) => b.booking_status !== "cancelled").length;
    
    const checkedInCount = bookings.filter((b) => b.booking_status === "checked_in" || b.attendance_status === "present").length;
    const avgAttendancePercent = totalActiveBookings > 0 ? Math.round((checkedInCount / totalActiveBookings) * 100) : 0;

    return {
      activeClassTypes,
      todaySessionsCount,
      totalActiveBookings,
      avgAttendancePercent,
    };
  }, [classTypes, sessions, bookings]);

  // ─── TRIAL MEMBERS PER SESSION ────────────────────────────────────────────
  // Trial bookings have no `bookings` row (prospects aren't members yet), so
  // trials are matched onto sessions here: by class_id when set, else by
  // date+time slot (first matching session). A trial whose person already has
  // a real booking for the same session is not double-counted.
  const visibleTrialsBySession = useMemo(() => {
    const map: Record<string, TrialRecord[]> = {};
    const sessionIds = new Set(sessions.map((s) => s.id));
    const firstBySlot: Record<string, string> = {};
    sessions.forEach((s) => {
      const k = `${s.class_date}|${String(s.class_time).slice(0, 5)}`;
      if (!firstBySlot[k]) firstBySlot[k] = s.id;
    });
    const bookedEmails: Record<string, Set<string>> = {};
    const bookedPhones: Record<string, Set<string>> = {};
    bookings.forEach((b) => {
      if (b.booking_status === "cancelled" || b.booking_status === "waitlisted") return;
      const cId = b.class_id || b.classes?.id;
      if (!cId) return;
      const email = (b.approved_members?.email || "").toLowerCase();
      const phone = (b.approved_members?.phone_number || "").replace(/\D/g, "");
      if (email) (bookedEmails[cId] ||= new Set()).add(email);
      if (phone) (bookedPhones[cId] ||= new Set()).add(phone);
    });
    trials.forEach((t) => {
      let sid: string | undefined;
      if (t.class_id && sessionIds.has(t.class_id)) sid = t.class_id;
      else sid = firstBySlot[`${t.trial_date}|${String(t.trial_time || "").slice(0, 5)}`];
      if (!sid) return;
      const email = (t.email || "").toLowerCase();
      const phone = (t.phone_number || "").replace(/\D/g, "");
      if (email && bookedEmails[sid]?.has(email)) return;
      if (phone && bookedPhones[sid]?.has(phone)) return;
      (map[sid] ||= []).push(t);
    });
    return map;
  }, [sessions, bookings, trials]);

  const trialCountForSession = (sessionId: string) => visibleTrialsBySession[sessionId]?.length || 0;

  // ─── BOOKING COUNTS MAP PER SESSION (bookings + visible trials) ──────────
  const sessionBookingCountMap = useMemo(() => {
    const map: Record<string, number> = {};
    bookings.forEach((b) => {
      if (b.booking_status !== "cancelled" && b.booking_status !== "waitlisted") {
        const cId = b.class_id || b.classes?.id;
        if (cId) map[cId] = (map[cId] || 0) + 1;
      }
    });
    Object.entries(visibleTrialsBySession).forEach(([sid, list]) => {
      map[sid] = (map[sid] || 0) + list.length;
    });
    return map;
  }, [bookings, visibleTrialsBySession]);

  // ─── HANDLERS ──────────────────────────────────────────────────────────────
  const handleOpenCreateClassType = () => {
    setEditingClassType(null);
    setCtName("");
    setCtCategory("Reformer Pilates");
    setCtDescription("");
    setCtDifficulty("All Levels");
    setCtDuration(60);
    setCtCapacity(10);
    setCtTrainer("Rahul Sharma");
    setCtRoom("Studio Room A");
    setCtAllowBooking(true);
    setCtWaitlistEnabled(true);
    setCtOpensHours(168);
    setCtClosesHours(2);
    setCtCancelWindow(4);
    setShowCreateClassTypeModal(true);
  };

  const handleOpenEditClassType = (ct: ClassType) => {
    setEditingClassType(ct);
    setCtName(ct.name);
    setCtCategory(ct.category);
    setCtDescription(ct.description || "");
    setCtDifficulty(ct.difficulty);
    setCtDuration(ct.duration_minutes);
    setCtCapacity(ct.max_capacity);
    setCtTrainer(ct.trainer);
    setCtRoom(ct.location_room);
    setCtAllowBooking(ct.allow_member_booking);
    setCtWaitlistEnabled(ct.waitlist_enabled);
    setCtOpensHours(ct.booking_opens_before_hours);
    setCtClosesHours(ct.booking_closes_before_hours);
    setCtCancelWindow(ct.cancellation_window_hours);
    setShowCreateClassTypeModal(true);
  };

  const handleDeleteClassType = async (ct: ClassType) => {
    if (!confirm(`Delete template "${ct.name}"? This cannot be undone.`)) return;
    setActionLoading(true);
    setActionError(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const headers: Record<string, string> = {};
      if (session?.access_token) headers["Authorization"] = `Bearer ${session.access_token}`;
      const params = new URLSearchParams();
      const ctId = (ct as unknown as { id?: string }).id;
      if (ctId) params.set("id", ctId);
      params.set("name", ct.name);
      const res = await fetch(`/api/admin/class-types?${params.toString()}`, { method: "DELETE", headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to delete");
      setActionSuccess(`Template "${ct.name}" deleted.`);
      fetchAllData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to delete";
      setActionError("Failed to delete template: " + msg);
    } finally {
      setActionLoading(false);
    }
  };

  const handleSaveClassType = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ctName.trim() || !ctTrainer.trim() || ctCapacity <= 0 || ctDuration <= 0) {
      setActionError("Please complete all required fields with valid numbers.");
      return;
    }

    setActionLoading(true);
    setActionError(null);

    const payload: Record<string, unknown> = {
      name: ctName.trim(),
      category: ctCategory,
      description: ctDescription.trim() || null,
      difficulty: ctDifficulty,
      duration_minutes: ctDuration,
      max_capacity: ctCapacity,
      trainer: ctTrainer.trim(),
      location_room: ctRoom,
      allow_member_booking: ctAllowBooking,
      booking_opens_before_hours: ctOpensHours,
      booking_closes_before_hours: ctClosesHours,
      waitlist_enabled: ctWaitlistEnabled,
      cancellation_window_hours: ctCancelWindow,
      is_active: true,
    };

    try {
      const { data: { session } } = await supabase.auth.getSession();
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (session?.access_token) headers["Authorization"] = `Bearer ${session.access_token}`;

      let res: Response;
      if (editingClassType) {
        const editId = (editingClassType as unknown as { id?: string })?.id;
        const editName = (editingClassType as unknown as { name: string }).name;
        res = await fetch("/api/admin/class-types", {
          method: "PUT",
          headers,
          body: JSON.stringify({ id: editId, name: editName, payload }),
        });
      } else {
        res = await fetch("/api/admin/class-types", {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
        });
      }

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Request failed (${res.status})`);
      }
      if (data.fallback) {
        console.warn("[class_types] Saved with minimal columns (full schema not yet migrated). Apply 042_fix_class_types_schema.sql to restore full fields.");
      }
      setActionSuccess(editingClassType ? "Class type updated successfully!" : "Class type created successfully!");
      setShowCreateClassTypeModal(false);
      fetchAllData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to save class type";
      setActionError("Failed to save class type: " + msg);
    } finally {
      setActionLoading(false);
    }
  };

  const handleSelectClassTypeForSession = (ctId: string) => {
    setSessClassTypeId(ctId);
    const ct = classTypes.find((c) => c.id === ctId);
    if (ct) {
      setSessTitle(ct.name);
      setSessTrainer(ct.trainer);
      setSessDuration(ct.duration_minutes);
      setSessCapacity(ct.max_capacity);
      setSessRoom(ct.location_room);
    }
  };

  const handleSaveScheduledSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessTitle.trim() || !sessTrainer.trim() || !sessDate || !sessTime) {
      setActionError("Session Title, Trainer, Date, and Time are required.");
      return;
    }

    setActionLoading(true);
    setActionError(null);

    const [h, m] = sessTime.split(":").map(Number);
    const endMinutes = h * 60 + m + sessDuration;
    const endH = Math.floor(endMinutes / 60) % 24;
    const endM = endMinutes % 60;
    const endTimeStr = `${String(endH).padStart(2, "0")}:${String(endM).padStart(2, "0")}`;

    const basePayload = {
      class_type_id: sessClassTypeId || null,
      title: sessTitle.trim(),
      instructor: sessTrainer.trim(),
      class_time: sessTime,
      end_time: endTimeStr,
      buffer_minutes: sessBuffer,
      max_capacity: sessCapacity,
      category: classTypes.find((c) => c.id === sessClassTypeId)?.category || "Reformer Pilates",
      location_room: sessRoom,
      duration_minutes: sessDuration,
      status: "scheduled",
      is_active: true,
    };

    const sessionInserts: any[] = [];

    if (isRecurring && recurringDays.length > 0) {
      // Generate sessions: for each selected day-of-week, first occurrence >= sessDate,
      // then repeat for recurringWeeks consecutive weeks. IST-safe calendar math
      // (toISOString() would shift every date back one day in UTC+ timezones).
      for (const classDate of generateRecurringDates(sessDate, recurringDays, recurringWeeks)) {
        sessionInserts.push({ ...basePayload, class_date: classDate });
      }
    } else {
      sessionInserts.push({ ...basePayload, class_date: sessDate });
    }

    if (editingSession) {
      try {
        const res = await fetch("/api/admin/classes/schedule", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: editingSession.id,
            class_type_id: sessClassTypeId || null,
            title: sessTitle.trim(),
            instructor: sessTrainer.trim(),
            class_date: sessDate,
            class_time: sessTime,
            end_time: endTimeStr,
            buffer_minutes: sessBuffer,
            max_capacity: sessCapacity,
            category: classTypes.find((c) => c.id === sessClassTypeId)?.category || "Reformer Pilates",
            location_room: sessRoom,
            duration_minutes: sessDuration,
          }),
        });
        const data = await res.json();
        setActionLoading(false);
        if (!res.ok || data.error) {
          setActionError("Failed to update session: " + (data.error || "Unknown error"));
        } else {
          setActionSuccess("Session updated successfully!");
          setShowScheduleModal(false);
          setEditingSession(null);
          fetchAllData();
        }
      } catch (err: any) {
        setActionLoading(false);
        setActionError("Failed to update session: " + (err.message || "Network error"));
      }
      return;
    }

    try {
      const res = await fetch("/api/admin/classes/schedule", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessions: sessionInserts }),
      });
      const data = await res.json();

      setActionLoading(false);
      if (!res.ok || data.error) {
        setActionError("Failed to schedule session: " + (data.error || "Unknown error"));
      } else {
        setActionSuccess(`Successfully scheduled ${data.count ?? sessionInserts.length} session(s)!${data.skipped ? ` (${data.skipped} already existed and were skipped)` : ""}`);
        setShowScheduleModal(false);
        fetchAllData();
      }
    } catch (err: any) {
      setActionLoading(false);
      setActionError("Failed to schedule session: " + (err.message || "Network error"));
    }
  };

  const handleOpenSessionDetail = (sess: ScheduledSession) => {
    setSelectedSessionForDetail(sess);
    setShowSessionDetailModal(true);
  };

  const handleOpenEditSession = (sess: ScheduledSession) => {
    setEditingSession(sess);
    setSessClassTypeId(sess.class_type_id || "");
    setSessTitle(sess.title);
    setSessTrainer(sess.instructor);
    setSessDate(sess.class_date);
    setSessTime(sess.class_time ? sess.class_time.substring(0, 5) : "09:00");
    setSessDuration(sess.duration_minutes || 60);
    setSessBuffer(sess.buffer_minutes || 15);
    setSessCapacity(sess.max_capacity);
    setSessRoom(sess.location_room);
    setIsRecurring(false);
    setShowScheduleModal(true);
    setShowSessionDetailModal(false);
  };

  const handleDeleteSession = async (sessionId: string) => {
    if (!confirm("Are you sure you want to permanently DELETE this session? This will also delete any bookings for this session.")) return;
    setActionLoading(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/admin/classes/schedule?id=${encodeURIComponent(sessionId)}`, {
        method: "DELETE",
      });
      const data = await res.json();
      setActionLoading(false);
      if (!res.ok || data.error) {
        setActionError("Failed to delete session: " + (data.error || "Unknown error"));
      } else {
        setActionSuccess("Session deleted successfully!");
        setShowSessionDetailModal(false);
        fetchAllData();
      }
    } catch (err: any) {
      setActionLoading(false);
      setActionError("Failed to delete session: " + (err.message || "Unknown error"));
    }
  };

  const handleCancelSession = async (sessionId: string) => {
    if (!confirm("Cancel this class session? Cancelled sessions remain on record.")) return;
    setActionLoading(true);
    try {
      const res = await fetch("/api/admin/classes/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, action: "cancel" }),
      });
      const data = await res.json();
      setActionLoading(false);
      if (!res.ok || data.error) {
        setActionError("Failed to cancel session: " + (data.error || "Unknown error"));
      } else {
        // If we cancelled from detail modal, close/update it
        if (selectedSessionForDetail && selectedSessionForDetail.id === sessionId) {
          setShowSessionDetailModal(false);
        }
        fetchAllData();
      }
    } catch (err: any) {
      setActionLoading(false);
      setActionError("Failed to cancel session: " + (err.message || "Network error"));
    }
  };

  const handleOpenAssignMember = (sess: ScheduledSession) => {
    setTargetSessionForAssign(sess);
    setSelectedAssignMemberId("");
    setShowAssignMemberModal(true);
  };

  const handleConfirmMemberAssignment = async () => {
    if (!targetSessionForAssign || !selectedAssignMemberId) return;

    setActionLoading(true);
    setActionError(null);

    try {
      const res = await fetch("/api/admin/classes/assign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          memberId: selectedAssignMemberId,
          classId: targetSessionForAssign.id,
        }),
      });
      const data = await res.json();
      setActionLoading(false);

      if (!res.ok || data.error) {
        setActionError("Booking Failed: " + (data.error || "Unknown error"));
      } else {
        setActionSuccess(data.message || "Member assigned successfully!");
        setShowAssignMemberModal(false);
        fetchAllData();
      }
    } catch (err: any) {
      setActionLoading(false);
      setActionError("Booking Failed: " + (err.message || "Network error"));
    }
  };

  const handleUpdateBookingStatus = async (bookingId: string, status: string) => {
    setActionLoading(true);
    if (status === "cancelled") {
      const { error } = await supabase.rpc("cancel_member_class_booking", { p_booking_id: bookingId });
      if (error) setActionError("Failed to cancel booking: " + error.message);
    } else {
      const updateData: any = { booking_status: status };
      if (status === "checked_in" || status === "attended") {
        updateData.checked_in_at = new Date().toISOString();
        updateData.attendance_status = "present";

        // Sync with attendance table
        const { data: bkRecord } = await supabase.from("bookings").select("class_id, member_id").eq("id", bookingId).maybeSingle();
        if (bkRecord) {
          await supabase.from("attendance").insert({
            booking_id: bookingId,
            class_id: bkRecord.class_id,
            member_id: bkRecord.member_id,
            attendance_token: crypto.randomUUID(),
            attendance_status: "attended",
            scanned_at: new Date().toISOString(),
          });
        }
      }
      const { error } = await supabase.from("bookings").update(updateData).eq("id", bookingId);
      if (error) setActionError("Failed to update status: " + error.message);
    }
    setActionLoading(false);
    fetchAllData();
  };

  const handleUpdateAttendance = async (bookingId: string, attendanceStatus: string) => {
    setActionLoading(true);
    const updateObj: any = { attendance_status: attendanceStatus };
    if (attendanceStatus === "present" || attendanceStatus === "attended") {
      updateObj.booking_status = "checked_in";
      updateObj.checked_in_at = new Date().toISOString();

      const { data: bkRecord } = await supabase.from("bookings").select("class_id, member_id").eq("id", bookingId).maybeSingle();
      if (bkRecord) {
        await supabase.from("attendance").insert({
          booking_id: bookingId,
          class_id: bkRecord.class_id,
          member_id: bkRecord.member_id,
          attendance_token: crypto.randomUUID(),
          attendance_status: "attended",
          scanned_at: new Date().toISOString(),
        });
      }
    } else if (attendanceStatus === "no_show") {
      updateObj.booking_status = "no_show";
    }
    const { error } = await supabase.from("bookings").update(updateObj).eq("id", bookingId);
    setActionLoading(false);
    if (error) setActionError("Failed to update attendance: " + error.message);
    else fetchAllData();
  };

  return (
    <div className="space-y-3 animate-fade-in font-sans pb-4 min-w-0 max-w-full overflow-hidden">
      {/* Top Banner Header */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 min-w-0 overflow-hidden">
        <div className="min-w-0">
          <h1 className="text-lg sm:text-xl lg:text-2xl font-extrabold text-fg tracking-tight break-words leading-tight">
            Classes &amp; Studio <span className="text-accent">Management</span>
          </h1>
          <p className="text-[11px] text-fg-3 mt-0.5 font-medium break-words">
            Manage class types, calendar schedule board, session bookings, and studio check-ins
          </p>
        </div>
        {hasPerm("classes.create") && (
          <div className="flex items-center gap-3 shrink-0">
            <button
              onClick={() => {
                setSessClassTypeId("");
                setSessTitle("");
                setShowScheduleModal(true);
              }}
              className="px-4 py-2 rounded-xl bg-accent text-white text-xs font-bold hover:bg-accent-2 transition-all shadow-md shadow-accent/25 flex items-center gap-2 shrink-0"
            >
              <span className="text-base font-extrabold">+</span> Schedule Session
            </button>
          </div>
        )}
      </div>

      {actionError && (
        <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-xs font-semibold flex items-center justify-between shadow-xs">
          <span>{actionError}</span>
          <button onClick={() => setActionError(null)} className="font-bold hover:text-red-900">✕</button>
        </div>
      )}

      {actionSuccess && (
        <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold flex items-center justify-between shadow-xs">
          <span>{actionSuccess}</span>
          <button onClick={() => setActionSuccess(null)} className="font-bold hover:text-emerald-950">✕</button>
        </div>
      )}

      {/* 4 REAL-TIME KPI SUMMARY CARDS — hidden on Schedule tab so the board fits the screen */}
      {activeTab !== "schedule" && (
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3">
        <div className="bg-surface rounded-xl p-2.5 sm:p-3 border border-line shadow-xs flex items-center justify-between gap-2 min-w-0 overflow-hidden">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-xs font-bold text-fg-4 uppercase tracking-wider break-words leading-tight">Active Class Types</p>
            <p className="text-lg sm:text-xl font-black text-fg mt-0.5">{loading ? "..." : kpiMetrics.activeClassTypes}</p>
          </div>
          <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-xl bg-accent/10 text-accent flex items-center justify-center shadow-xs shrink-0">
            <svg className="w-5 h-5 sm:w-6 sm:h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h8m-8 6h16" /></svg>
          </div>
        </div>

        <div className="bg-surface rounded-xl p-2.5 sm:p-3 border border-line shadow-xs flex items-center justify-between gap-2 min-w-0 overflow-hidden">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-xs font-bold text-fg-4 uppercase tracking-wider break-words leading-tight">Today&apos;s Sessions</p>
            <p className="text-lg sm:text-xl font-black text-fg mt-0.5">{loading ? "..." : kpiMetrics.todaySessionsCount}</p>
          </div>
          <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-xl bg-blue-50 text-blue-700 flex items-center justify-center shadow-xs shrink-0">
            <svg className="w-5 h-5 sm:w-6 sm:h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
          </div>
        </div>

        <div className="bg-surface rounded-xl p-2.5 sm:p-3 border border-line shadow-xs flex items-center justify-between gap-2 min-w-0 overflow-hidden">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-xs font-bold text-fg-4 uppercase tracking-wider break-words leading-tight">Total Active Bookings</p>
            <p className="text-lg sm:text-xl font-black text-fg mt-0.5">{loading ? "..." : kpiMetrics.totalActiveBookings}</p>
          </div>
          <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center shadow-xs shrink-0">
            <svg className="w-5 h-5 sm:w-6 sm:h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" /></svg>
          </div>
        </div>

        <div className="bg-surface rounded-xl p-2.5 sm:p-3 border border-line shadow-xs flex items-center justify-between gap-2 min-w-0 overflow-hidden">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-xs font-bold text-fg-4 uppercase tracking-wider break-words leading-tight">Attendance Rate</p>
            <p className="text-lg sm:text-xl font-black text-fg mt-0.5">{loading ? "..." : `${kpiMetrics.avgAttendancePercent}%`}</p>
          </div>
          <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shadow-xs shrink-0">
            <svg className="w-5 h-5 sm:w-6 sm:h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
          </div>
        </div>
      </div>
      )}

      {/* 4 INDEPENDENT TABS NAVIGATION */}
      <div className="flex items-center gap-3 border-b border-line pb-2 overflow-x-auto no-scrollbar -mx-4 px-4 sm:mx-0 sm:px-0 divide-x divide-line">
        <button
          onClick={() => setActiveTab("class_types")}
          className={`px-4 py-2 rounded-xl text-xs font-extrabold transition-all whitespace-nowrap ${
            activeTab === "class_types"
              ? "bg-accent text-white shadow-lg shadow-accent/25"
              : "text-fg-3 hover:text-fg hover:bg-surface"
          }`}
        >
          <svg className="w-4 h-4 mr-1.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" /></svg>
          Class Types ({classTypes.length})
        </button>

        <button
          onClick={() => setActiveTab("schedule")}
          className={`px-4 py-2 rounded-xl text-xs font-extrabold transition-all whitespace-nowrap ${
            activeTab === "schedule"
              ? "bg-accent text-white shadow-lg shadow-accent/25"
              : "text-fg-3 hover:text-fg hover:bg-surface"
          }`}
        >
          <svg className="w-4 h-4 mr-1.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
          Schedule Board ({sessions.length})
        </button>

        <button
          onClick={() => setActiveTab("sessions")}
          className={`px-4 py-2 rounded-xl text-xs font-extrabold transition-all whitespace-nowrap ${
            activeTab === "sessions"
              ? "bg-accent text-white shadow-lg shadow-accent/25"
              : "text-fg-3 hover:text-fg hover:bg-surface"
          }`}
        >
          <svg className="w-4 h-4 mr-1.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
          Sessions
        </button>

        <button
          onClick={() => setActiveTab("holidays")}
          className={`px-4 py-2 rounded-xl text-xs font-extrabold transition-all whitespace-nowrap flex items-center ${
            activeTab === "holidays"
              ? "bg-red-600 text-white shadow-lg shadow-red-600/25"
              : "text-fg-3 hover:text-fg hover:bg-surface"
          }`}
        >
          <span className="mr-1.5 text-sm">🏖️</span>
          Studio Holidays
        </button>
      </div>

      {/* ─── TAB 1: CLASS TYPES ────────────────────────────────────────────── */}
      {activeTab === "class_types" && (
        <div className="space-y-6 animate-fade-in">
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-extrabold text-fg">Master Class Templates</h2>
            <button
              onClick={handleOpenCreateClassType}
              className="px-5 py-2.5 rounded-xl bg-accent text-white text-xs font-bold hover:bg-accent-2 shadow-xs transition-all"
            >
              + Create Class Type
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {classTypes.map((ct) => (
              <div key={ct.id} className="bg-surface rounded-3xl border border-line p-6 shadow-xs flex flex-col justify-between space-y-5 hover:shadow-md transition-all">
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="text-[10px] font-bold text-accent uppercase tracking-wider bg-accent/10 px-3 py-1 rounded-lg inline-block mb-2">
                        {ct.category}
                      </span>
                      <h3 className="text-xl font-extrabold text-fg leading-tight">{ct.name}</h3>
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      <span className="text-xs font-extrabold px-3 py-1 rounded-full bg-emerald-100 text-emerald-800">
                        {ct.difficulty}
                      </span>
                      {hasPerm("classes.delete") && (
                        <button
                          onClick={() => handleDeleteClassType(ct)}
                          title="Delete template"
                          className="w-8 h-8 rounded-xl bg-red-50 text-red-600 hover:bg-red-100 border border-red-200 flex items-center justify-center transition-colors"
                        >
                          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                        </button>
                      )}
                    </div>
                  </div>
                  {ct.description && <p className="text-xs text-fg-3 mt-3 leading-relaxed line-clamp-2">{ct.description}</p>}
                </div>

                <div className="pt-4 border-t border-line space-y-2 text-xs text-fg-2">
                  <div className="flex justify-between">
                    <span className="font-semibold text-fg-4">Trainer:</span>
                    <span className="font-bold text-fg">{ct.trainer}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="font-semibold text-fg-4">Duration &amp; Capacity:</span>
                    <span className="font-bold text-fg">{ct.duration_minutes} mins &bull; {ct.max_capacity} max</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="font-semibold text-fg-4">Studio Room:</span>
                    <span className="font-bold text-fg">{ct.location_room}</span>
                  </div>
                </div>

                <div className="flex items-center gap-3 pt-3 border-t border-line">
                  <button
                    onClick={() => handleOpenEditClassType(ct)}
                    className="flex-1 py-2.5 bg-surface-2 border border-accent/20 text-accent rounded-xl text-xs font-bold hover:bg-accent/10 transition-colors"
                  >
                    Edit
                  </button>
                  {hasPerm("classes.create") && (
                    <button
                      onClick={() => {
                        setSessClassTypeId(ct.id);
                        setSessTitle(ct.name);
                        setSessTrainer(ct.trainer);
                        setSessDuration(ct.duration_minutes);
                        setSessCapacity(ct.max_capacity);
                        setSessRoom(ct.location_room);
                        setShowScheduleModal(true);
                      }}
                      className="flex-1 py-2.5 bg-accent text-white rounded-xl text-xs font-bold hover:bg-accent-2 transition-colors shadow-xs"
                    >
                      Schedule
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ─── TAB 2: SCHEDULE BOARD (GOOGLE CALENDAR INTERFACE) ─────────────── */}
      {activeTab === "schedule" && (
        <div className="space-y-3 animate-fade-in">
          {/* Calendar Toolbar Header */}
          <div className="bg-surface rounded-xl border border-line px-3 py-2 shadow-xs space-y-2">
            {/* Row 1: navigation + range */}
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  onClick={() => {
                    setNavDirection("prev");
                    if (calendarView === "month") setMonthOffset((p) => p - 1);
                    else if (calendarView === "day") setMobileDayOffset((p) => Math.max(p - 1, 0));
                    else setWeekOffset((prev) => prev - 1);
                  }}
                  className="px-3 py-2 rounded-xl border border-line-2 bg-surface-2 hover:bg-accent/10 text-accent font-bold text-xs transition-colors"
                >
                  &larr;
                </button>
                <button
                  onClick={() => {
                    if (calendarView === "month") { setNavDirection(monthOffset > 0 ? "prev" : monthOffset < 0 ? "next" : "none"); setMonthOffset(0); }
                    else if (calendarView === "day") { setNavDirection(mobileDayOffset > 0 ? "prev" : "none"); setMobileDayOffset(0); }
                    else { setNavDirection(weekOffset > 0 ? "prev" : weekOffset < 0 ? "next" : "none"); setWeekOffset(0); }
                  }}
                  className="px-3.5 py-2 rounded-xl bg-accent text-white font-bold text-xs hover:bg-accent-2 transition-colors shadow-xs"
                >
                  Today
                </button>
                <button
                  onClick={() => {
                    setNavDirection("next");
                    if (calendarView === "month") setMonthOffset((p) => p + 1);
                    else if (calendarView === "day") setMobileDayOffset((p) => Math.min(p + 1, 6));
                    else setWeekOffset((prev) => prev + 1);
                  }}
                  className="px-3 py-2 rounded-xl border border-line-2 bg-surface-2 hover:bg-accent/10 text-accent font-bold text-xs transition-colors"
                >
                  &rarr;
                </button>
                <span className="text-sm sm:text-base font-extrabold text-fg ml-1 truncate">
                  {calendarView === "month"
                    ? monthGridDays.label
                    : calendarView === "day"
                    ? mobileDayLabel
                    : weekHeaderDateRange}
                </span>
              </div>
              <div className="flex items-center gap-2 sm:gap-3 flex-shrink-0">
                <div className="flex items-center gap-1 bg-surface-2 p-1 rounded-2xl border border-line">
                  {(["day", "week", "month"] as const).map((v) => (
                    <button
                      key={v}
                      onClick={() => { setCalendarView(v); setNavDirection("none"); }}
                      className={`px-2.5 sm:px-3 py-1.5 rounded-lg text-[11px] font-bold uppercase transition-all ${
                        calendarView === v
                          ? "bg-accent text-white shadow-xs"
                          : "text-fg-3 hover:text-fg"
                      }`}
                    >
                      {v}
                    </button>
                  ))}
                </div>

                {hasPerm("classes.create") && (
                  <button
                    onClick={() => setShowScheduleModal(true)}
                    className="px-3 sm:px-4 py-2 bg-accent text-white rounded-lg text-[11px] font-bold hover:bg-accent-2 shadow-xs"
                  >
                    + Add Session
                  </button>
                )}
              </div>
            </div>

            {/* Mobile day selector chips (day/week views) */}
            {calendarView !== "month" && (
              <div className="lg:hidden flex items-center gap-1.5 overflow-x-auto no-scrollbar -mx-1 px-1">
                {currentWeekDays.map((day) => {
                  const isSelected = mobileSelectedDay?.isoDate === day.isoDate;
                  return (
                    <button
                      key={day.isoDate}
                      onClick={() => { const idx = currentWeekDays.indexOf(day); setNavDirection(idx > mobileDayOffset ? "next" : idx < mobileDayOffset ? "prev" : "none"); setMobileDayOffset(idx); }}
                      className={`flex flex-col items-center px-3 py-2 rounded-2xl border text-[10px] font-bold whitespace-nowrap transition-all ${
                        isSelected
                          ? "bg-accent text-white border-accent shadow-sm"
                          : day.isToday
                          ? "bg-accent/10 text-accent border-accent/30"
                          : "bg-surface-2 text-fg-3 border-line-2"
                      }`}
                    >
                      <span>{day.dayName}</span>
                      <span className="text-sm font-black mt-0.5">{day.dayNum}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* ── MOBILE / DAY VIEW: single-day session list ── */}
          <div key={`day-${boardAnimKey}`} className={`${calendarView === "day" ? "block" : calendarView === "week" ? "lg:hidden" : "hidden"} bg-surface rounded-3xl border border-line shadow-md p-4 sm:p-5 space-y-4 ${boardAnimClass}`}>
              {mobileSelectedDay && (
                <>
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-extrabold text-fg uppercase tracking-wider">{mobileDayLabel}</p>
                    <span className="text-[10px] font-bold text-fg-4">
                      {sessions.filter((s) => s.class_date === mobileSelectedDay.isoDate && s.status !== "cancelled").length} sessions
                    </span>
                  </div>
                  <div className="space-y-3">
                    {sessions
                      .filter((s) => s.class_date === mobileSelectedDay.isoDate)
                      .sort((a, b) => a.class_time.localeCompare(b.class_time))
                      .map((s) => {
                        const booked = sessionBookingCountMap[s.id] || 0;
                        const trialCount = trialCountForSession(s.id);
                        const isFull = booked >= s.max_capacity;
                        return (
                          <div
                            key={s.id}
                            onClick={() => handleOpenSessionDetail(s)}
                            className={`p-4 rounded-2xl border shadow-xs cursor-pointer transition-all active:scale-[0.99] ${
                              s.status === "cancelled"
                                ? "bg-red-50 dark:bg-red-950/20 border-red-200 dark:border-red-500/30 opacity-80"
                                : isFull
                                ? "bg-surface-2 border-line-2"
                                : "bg-surface border-accent/25 hover:border-accent/50"
                            }`}
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <p className={`font-extrabold text-sm ${s.status === "cancelled" ? "line-through text-red-500" : "text-fg"}`}>
                                  {s.title}
                                </p>
                                <p className="text-xs text-fg-3 mt-0.5 font-semibold">
                                  {formatTime(s.class_time)} &bull; {s.instructor}
                                </p>
                                <p className="text-[11px] text-fg-4 mt-0.5">{s.location_room}</p>
                                {trialCount > 0 && (
                                  <p className="text-[11px] font-bold text-amber-600 mt-0.5">{trialCount} trial member{trialCount !== 1 ? "s" : ""} booked</p>
                                )}
                              </div>
                              <div className="text-right flex-shrink-0">
                                <p className={`text-xs font-extrabold ${booked >= s.max_capacity ? "text-amber-500" : "text-accent"}`}>
                                  {booked}/{s.max_capacity}
                                </p>
                                <span
                                  className={`inline-block mt-1 text-[9px] font-bold px-2 py-0.5 rounded-md ${
                                    s.status === "cancelled"
                                      ? "bg-red-500/10 text-red-500"
                                      : isFull
                                      ? "bg-amber-500/10 text-amber-500"
                                      : "bg-emerald-500/10 text-emerald-500"
                                  }`}
                                >
                                  {s.status === "cancelled" ? "CANCELLED" : isFull ? "FULL" : "OPEN"}
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    {sessions.filter((s) => s.class_date === mobileSelectedDay.isoDate).length === 0 && (
                      <div className="py-10 text-center">
                        <p className="text-sm font-bold text-fg-3">No sessions this day</p>
                        {hasPerm("classes.create") && (
                          <button
                            onClick={() => {
                              setSessDate(mobileSelectedDay.isoDate);
                              setShowScheduleModal(true);
                            }}
                            className="mt-3 px-4 py-2 rounded-xl bg-accent text-white text-xs font-bold hover:bg-accent-2"
                          >
                            + Add Session
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}
          </div>

          {/* ── DESKTOP WEEKLY TIME GRID (lg+ only; mobile uses the day list above) ── */}
          <div key={`week-${boardAnimKey}`} className={`${calendarView === "week" ? "hidden lg:block" : "hidden"} bg-surface rounded-xl border border-line shadow-md overflow-x-auto ${boardAnimClass}`}>
            <div className="min-w-[900px]">
              {/* Day Columns Header Row */}
              <div className="grid grid-cols-[168px_repeat(7,1fr)] border-b border-line bg-surface-2 sticky top-0 z-10">
                <div className="px-4 py-2.5 text-[11px] font-extrabold text-fg-3 uppercase tracking-wide border-r border-line flex items-center">
                  Class &amp; Time
                </div>
                {currentWeekDays.map((day) => (
                  <div
                    key={day.isoDate}
                    className={`py-2 px-1 border-r border-line last:border-r-0 flex flex-col items-center justify-center transition-colors ${
                      day.isToday ? "bg-accent/10" : ""
                    }`}
                  >
                    <span className="text-[10px] font-bold text-fg-3 uppercase leading-none">{day.dayName}</span>
                    {day.isToday ? (
                      <span className="w-7 h-7 rounded-full bg-accent text-white shadow-md shadow-accent/30 flex items-center justify-center text-[13px] font-black mt-0.5">
                        {day.dayNum}
                      </span>
                    ) : (
                      <span className="text-[15px] font-extrabold text-fg mt-0.5 leading-none">{day.dayNum}</span>
                    )}
                  </div>
                ))}
              </div>

              {/* Grouped Class Sections: band per title, one row per start time */}
              {boardGroups.length === 0 ? (
                <div className="py-14 text-center space-y-3">
                  <p className="text-sm font-bold text-fg-3">No sessions scheduled this week.</p>
                  {hasPerm("classes.create") && (
                    <button
                      onClick={() => setShowScheduleModal(true)}
                      className="px-4 py-2 rounded-xl bg-accent text-white text-xs font-bold hover:bg-accent-2 shadow-xs"
                    >
                      + Add Session
                    </button>
                  )}
                </div>
              ) : (
                boardGroups.map((group) => (
                  <div key={group.title}>
                    <div className="px-4 py-2 bg-accent/10 border-b border-line">
                      <span className="text-sm font-extrabold text-fg">{group.title}</span>
                    </div>
                    <div className="divide-y divide-line">
                      {group.times.map((start) => (
                        <div key={start} className="grid grid-cols-[168px_repeat(7,1fr)]">
                          <div className="px-4 py-2 text-[12px] font-bold text-fg-2 border-r border-line flex items-center whitespace-nowrap">
                            {formatTime(start)} – {slotEndLabel(group.title, start)}
                          </div>
                          {currentWeekDays.map((day) => {
                            const matchedSessions = sessions.filter(
                              (s) => s.title === group.title && s.class_date === day.isoDate && String(s.class_time).slice(0, 5) === start
                            );
                            return (
                              <div
                                key={day.isoDate}
                                onClick={() => {
                                  if (matchedSessions.length === 0) {
                                    setSessDate(day.isoDate);
                                    setSessTime(start);
                                    setShowScheduleModal(true);
                                  }
                                }}
                                className={`px-2 py-1.5 border-r border-line last:border-r-0 relative group transition-colors hover:bg-surface-2 ${
                                  day.isToday ? "bg-accent/5" : ""
                                }`}
                              >
                                {matchedSessions.length === 0 ? (
                                  <div className="w-full h-full min-h-[28px] rounded-lg flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                                    <span className="text-[9px] font-bold text-accent bg-accent/10 px-2 py-0.5 rounded-md whitespace-nowrap">
                                      + Add
                                    </span>
                                  </div>
                                ) : (
                                  <div className="space-y-1">
                                    {matchedSessions.map((s) => {
                                      const booked = sessionBookingCountMap[s.id] || 0;
                                      const trialCount = trialCountForSession(s.id);
                                      const isFull = booked >= s.max_capacity;
                                      return (
                                        <div
                                          key={s.id}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            handleOpenSessionDetail(s);
                                          }}
                                          className={`flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg text-[11px] font-extrabold cursor-pointer transition-all hover:shadow-xs ${
                                            s.status === "cancelled"
                                              ? "bg-red-500/15 text-red-600 line-through"
                                              : trialCount > 0
                                              ? "bg-amber-300 text-amber-950"
                                              : isFull
                                              ? "bg-accent/25 text-accent"
                                              : "bg-accent/15 text-accent hover:bg-accent/25"
                                          }`}
                                        >
                                          <svg className="w-3.5 h-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2} aria-hidden="true">
                                            <path strokeLinecap="round" strokeLinejoin="round" d="M17 20h5v-2a4 4 0 00-3-3.87M9 20H4v-2a4 4 0 014-4h4a4 4 0 014 4v2M9 11a4 4 0 100-8 4 4 0 000 8zm7-5a3 3 0 11-3-3" />
                                          </svg>
                                          <span className="leading-none whitespace-nowrap">
                                            {booked}/{s.max_capacity}
                                            {trialCount > 0 ? (
                                              <span> · {trialCount} trial{trialCount !== 1 ? "s" : ""}</span>
                                            ) : null}
                                            {s.status === "cancelled" ? (
                                              <span> · Cancelled</span>
                                            ) : isFull && trialCount === 0 ? (
                                              <span> · Full</span>
                                            ) : null}
                                          </span>
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* ── MONTH VIEW ── */}
          {calendarView === "month" && (
            <div key={`month-${boardAnimKey}`} className={`bg-surface rounded-3xl border border-line shadow-md p-4 sm:p-5 ${boardAnimClass}`}>
              <div className="grid grid-cols-7 gap-1.5 sm:gap-2 mb-3">
                {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
                  <p key={d} className="text-center text-[10px] sm:text-xs font-bold text-fg-4 uppercase tracking-wider">{d}</p>
                ))}
              </div>
              <div className="grid grid-cols-7 gap-1.5 sm:gap-2">
                {monthGridDays.cells.map((cell, i) => {
                  const count = cell.isoDate ? monthSessionCountMap[cell.isoDate] || 0 : 0;
                  return (
                    <button
                      key={i}
                      disabled={!cell.inMonth}
                      onClick={() => {
                        setMobileDayOffset(0);
                        setSessDate(cell.isoDate);
                        setCalendarView("day");
                        // Re-anchor the mobile day view to the clicked date's week
                        const target = new Date(cell.isoDate + "T00:00:00");
                        const now = new Date();
                        const nowMon = new Date(now);
                        nowMon.setDate(now.getDate() - ((now.getDay() + 6) % 7));
                        const targetMon = new Date(target);
                        targetMon.setDate(target.getDate() - ((target.getDay() + 6) % 7));
                        const weeks = Math.round((targetMon.getTime() - nowMon.getTime()) / (7 * 86400000));
                        setWeekOffset(weeks);
                        setMobileDayOffset((target.getDay() + 6) % 7);
                      }}
                      className={`min-h-[56px] sm:min-h-[88px] rounded-xl border p-1 sm:p-2 flex flex-col items-start text-left transition-all ${
                        !cell.inMonth
                          ? "bg-transparent border-transparent cursor-default"
                          : cell.isToday
                          ? "bg-accent/10 border-accent/40 hover:border-accent"
                          : "bg-surface-2 border-line-2 hover:border-accent/40"
                      }`}
                    >
                      {cell.inMonth && (
                        <>
                          <span className={`text-[11px] sm:text-xs font-bold ${cell.isToday ? "text-accent" : "text-fg"}`}>
                            {cell.dayNum}
                          </span>
                          {count > 0 && (
                            <span className="mt-auto w-full">
                              <span className="block text-[9px] sm:text-[10px] font-bold text-fg-3 truncate">
                                {count} session{count > 1 ? "s" : ""}
                              </span>
                              <span className="hidden sm:block mt-1 h-1 w-full rounded-full bg-surface overflow-hidden">
                                <span
                                  className={`block h-full rounded-full ${cell.isToday ? "bg-accent" : "bg-accent/60"}`}
                                  style={{ width: `${Math.min(count * 20, 100)}%` }}
                                />
                              </span>
                            </span>
                          )}
                        </>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ─── TAB 3: SESSIONS LIST ─────────────────────────────────────────── */}
      {activeTab === "sessions" && (
        <div className="bg-surface rounded-3xl border border-line overflow-hidden shadow-xs animate-fade-in">
          <div className="p-5 border-b border-line flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-extrabold text-fg">Sessions</h2>
              <p className="text-xs text-fg-4 mt-0.5">Showing sessions for selected date</p>
            </div>
            <div className="flex items-center gap-3">
              <input
                type="date"
                value={selectedSessionDate}
                onChange={(e) => setSelectedSessionDate(e.target.value)}
                className="px-3 py-2 rounded-xl border border-line-2 bg-surface-2 text-xs font-semibold text-fg focus:outline-none focus:ring-2 focus:ring-accent/30"
              />
              <button
                onClick={() => setShowScheduleModal(true)}
                className="px-5 py-2.5 bg-accent text-white rounded-xl text-xs font-bold hover:bg-accent-2"
              >
                + Add Session
              </button>
            </div>
          </div>
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-surface-2 border-b border-line text-fg-3 uppercase font-bold text-[10px]">
                <tr>
                  <th className="py-4 px-6">Session Title</th>
                  <th className="py-4 px-6">Trainer</th>
                  <th className="py-4 px-6">Date &amp; Time</th>
                  <th className="py-4 px-6">Room</th>
                  <th className="py-4 px-6">Capacity / Booked</th>
                  <th className="py-4 px-6">Status</th>
                  <th className="py-4 px-6 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {sessions
                  .filter((s) => s.class_date === selectedSessionDate)
                  .map((s) => {
                  const booked = sessionBookingCountMap[s.id] || 0;
                  return (
                    <tr key={s.id} className="hover:bg-surface-2/60 transition-colors">
                      <td className="py-4 px-6 font-extrabold text-fg text-sm">{s.title}</td>
                      <td className="py-4 px-6 font-semibold text-fg-2">{s.instructor}</td>
                      <td className="py-4 px-6 font-bold text-fg">{formatDate(s.class_date)} @ {formatTime(s.class_time)}</td>
                      <td className="py-4 px-6 text-fg-2 font-medium">{s.location_room}</td>
                      <td className="py-4 px-6 font-extrabold text-accent">{booked} / {s.max_capacity}</td>
                      <td className="py-4 px-6">
                        <span className={`px-3 py-1 rounded-full text-[10px] font-extrabold uppercase ${
                          s.status === "cancelled" ? "bg-red-100 text-red-800" : "bg-emerald-100 text-emerald-800"
                        }`}>
                          {s.status}
                        </span>
                      </td>
                      <td className="py-4 px-6 text-right space-x-2">
                        <button
                          onClick={() => handleOpenAssignMember(s)}
                          disabled={s.status === "cancelled"}
                          className="px-4 py-2 bg-accent text-white rounded-xl text-xs font-bold hover:bg-accent-2 disabled:opacity-50 shadow-xs inline-block"
                        >
                          Assign Member
                        </button>
                        {s.status !== "cancelled" && (
                          <button
                            onClick={() => handleCancelSession(s.id)}
                            className="px-4 py-2 bg-red-50 border border-red-200 text-red-700 rounded-xl text-xs font-bold hover:bg-red-100 shadow-xs inline-block"
                          >
                            Cancel Session
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile session cards */}
          <div className="md:hidden divide-y divide-line">
            {sessions
              .filter((s) => s.class_date === selectedSessionDate)
              .map((s) => {
                const booked = sessionBookingCountMap[s.id] || 0;
                return (
                  <div key={s.id} className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-extrabold text-sm text-fg">{s.title}</p>
                        <p className="text-xs text-fg-2 font-semibold mt-0.5">{s.instructor}</p>
                        <p className="text-[11px] text-fg-3 mt-0.5">{formatDate(s.class_date)} @ {formatTime(s.class_time)}</p>
                        <p className="text-[11px] text-fg-4">{s.location_room}</p>
                      </div>
                      <span className={`px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase shrink-0 ${
                        s.status === "cancelled" ? "bg-red-100 text-red-800" : "bg-emerald-100 text-emerald-800"
                      }`}>
                        {s.status}
                      </span>
                    </div>
                    <p className="text-xs font-extrabold text-accent">{booked} / {s.max_capacity} booked</p>
                    <div className="flex gap-2">
                      <button
                        onClick={() => handleOpenAssignMember(s)}
                        disabled={s.status === "cancelled"}
                        className="flex-1 px-4 py-2.5 bg-accent text-white rounded-xl text-xs font-bold hover:bg-accent-2 disabled:opacity-50 shadow-xs"
                      >
                        Assign Member
                      </button>
                      {s.status !== "cancelled" && (
                        <button
                          onClick={() => handleCancelSession(s.id)}
                          className="px-4 py-2.5 bg-red-50 border border-red-200 text-red-700 rounded-xl text-xs font-bold hover:bg-red-100 shadow-xs"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            {sessions.filter((s) => s.class_date === selectedSessionDate).length === 0 && (
              <p className="p-8 text-center text-xs text-fg-4 font-semibold">No sessions for this date.</p>
            )}
          </div>
        </div>
      )}

      {/* ─── CREATE CLASS TYPE MODAL ─────────────────────────────────────── */}
      {showCreateClassTypeModal && (
        <Modal>
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-md p-4 sm:p-6">
          <div className="bg-surface rounded-3xl border border-line shadow-2xl max-w-2xl w-full p-6 flex flex-col max-h-[85dvh] animate-fade-in space-y-5 overflow-y-auto">
            <div className="flex items-center justify-between border-b border-line pb-4 flex-shrink-0">
              <div>
                <h3 className="text-2xl font-extrabold text-fg">{editingClassType ? "Edit Class Type" : "Create Master Class Type"}</h3>
                <p className="text-xs text-fg-3 mt-0.5">Define master class template settings and booking policies</p>
              </div>
              <button onClick={() => setShowCreateClassTypeModal(false)} className="w-8 h-8 rounded-full bg-surface-2 hover:bg-accent/10 text-base font-bold text-fg-3 flex items-center justify-center transition-colors">✕</button>
            </div>

            <form onSubmit={handleSaveClassType} className="flex-1 overflow-y-auto pr-2 space-y-6 text-xs">
              <div className="space-y-4">
                <p className="text-xs font-bold uppercase tracking-wider text-accent">Basic Information</p>
                
                <div>
                  <label className="block font-bold text-fg mb-1.5">Class Name *</label>
                  <input type="text" required value={ctName} onChange={(e) => setCtName(e.target.value)} placeholder="e.g. Reformer Basic" className="w-full p-3 rounded-2xl border border-line-2 bg-surface-2 text-sm text-fg focus:ring-2 focus:ring-accent/30 focus:outline-none" />
                </div>

                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block font-bold text-fg mb-1.5">Category</label>
                    <input type="text" value={ctCategory} onChange={(e) => setCtCategory(e.target.value)} className="w-full p-3 rounded-2xl border border-line-2 bg-surface-2 text-sm text-fg focus:ring-2 focus:ring-accent/30 focus:outline-none" />
                  </div>
                  <div>
                    <label className="block font-bold text-fg mb-1.5">Trainer *</label>
                    <input type="text" required value={ctTrainer} onChange={(e) => setCtTrainer(e.target.value)} className="w-full p-3 rounded-2xl border border-line-2 bg-surface-2 text-sm text-fg focus:ring-2 focus:ring-accent/30 focus:outline-none" />
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-fg mb-1.5">Description</label>
                  <textarea rows={2} value={ctDescription} onChange={(e) => setCtDescription(e.target.value)} placeholder="Class details and overview..." className="w-full p-3 rounded-2xl border border-line-2 bg-surface-2 text-sm text-fg focus:ring-2 focus:ring-accent/30 focus:outline-none resize-none" />
                </div>
              </div>

              <div className="space-y-4 pt-2 border-t border-line">
                <p className="text-xs font-bold uppercase tracking-wider text-accent">Class Capacity &amp; Location</p>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className="block font-bold text-fg mb-1.5">Duration (mins) *</label>
                    <input type="number" min="1" required value={ctDuration} onChange={(e) => setCtDuration(Number(e.target.value))} className="w-full p-3 rounded-2xl border border-line-2 bg-surface-2 text-sm text-fg focus:ring-2 focus:ring-accent/30 focus:outline-none" />
                  </div>
                  <div>
                    <label className="block font-bold text-fg mb-1.5">Max Capacity *</label>
                    <input type="number" min="1" required value={ctCapacity} onChange={(e) => setCtCapacity(Number(e.target.value))} className="w-full p-3 rounded-2xl border border-line-2 bg-surface-2 text-sm text-fg focus:ring-2 focus:ring-accent/30 focus:outline-none" />
                  </div>
                  <div>
                    <label className="block font-bold text-fg mb-1.5">Studio Room</label>
                    <input type="text" value={ctRoom} onChange={(e) => setCtRoom(e.target.value)} className="w-full p-3 rounded-2xl border border-line-2 bg-surface-2 text-sm text-fg focus:ring-2 focus:ring-accent/30 focus:outline-none" />
                  </div>
                </div>
              </div>

              <div className="p-4 bg-surface-2 rounded-2xl border border-line flex items-center justify-between gap-4">
                <label className="flex items-center gap-3 cursor-pointer">
                  <input type="checkbox" checked={ctAllowBooking} onChange={(e) => setCtAllowBooking(e.target.checked)} className="w-4 h-4 accent-accent rounded-md" />
                  <span className="font-extrabold text-fg text-xs">Allow Member Self-Booking</span>
                </label>

                <label className="flex items-center gap-3 cursor-pointer">
                  <input type="checkbox" checked={ctWaitlistEnabled} onChange={(e) => setCtWaitlistEnabled(e.target.checked)} className="w-4 h-4 accent-accent rounded-md" />
                  <span className="font-extrabold text-fg text-xs">Enable Waitlist Queue</span>
                </label>
              </div>

              <div className="flex items-center justify-end gap-3 pt-4 border-t border-line flex-shrink-0">
                <button type="button" onClick={() => setShowCreateClassTypeModal(false)} className="px-6 py-3 border border-line-2 rounded-2xl font-bold text-xs text-fg hover:bg-black/5 transition-all">Cancel</button>
                <button type="submit" disabled={actionLoading} className="px-7 py-3 bg-accent text-white font-extrabold text-xs rounded-2xl hover:bg-accent-2 transition-all shadow-md shadow-accent/20">Save Class Type</button>
              </div>
            </form>
          </div>
        </div>
        </Modal>
      )}

      {/* ─── SCHEDULE SESSION MODAL (COMPACT ZERO-SCROLL 2-COLUMN LAYOUT) ───── */}
      {showScheduleModal && (
        <Modal>
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-md p-3 sm:p-4">
          <div className="bg-surface rounded-3xl border border-line shadow-2xl max-w-3xl w-full p-5 flex flex-col max-h-[85dvh] overflow-y-auto animate-fade-in space-y-3.5">
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-line pb-2.5 flex-shrink-0">
              <div>
                <h3 className="text-xl font-extrabold text-fg">{editingSession ? "Edit Class Session" : "Schedule Class Session"}</h3>
                <p className="text-[11px] text-fg-3 mt-0.5">{editingSession ? "Modify the session details below" : "Fill session details below — fits in a single view"}</p>
              </div>
              <button onClick={() => setShowScheduleModal(false)} className="w-7 h-7 rounded-full bg-surface-2 hover:bg-accent/10 text-xs font-bold text-fg-3 flex items-center justify-center transition-colors">✕</button>
            </div>

            {/* Form Body - Compact 2-Column Grid */}
            <form onSubmit={handleSaveScheduledSession} className="space-y-3.5 text-xs">
              <div className="grid sm:grid-cols-2 gap-x-5 gap-y-3">
                {/* Left Column */}
                <div className="space-y-2.5">
                  <div>
                    <label className="block font-bold text-fg text-[11px] mb-1">Class Master Template (Optional)</label>
                    <select
                      value={sessClassTypeId}
                      onChange={(e) => handleSelectClassTypeForSession(e.target.value)}
                      className="w-full p-2.5 rounded-xl border border-line-2 bg-surface-2 text-xs font-semibold text-fg focus:ring-2 focus:ring-accent/30 focus:outline-none"
                    >
                      <option value="">-- Custom Session --</option>
                      {classTypes.map((c) => (
                        <option key={c.id} value={c.id}>{c.name} ({c.trainer})</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block font-bold text-fg text-[11px] mb-1">Session Title *</label>
                    <input type="text" required value={sessTitle} onChange={(e) => setSessTitle(e.target.value)} placeholder="e.g. Morning Reformer Group Class" className="w-full p-2.5 rounded-xl border border-line-2 bg-surface-2 text-xs text-fg focus:ring-2 focus:ring-accent/30 focus:outline-none" />
                  </div>

                  <div>
                    <label className="block font-bold text-fg text-[11px] mb-1">Trainer *</label>
                    <input type="text" required value={sessTrainer} onChange={(e) => setSessTrainer(e.target.value)} placeholder="Rahul Sharma" className="w-full p-2.5 rounded-xl border border-line-2 bg-surface-2 text-xs text-fg focus:ring-2 focus:ring-accent/30 focus:outline-none" />
                  </div>

                  <div>
                    <label className="block font-bold text-fg text-[11px] mb-1">Max Capacity *</label>
                    <input type="number" min="1" required value={sessCapacity} onChange={(e) => setSessCapacity(Number(e.target.value))} className="w-full p-2.5 rounded-xl border border-line-2 bg-surface-2 text-xs text-fg focus:ring-2 focus:ring-accent/30 focus:outline-none" />
                  </div>
                </div>

                {/* Right Column */}
                <div className="space-y-2.5">
                  <div>
                    <label className="block font-bold text-fg text-[11px] mb-1">Date *</label>
                    <input type="date" required value={sessDate} onChange={(e) => setSessDate(e.target.value)} className="w-full p-2.5 rounded-xl border border-line-2 bg-surface-2 text-xs text-fg focus:ring-2 focus:ring-accent/30 focus:outline-none" />
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block font-bold text-fg text-[11px] mb-1">Start Time *</label>
                      <input type="time" required value={sessTime} onChange={(e) => setSessTime(e.target.value)} className="w-full p-2.5 rounded-xl border border-line-2 bg-surface-2 text-xs text-fg focus:ring-2 focus:ring-accent/30 focus:outline-none" />
                    </div>
                    <div>
                      <label className="block font-bold text-fg text-[11px] mb-1">Duration (mins)</label>
                      <input type="number" min="1" value={sessDuration} onChange={(e) => setSessDuration(Number(e.target.value))} className="w-full p-2.5 rounded-xl border border-line-2 bg-surface-2 text-xs text-fg focus:ring-2 focus:ring-accent/30 focus:outline-none" />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block font-bold text-fg text-[11px] mb-1">Buffer Time (mins)</label>
                      <input type="number" min="0" value={sessBuffer} onChange={(e) => setSessBuffer(Number(e.target.value))} className="w-full p-2.5 rounded-xl border border-line-2 bg-surface-2 text-xs text-fg focus:ring-2 focus:ring-accent/30 focus:outline-none" />
                    </div>
                    <div>
                      <label className="block font-bold text-fg text-[11px] mb-1">Studio Room</label>
                      <input type="text" value={sessRoom} onChange={(e) => setSessRoom(e.target.value)} placeholder="Studio Room A" className="w-full p-2.5 rounded-xl border border-line-2 bg-surface-2 text-xs text-fg focus:ring-2 focus:ring-accent/30 focus:outline-none" />
                    </div>
                  </div>
                </div>
              </div>

              {/* Recurring Rules Section */}
              <div className="p-3 bg-surface-2 rounded-2xl border border-line space-y-3">
                <label className="flex items-center gap-2.5 cursor-pointer">
                  <input type="checkbox" checked={isRecurring} onChange={(e) => { setIsRecurring(e.target.checked); if (!e.target.checked) setRecurringDays([]); }} className="w-3.5 h-3.5 accent-accent rounded-md" />
                  <span className="font-extrabold text-fg text-xs">Recurring Session Schedule</span>
                </label>

                {isRecurring && (
                  <div className="pt-2 border-t border-line space-y-3">
                    {/* Day of Week Toggles */}
                    <div>
                      <p className="text-[11px] font-bold text-fg-3 mb-2 uppercase tracking-wider">Repeat on</p>
                      <div className="flex items-center gap-2 flex-wrap">
                        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day, i) => (
                          <button
                            key={day}
                            type="button"
                            aria-pressed={recurringDays.includes(i)}
                            aria-label={`${day} ${recurringDays.includes(i) ? "selected" : "not selected"}`}
                            onClick={() => toggleRecurringDay(i)}
                            className={`px-3 h-9 rounded-full text-[11px] font-extrabold transition-all ${
                              recurringDays.includes(i)
                                ? "bg-accent text-white shadow-md shadow-accent/30"
                                : "bg-surface border border-line/20 text-fg-3 hover:border-accent/50"
                            }`}
                          >
                            {recurringDays.includes(i) ? `✓ ${day}` : day}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Number of Weeks */}
                    <div className="flex items-center gap-3">
                      <span className="text-[11px] font-bold text-fg-3 uppercase tracking-wider">Repeat for</span>
                      <input
                        type="number"
                        min="1"
                        max="52"
                        value={recurringWeeks}
                        onChange={(e) => setRecurringWeeks(Math.max(1, Number(e.target.value)))}
                        className="w-16 p-1.5 bg-surface border border-line-2 rounded-lg text-center font-extrabold text-xs text-fg focus:ring-2 focus:ring-accent/30 focus:outline-none"
                      />
                      <span className="text-[11px] font-bold text-fg-3">weeks</span>
                      {recurringDays.length > 0 && (
                        <span className="text-[10px] font-semibold text-accent bg-accent/10 px-2 py-1 rounded-lg">
                          = {recurringDays.length * recurringWeeks} sessions
                        </span>
                      )}
                    </div>

                    {recurringDays.length === 0 && (
                      <p className="text-[10px] text-amber-600 font-semibold">Select at least one day to enable recurrence.</p>
                    )}
                  </div>
                )}
              </div>

              {actionError && (
                <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs font-semibold rounded-xl flex items-center justify-between">
                  <span>{actionError}</span>
                  <button type="button" onClick={() => setActionError(null)} className="text-red-500 hover:text-red-700 font-bold ml-2">✕</button>
                </div>
              )}

              {/* Footer Action Buttons */}
              <div className="flex items-center justify-end gap-3 pt-3 border-t border-line">
                <button type="button" onClick={() => setShowScheduleModal(false)} className="px-5 py-2.5 border border-line-2 rounded-xl font-bold text-xs text-fg hover:bg-black/5 transition-all">Cancel</button>
                <button type="submit" disabled={actionLoading} className="px-6 py-2.5 bg-accent text-white font-extrabold text-xs rounded-xl hover:bg-accent-2 transition-all shadow-md shadow-accent/20">
                  {editingSession ? "Save Changes" : "Save Session(s)"}
                </button>
              </div>
            </form>
          </div>
        </div>
        </Modal>
      )}

      {/* ─── ASSIGN MEMBER MODAL ─────────────────────────────────────────── */}
      {showAssignMemberModal && targetSessionForAssign && (
        <Modal>
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-md p-4 sm:p-6">
          <div className="bg-surface rounded-3xl border border-line shadow-2xl max-w-lg w-full p-7 flex flex-col max-h-[85dvh] overflow-y-auto animate-fade-in space-y-5">
            <div className="flex items-center justify-between border-b border-line pb-4 flex-shrink-0">
              <h3 className="text-xl font-extrabold text-fg">Assign Member to Session</h3>
              <button onClick={() => setShowAssignMemberModal(false)} className="w-8 h-8 rounded-full bg-surface-2 hover:bg-accent/10 text-base font-bold text-fg-3 flex items-center justify-center transition-colors">✕</button>
            </div>

            <div className="bg-surface-2 p-4 rounded-2xl border border-line text-xs space-y-1">
              <p className="font-extrabold text-sm text-fg">{targetSessionForAssign.title}</p>
              <p className="text-fg-3 font-semibold">{formatDate(targetSessionForAssign.class_date)} @ {formatTime(targetSessionForAssign.class_time)} &bull; {targetSessionForAssign.instructor}</p>
            </div>

            <div>
              <label className="block text-xs font-bold text-fg mb-2">Select Member *</label>
              <select
                value={selectedAssignMemberId}
                onChange={(e) => setSelectedAssignMemberId(e.target.value)}
                className="w-full p-3.5 rounded-2xl border border-line-2 bg-surface-2 text-xs font-semibold text-fg focus:ring-2 focus:ring-accent/30 focus:outline-none"
              >
                <option value="">-- Choose Member --</option>
                {membersList.map((m) => {
                  const activePlan = m.plans && m.plans.find((p: any) => p.status === "active");
                  const planLabel = activePlan
                    ? `${activePlan.plan_name}${activePlan.sessions_remaining !== null && activePlan.sessions_remaining !== undefined ? ` (${activePlan.sessions_remaining} left)` : ""}`
                    : "No Active Plan";
                  return (
                    <option key={m.id} value={m.id}>
                      {m.full_name} ({m.phone_number || m.email}) — {planLabel}
                    </option>
                  );
                })}
              </select>
            </div>

            {actionError && (
              <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs font-semibold rounded-xl flex items-center justify-between">
                <span>{actionError}</span>
                <button type="button" onClick={() => setActionError(null)} className="text-red-500 hover:text-red-700 font-bold ml-2">✕</button>
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-4 border-t border-line flex-shrink-0">
              <button onClick={() => setShowAssignMemberModal(false)} className="px-6 py-3 border border-line-2 rounded-2xl font-bold text-xs text-fg hover:bg-black/5 transition-all">Cancel</button>
              <button onClick={handleConfirmMemberAssignment} disabled={actionLoading || !selectedAssignMemberId} className="px-7 py-3 bg-accent text-white font-extrabold text-xs rounded-2xl hover:bg-accent-2 transition-all shadow-md shadow-accent/20">
                {actionLoading ? "Assigning..." : "Confirm Booking"}
              </button>
            </div>
          </div>
        </div>
        </Modal>
      )}

      {/* ─── SESSION DETAIL MODAL ─────────────────────────────────────────── */}
      {showSessionDetailModal && selectedSessionForDetail && (
        <Modal>
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-md p-4 sm:p-6">
          <div className="bg-surface rounded-3xl border border-line shadow-2xl max-w-2xl w-full p-7 flex flex-col animate-fade-in space-y-5 max-h-[85dvh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-line pb-4 flex-shrink-0">
              <div>
                <h3 className="text-xl font-extrabold text-fg">Class Session Details</h3>
                <p className="text-xs text-fg-3 mt-0.5 font-medium">Manage session details, bookings, and operations</p>
              </div>
              <button onClick={() => setShowSessionDetailModal(false)} className="w-8 h-8 rounded-full bg-surface-2 hover:bg-accent/10 text-base font-bold text-fg-3 flex items-center justify-center transition-colors">✕</button>
            </div>

            {/* Session Info Grid */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 p-4 bg-surface-2 rounded-2xl border border-line text-xs flex-shrink-0">
              <div>
                <span className="block text-fg-4 font-bold uppercase text-[9px] tracking-wider">Class Title</span>
                <span className="font-extrabold text-fg text-sm">{selectedSessionForDetail.title}</span>
              </div>
              <div>
                <span className="block text-fg-4 font-bold uppercase text-[9px] tracking-wider">Trainer</span>
                <span className="font-bold text-fg">{selectedSessionForDetail.instructor}</span>
              </div>
              <div>
                <span className="block text-fg-4 font-bold uppercase text-[9px] tracking-wider">Date &amp; Time</span>
                <span className="font-bold text-fg">{formatDate(selectedSessionForDetail.class_date)} @ {formatTime(selectedSessionForDetail.class_time)}</span>
              </div>
              <div>
                <span className="block text-fg-4 font-bold uppercase text-[9px] tracking-wider">Room &amp; Capacity</span>
                <span className="font-bold text-fg">{selectedSessionForDetail.location_room} ({sessionBookingCountMap[selectedSessionForDetail.id] || 0} / {selectedSessionForDetail.max_capacity})</span>
              </div>
            </div>

            {/* Booked Members List */}
            <div className="flex-1 overflow-y-auto min-h-[150px] space-y-3">
              <h4 className="text-xs font-bold text-fg-2 uppercase tracking-wider">Booked Members ({bookings.filter(b => b.class_id === selectedSessionForDetail.id && b.booking_status !== 'cancelled').length + trialCountForSession(selectedSessionForDetail.id)})</h4>
              {(() => {
                const sessionBookings = bookings.filter(b => b.class_id === selectedSessionForDetail.id && b.booking_status !== 'cancelled');
                const sessionTrials = visibleTrialsBySession[selectedSessionForDetail.id] || [];
                if (sessionBookings.length === 0 && sessionTrials.length === 0) {
                  return (
                    <div className="py-8 text-center text-xs text-fg-4 bg-surface-2/50 border border-dashed border-line-2 rounded-2xl">
                      No members are booked for this session yet.
                    </div>
                  );
                }
                return (
                  <div className="space-y-2.5">
                    {sessionBookings.map(b => (
                      <div key={b.id} className="p-3 bg-surface border border-line rounded-2xl flex items-center justify-between text-xs shadow-2xs">
                        <div>
                          <p className="font-extrabold text-fg">{b.approved_members?.full_name || "Member"}</p>
                          <p className="text-[10px] text-fg-4 mt-0.5">{b.approved_members?.phone_number || b.approved_members?.email || "No contact info"}</p>
                        </div>
                        <div className="flex items-center gap-2">
                          <select
                            value={b.booking_status}
                            onChange={(e) => handleUpdateBookingStatus(b.id, e.target.value)}
                            className="p-1.5 rounded-lg border border-line-2 bg-surface-2 text-[10px] font-bold text-accent focus:outline-none"
                          >
                            <option value="booked">Booked</option>
                            <option value="confirmed">Confirmed</option>
                            <option value="checked_in">Checked In</option>
                            <option value="completed">Completed</option>
                            <option value="waitlisted">Waitlisted</option>
                            <option value="cancelled">Cancelled</option>
                          </select>
                          <select
                            value={b.attendance_status}
                            onChange={(e) => handleUpdateAttendance(b.id, e.target.value)}
                            className="p-1.5 rounded-lg border border-line-2 bg-surface-2 text-[10px] font-bold text-fg focus:outline-none"
                          >
                            <option value="pending">Pending</option>
                            <option value="present">Present</option>
                            <option value="no_show">No Show</option>
                            <option value="late">Late</option>
                          </select>
                        </div>
                      </div>
                    ))}
                    {sessionTrials.map((t) => (
                      <div key={t.id} className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-2xl flex items-center justify-between text-xs shadow-2xs">
                        <div>
                          <p className="font-extrabold text-fg flex items-center gap-2">
                            {t.full_name}
                            <span className="px-2 py-0.5 rounded-md bg-amber-500 text-white text-[9px] font-extrabold uppercase tracking-wide">Trial Member</span>
                          </p>
                          <p className="text-[10px] text-fg-4 mt-0.5">{t.phone_number || t.email || "No contact info"}</p>
                        </div>
                        <span className="px-2 py-1 rounded-full bg-amber-500/15 text-amber-700 border border-amber-500/30 text-[10px] font-extrabold uppercase">{t.status}</span>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>

            {/* Modal Footer Controls */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-line flex-shrink-0">
              <div className="flex items-center gap-2">
                <button
                  onClick={() => handleOpenEditSession(selectedSessionForDetail)}
                  className="px-4.5 py-2.5 border border-accent/30 text-accent hover:bg-accent/5 rounded-xl font-bold text-xs transition-colors"
                >
                  Edit Session
                </button>
                <button
                  onClick={() => handleDeleteSession(selectedSessionForDetail.id)}
                  className="px-4.5 py-2.5 bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 rounded-xl font-bold text-xs transition-colors"
                >
                  Delete Session
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    handleOpenAssignMember(selectedSessionForDetail);
                    setShowSessionDetailModal(false);
                  }}
                  disabled={selectedSessionForDetail.status === "cancelled"}
                  className="px-5 py-2.5 bg-accent text-white hover:bg-accent-2 rounded-xl font-extrabold text-xs transition-colors disabled:opacity-50"
                >
                  Assign Member
                </button>
                <button
                  onClick={() => setShowSessionDetailModal(false)}
                  className="px-5 py-2.5 border border-line-2 rounded-xl font-bold text-xs text-fg hover:bg-black/5 transition-all"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
        </Modal>
      )}
    </div>
  );
}
