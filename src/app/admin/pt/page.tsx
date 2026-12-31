"use client";

import { useEffect, useState, useCallback, useMemo, useTransition } from "react";
import { useActiveLocation } from "@/lib/useActiveLocation";
import { usePermissions } from "@/lib/usePermissions";
import { useLockBody } from "@/lib/useLockBody";
import { createPortal } from "react-dom";
import { createClient } from "@/lib/supabase/client";

function Modal({ children }: { children: React.ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  if (!mounted) return null;
  return createPortal(children, document.body);
}

// ─── TYPES ───────────────────────────────────────────────────────────────────

interface MemberOption {
  id: string;
  full_name: string;
  email: string;
  phone_number: string;
  ptPlans: {
    id: string;
    plan_name: string;
    sessions_remaining: number;
    sessions_total: number;
    status: string;
  }[];
}

interface PtAssignment {
  id: string;
  member_id: string;
  trainer_name: string;
  start_date: string;
  duration_minutes: number;
  start_time: string;
  recurring_days: number[];
  approved_members?: {
    full_name: string;
    email: string;
    phone_number: string;
  } | null;
}

interface PtSession {
  id: string;
  member_id: string;
  trainer_name: string;
  session_date: string;
  session_time: string;
  duration_minutes: number;
  status: "scheduled" | "completed" | "no-show" | "cancelled";
  purchased_plan_id: string | null;
  approved_members?: {
    full_name: string;
    email: string;
    phone_number: string;
  } | null;
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function getTodayIstString(): string {
  const now = new Date();
  const istDate = new Date(now.getTime() + (IST_OFFSET_MS - (-now.getTimezoneOffset() * 60 * 1000)));
  return istDate.toISOString().split("T")[0];
}

const TIME_SLOTS = [
  "06:00", "07:00", "08:00", "09:00", "10:00", "11:00", "12:00", 
  "13:00", "14:00", "15:00", "16:00", "17:00", "18:00", "19:00", "20:00", "21:00"
];

function formatSlotHour(time24: string): string {
  const [hStr] = time24.split(":");
  const h = parseInt(hStr, 10);
  const ampm = h >= 12 ? "PM" : "AM";
  const displayH = h % 12 || 12;
  return `${displayH}:00 ${ampm}`;
}

interface TrainerOption {
  id: string;
  full_name: string;
  designation: string;
  specialization: string | null;
}

export default function PtSchedulerPage() {
  const [selectedTrainer, setSelectedTrainer] = useState("");
  const [weekOffset, setWeekOffset] = useState(0);

  // Data States
  const [members, setMembers] = useState<MemberOption[]>([]);
  const [assignments, setAssignments] = useState<PtAssignment[]>([]);
  const [sessions, setSessions] = useState<PtSession[]>([]);
  const [trainers, setTrainers] = useState<TrainerOption[]>([]);
  
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Modals state
  const [showBookModal, setShowBookModal] = useState(false);
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [showPtMembersModal, setShowPtMembersModal] = useState(false);

  // Lock background scroll while any dialog is open
  useLockBody(showBookModal || showDetailModal || showPtMembersModal);
  const [selectedSession, setSelectedSession] = useState<PtSession | null>(null);

  // Book Form state — the trainer is chosen here, which is what "assigns"
  // the trainer to the PT package member. There is no separate assign flow.
  const [bookMemberId, setBookMemberId] = useState("");
  const [bookTrainerName, setBookTrainerName] = useState("");
  const [bookOption, setBookOption] = useState<"one" | "weekly" | "all">("one");
  const [bookDate, setBookDate] = useState(getTodayIstString());
  const [bookTime, setBookTime] = useState("10:00");
  const [bookDuration, setBookDuration] = useState(60);
  const [bookWeeks, setBookWeeks] = useState(4);

  // Reschedule Form state
  const [isRescheduling, setIsRescheduling] = useState(false);
  const [reschedDate, setReschedDate] = useState("");
  const [reschedTime, setReschedTime] = useState("");

  // Reassign Form state
  const [isReassigning, setIsReassigning] = useState(false);
  const [reassignTrainer, setReassignTrainer] = useState("");
  const [reassignScope, setReassignScope] = useState<"only" | "all">("only");

  const supabase = createClient();
  const { hasPerm } = usePermissions();
  const [isPending, startTransition] = useTransition();
  // Active branch (server-verified): lists filter to it; new PT records inherit it.
  const { activeLocationId } = useActiveLocation();

  // Scroll lock when modal is open
  const isAnyModalOpen = showBookModal || showDetailModal || showPtMembersModal;
  useEffect(() => {
    document.body.style.overflow = isAnyModalOpen ? "hidden" : "unset";
    return () => { document.body.style.overflow = "unset"; };
  }, [isAnyModalOpen]);

  // ─── LOAD DATA ─────────────────────────────────────────────────────────────
  const loadData = useCallback(async () => {
    try {
      setLoading(true);

      // Fetch approved members and plans (active branch; RLS enforces server-side)
      const loc = activeLocationId;
      let memQ = supabase.from("approved_members").select("id, full_name, email, phone_number, location_id").order("full_name");
      if (loc) memQ = memQ.eq("location_id", loc);
      const { data: memData } = await memQ;
      let plansQ = supabase.from("member_purchased_plans").select("id, approved_member_id, plan_name, sessions_remaining, sessions_total, status").eq("category", "PT Packages").eq("status", "active");
      if (loc) plansQ = plansQ.eq("location_id", loc);
      const { data: plansData } = await plansQ;

      let assignQ = supabase.from("pt_assignments").select("*");
      if (loc) assignQ = assignQ.eq("location_id", loc);
      const { data: assignData } = await assignQ;
      let sessQ = supabase.from("pt_sessions").select("*").order("session_date").order("session_time");
      if (loc) sessQ = sessQ.eq("location_id", loc);
      const { data: sessData } = await sessQ;
      const { data: profilesList } = await supabase.from("profiles").select("id, email");
      const { data: staffData } = await supabase
        .from("staff_members")
        .select("id, full_name, designation, specialization, role, employment_status")
        .eq("employment_status", "Active")
        .order("full_name");

      const trainersData = (staffData || []).filter((s: any) => {
        const role = (s.role || "").toLowerCase();
        const desig = (s.designation || "").toLowerCase();
        const spec = (s.specialization || "").toLowerCase();
        return role.includes("trainer") || desig.includes("trainer") || spec.includes("trainer") || role === "trainer" || desig.includes("instructor") || role.includes("instructor");
      });

      // Lookup maps
      const memberMap: Record<string, any> = {};
      (memData || []).forEach(m => { memberMap[m.id] = m; });

      const profileEmailById: Record<string, string> = {};
      (profilesList || []).forEach(p => {
        if (p.email) profileEmailById[p.id] = p.email.toLowerCase();
      });

      const memberByEmail: Record<string, any> = {};
      (memData || []).forEach(m => {
        if (m.email) memberByEmail[m.email.toLowerCase()] = m;
      });

      // Enrich function for member resolving
      const resolveMember = (id: string) => {
        if (memberMap[id]) return memberMap[id];
        const email = profileEmailById[id];
        if (email) return memberByEmail[email] || null;
        return null;
      };

      const enrichedAssignments = (assignData || []).map(a => ({
        ...a,
        approved_members: resolveMember(a.member_id)
      }));

      const enrichedSessions = (sessData || []).map(s => ({
        ...s,
        approved_members: resolveMember(s.member_id)
      }));

      const membersWithOptions = (memData || []).map(m => {
        const plans = (plansData || []).filter(p => p.approved_member_id === m.id);
        return {
          ...m,
          ptPlans: plans
        };
      });

      startTransition(() => {
        setMembers(membersWithOptions as MemberOption[]);
        setAssignments(enrichedAssignments as PtAssignment[]);
        setSessions(enrichedSessions as PtSession[]);
        setTrainers((trainersData || []) as TrainerOption[]);
        setLoading(false);
      });
    } catch (err) {
      console.error("loadData error:", err);
      setLoading(false);
    }
  }, [supabase, activeLocationId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Set default selected trainer once loaded
  useEffect(() => {
    if (trainers.length > 0 && !selectedTrainer) {
      setSelectedTrainer(trainers[0].full_name);
    }
  }, [trainers, selectedTrainer]);

  // Keep the book form's trainer in sync with the loaded staff list.
  useEffect(() => {
    if (trainers.length === 0) {
      setBookTrainerName("");
      return;
    }
    if (!bookTrainerName || !trainers.some(t => t.full_name === bookTrainerName)) {
      setBookTrainerName(selectedTrainer || trainers[0].full_name);
    }
  }, [trainers, selectedTrainer, bookTrainerName]);

  // Drop a picked member that is no longer in the (branch-filtered) list,
  // so a booking can never be tagged from a stale record again.
  useEffect(() => {
    if (bookMemberId && members.length > 0 && !members.some(m => m.id === bookMemberId)) {
      setBookMemberId("");
    }
  }, [members, bookMemberId]);

  // Realtime (debounced: bursts coalesce into one reload)
  useEffect(() => {
    let reloadTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleReload = () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => loadData(), 2500);
    };
    const channel = supabase
      .channel("pt-realtime")
      .on("postgres_changes", { event: "*", schema: "public", table: "pt_assignments" }, () => scheduleReload())
      .on("postgres_changes", { event: "*", schema: "public", table: "pt_sessions" }, () => scheduleReload())
      .on("postgres_changes", { event: "*", schema: "public", table: "member_purchased_plans" }, () => scheduleReload())
      .on("postgres_changes", { event: "*", schema: "public", table: "staff_members" }, () => scheduleReload())
      .subscribe();

    return () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      supabase.removeChannel(channel);
    };
  }, [supabase, loadData]);

  // ─── WEEK DAYS COMPUTATION ───────────────────────────────────────────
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
      const isoDate = d.toISOString().split("T")[0];
      const dayName = d.toLocaleDateString("en-US", { weekday: "short" });
      const dayNum = d.getDate();
      const isToday = isoDate === todayIso;
      days.push({ isoDate, dayName, dayNum, isToday, fullDate: d });
    }
    return days;
  }, [weekOffset]);

  const weekHeaderDateRange = useMemo(() => {
    if (currentWeekDays.length === 0) return "";
    const start = currentWeekDays[0].fullDate.toLocaleDateString("en-IN", { month: "short", day: "numeric" });
    const end = currentWeekDays[6].fullDate.toLocaleDateString("en-IN", { month: "short", day: "numeric", year: "numeric" });
    return `${start} – ${end}`;
  }, [currentWeekDays]);

  // ─── ACTIONS ───────────────────────────────────────────────────────────────

  // Minutes-from-midnight for a "HH:MM" / "HH:MM:SS" value, tolerant of the
  // "09:00:00+05:30" shape Postgres TIME columns round-trip through.
  function toMinutes(time: string): number {
    const parts = (time || "").trim().split(":");
    const h = parseInt(parts[0], 10) || 0;
    const m = parseInt(parts[1], 10) || 0;
    return h * 60 + m;
  }

  function overlaps(aStart: number, aMin: number, bStart: number, bMin: number) {
    return aStart < bStart + bMin && bStart < aStart + aMin;
  }

  // Find an existing live session for the same trainer that clashes with the
  // proposed slot. Returns a human-readable reason, or null when the slot is free.
  function findTrainerConflict(
    trainer: string,
    dateStr: string,
    minutes: number,
    duration: number,
    excludeSessionId?: string
  ): string | null {
    for (const s of sessions) {
      if (s.id === excludeSessionId) continue;
      if (s.status !== "scheduled") continue;
      if (s.trainer_name !== trainer) continue;
      if (s.session_date !== dateStr) continue;
      if (overlaps(toMinutes(s.session_time), s.duration_minutes || 60, minutes, duration)) {
        const m = members.find((mm) => mm.id === s.member_id);
        return `${trainer} already has a session at ${s.session_time.substring(0, 5)} with ${m?.full_name || "another member"} on this date.`;
      }
    }
    return null;
  }

  const handleBookIndividualSession = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionError(null);

    if (!bookMemberId) {
      setActionError("Please select a member.");
      return;
    }
    if (!bookTrainerName) {
      setActionError("Please select a trainer from staff.");
      return;
    }

    const member = members.find(m => m.id === bookMemberId);
    const activePlan = member?.ptPlans[0];
    if (!activePlan || activePlan.sessions_remaining <= 0) {
      setActionError("Member does not have an active PT Package or remaining sessions.");
      return;
    }

    // Fresh branch verification (never trust possibly-stale list state).
    const { data: freshBookMember } = await supabase
      .from("approved_members")
      .select("id, location_id")
      .eq("id", bookMemberId)
      .maybeSingle();
    const freshBookBranch = (freshBookMember as any)?.location_id || null;
    if (!freshBookMember) {
      setActionError("Selected member was not found in this branch. Reload the page and pick the member again.");
      return;
    }
    if (activeLocationId && freshBookBranch && freshBookBranch !== activeLocationId) {
      setActionError("This member belongs to another branch. Switch branch first, then book again.");
      return;
    }
    const bookBranch = freshBookBranch || activeLocationId || null;

    // Build the concrete list of slots this booking will create, then reject
    // the whole booking on any clash (rather than half-creating it).
    const requestedCount = bookOption === "one" ? 1 : bookOption === "weekly" ? bookWeeks : activePlan.sessions_remaining;
    if (requestedCount > activePlan.sessions_remaining) {
      setActionError(`Member only has ${activePlan.sessions_remaining} sessions left in their plan, but this booking needs ${requestedCount}.`);
      return;
    }

    const baseDate = new Date(bookDate + "T00:00:00");
    const slotDates: string[] = [];
    for (let i = 0; i < requestedCount; i++) {
      const d = new Date(baseDate);
      d.setDate(baseDate.getDate() + i * 7);
      slotDates.push(d.toISOString().split("T")[0]);
    }

    const slotMinutes = toMinutes(bookTime);
    for (const d of slotDates) {
      const clash = findTrainerConflict(bookTrainerName, d, slotMinutes, bookDuration);
      if (clash) {
        setActionError(clash);
        return;
      }
    }

    setActionLoading(true);

    // Assigning the trainer to the member is a side effect of booking, not a
    // separate action — this is what "assign trainer" now means.
    // One assignment per member (pt_assignments.member_id is UNIQUE), so the
    // conflict target must be member_id. Without it PostgREST targets the
    // primary key, tries to INSERT a second row, and the member hits
    // "duplicate key value violates unique constraint pt_assignments_member_id_key".
    const { error: assignErr } = await supabase.from("pt_assignments").upsert({
      member_id: bookMemberId,
      trainer_name: bookTrainerName,
      start_date: slotDates[0],
      duration_minutes: bookDuration,
      start_time: bookTime,
      recurring_days: bookOption === "weekly" ? [new Date(baseDate).getDay()] : [],
      ...(bookBranch ? { location_id: bookBranch } : {}),
    }, { onConflict: "member_id" });
    if (assignErr) {
      setActionError("Failed to save trainer assignment: " + assignErr.message);
      setActionLoading(false);
      return;
    }

    const sessionInserts = slotDates.map((d) => ({
      member_id: bookMemberId,
      trainer_name: bookTrainerName,
      session_date: d,
      session_time: bookTime,
      duration_minutes: bookDuration,
      status: "scheduled",
      purchased_plan_id: activePlan.id,
      ...(bookBranch ? { location_id: bookBranch } : {}),
    }));

    const { data: insertedBooked, error: sessErr } = await supabase.from("pt_sessions").insert(sessionInserts).select("id");
    if (sessErr) {
      setActionError("Failed to book session: " + sessErr.message);
      setActionLoading(false);
      return;
    }

    // Confirm the new rows are actually visible under the current branch
    // filter — never report success for invisible sessions again.
    if (activeLocationId && insertedBooked) {
      const newIds = insertedBooked.map((s: any) => s.id);
      const { data: visibleRows } = await supabase.from("pt_sessions").select("id").in("id", newIds);
      if ((visibleRows || []).length !== newIds.length) {
        setActionError(
          "Session was saved but is not visible in this branch view. Reload the page; if it still doesn't appear, the member may belong to another branch."
        );
        setActionLoading(false);
        loadData();
        return;
      }
    }

    // Deduct count
    const { error: planErr } = await supabase.from("member_purchased_plans")
      .update({ sessions_remaining: Math.max(0, activePlan.sessions_remaining - requestedCount) })
      .eq("id", activePlan.id);

    // Notify member via WhatsApp confirmation hook
    if (insertedBooked && insertedBooked.length > 0) {
      try {
        const sessionIds = insertedBooked.map((s: any) => s.id);
        fetch("/api/admin/pt/notify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionIds }),
        }).catch((err) => console.warn("[PT Notify] Warning:", err));
      } catch (notifyErr) {
        console.warn("[PT Notify] Non-fatal notify error:", notifyErr);
      }
    }

    setActionLoading(false);
    if (planErr) {
      setActionError("Booked session, but failed to deduct sessions remaining: " + planErr.message);
    } else {
      setActionSuccess(
        requestedCount === 1
          ? `Booked 1 PT session with ${bookTrainerName}.`
          : `Booked ${requestedCount} PT sessions with ${bookTrainerName}.`
      );
      setShowBookModal(false);
      loadData();
    }
  };

  const handleUpdateStatus = async (status: "completed" | "no-show" | "cancelled") => {
    if (!selectedSession) return;
    setActionLoading(true);
    setActionError(null);

    const { error } = await supabase.from("pt_sessions").update({ status }).eq("id", selectedSession.id);
    
    // If cancelled, return session credit
    if (!error && status === "cancelled" && selectedSession.purchased_plan_id) {
      const plan = members.flatMap(m => m.ptPlans).find(p => p.id === selectedSession.purchased_plan_id);
      if (plan) {
        await supabase.from("member_purchased_plans")
          .update({ sessions_remaining: plan.sessions_remaining + 1 })
          .eq("id", plan.id);
      }
    }

    setActionLoading(false);
    if (error) {
      setActionError("Failed to update status: " + error.message);
    } else {
      setActionSuccess(`Session marked as ${status}!`);
      setShowDetailModal(false);
      loadData();
    }
  };

  const handleReschedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSession || !reschedDate || !reschedTime) return;

    setActionLoading(true);
    setActionError(null);

    const { error } = await supabase.from("pt_sessions").update({
      session_date: reschedDate,
      session_time: reschedTime
    }).eq("id", selectedSession.id);

    setActionLoading(false);
    if (error) {
      setActionError("Failed to reschedule: " + error.message);
    } else {
      try {
        fetch("/api/admin/pt/notify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: selectedSession.id }),
        }).catch((err) => console.warn("[PT Reschedule Notify] Warning:", err));
      } catch (_) {}

      setActionSuccess("Session rescheduled successfully!");
      setIsRescheduling(false);
      setShowDetailModal(false);
      loadData();
    }
  };

  const handleReassign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSession) return;

    setActionLoading(true);
    setActionError(null);

    if (reassignScope === "only") {
      const { error } = await supabase.from("pt_sessions").update({
        trainer_name: reassignTrainer
      }).eq("id", selectedSession.id);

      setActionLoading(false);
      if (error) {
        setActionError("Failed to reassign: " + error.message);
      } else {
        setActionSuccess("Session reassigned successfully!");
        setIsReassigning(false);
        setShowDetailModal(false);
        loadData();
      }
    } else {
      // This and all upcoming sessions for this member with this trainer
      const { error } = await supabase.from("pt_sessions").update({
        trainer_name: reassignTrainer
      })
      .eq("member_id", selectedSession.member_id)
      .eq("trainer_name", selectedSession.trainer_name)
      .gte("session_date", selectedSession.session_date);

      // Also update the master trainer assignment
      await supabase.from("pt_assignments").update({
        trainer_name: reassignTrainer
      }).eq("member_id", selectedSession.member_id);

      setActionLoading(false);
      if (error) {
        setActionError("Failed to reassign sessions: " + error.message);
      } else {
        setActionSuccess("All upcoming sessions reassigned successfully!");
        setIsReassigning(false);
        setShowDetailModal(false);
        loadData();
      }
    }
  };

  // Filter sessions for selected trainer
  const filteredSessions = useMemo(() => {
    return sessions.filter(s => s.trainer_name === selectedTrainer);
  }, [sessions, selectedTrainer]);

  const ptMembers = useMemo(() => {
    return members.filter(m => m.ptPlans.length > 0);
  }, [members]);

  return (
    <div className="space-y-8 animate-fade-in font-sans pb-12 min-w-0 max-w-full overflow-hidden">
      {/* Header Bar */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl sm:text-4xl font-extrabold text-fg tracking-tight">
            PT <span className="text-accent">Scheduler</span>
          </h1>
          <p className="text-sm text-fg-3 mt-1.5 font-medium">
            Manage personal training trainer calendars, session bookings, and status tracking
          </p>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          {/* Trainer Selector */}
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-fg-3 uppercase tracking-wider">Trainer:</span>
            <select
              value={selectedTrainer}
              onChange={(e) => setSelectedTrainer(e.target.value)}
              className="p-2 rounded-lg border border-line-2 bg-surface text-[11px] font-bold text-accent focus:outline-none"
            >
              {trainers.map(t => <option key={t.id} value={t.full_name}>{t.full_name}</option>)}
              {trainers.length === 0 && <option value="" disabled>No trainers found</option>}
            </select>
          </div>

          <button
            onClick={() => setShowPtMembersModal(true)}
            className="px-4 py-3 rounded-2xl bg-surface border border-line-2 text-fg text-xs font-bold hover:bg-hover shadow-xs"
          >
            PT Members ({ptMembers.length})
          </button>

          <button
            onClick={() => {
              setBookMemberId("");
              setBookOption("one");
              setBookWeeks(4);
              setBookDate(getTodayIstString());
              setActionError(null);
              setActionSuccess(null);
              setShowBookModal(true);
            }}
            className="px-5 py-3 rounded-2xl bg-accent text-white text-xs font-bold hover:bg-accent-2 shadow-md shadow-accent/25 flex items-center gap-1.5"
          >
            <span>+</span> Book Session
          </button>
        </div>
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

      {/* Weekly Calendar View */}
      <div className="bg-surface rounded-3xl border border-line shadow-md">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 p-4 sm:p-5 border-b border-line bg-surface-2/60 rounded-t-3xl">
          <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
            <button
              onClick={() => setWeekOffset(prev => prev - 1)}
              className="px-3 py-2 rounded-xl border border-line-2 bg-surface text-xs font-bold text-fg hover:bg-hover"
            >
              &larr; Prev
            </button>
            <button
              onClick={() => setWeekOffset(0)}
              className="px-4 py-2 rounded-xl bg-accent text-white font-bold text-xs hover:bg-accent-2"
            >
              Today
            </button>
            <button
              onClick={() => setWeekOffset(prev => prev + 1)}
              className="px-3 py-2 rounded-xl border border-line-2 bg-surface text-xs font-bold text-fg hover:bg-hover"
            >
              Next &rarr;
            </button>
            <span className="text-xs sm:text-sm font-extrabold text-fg w-full sm:w-auto sm:ml-2">{weekHeaderDateRange}</span>
          </div>
          <span className="text-xs font-bold text-accent bg-accent/10 px-3 py-1 rounded-lg self-start sm:self-auto">
            Active Schedule for {selectedTrainer}
          </span>
        </div>

        <div className="overflow-x-auto">
          <div className="min-w-[800px]">
            {/* Week Header */}
            <div className="grid grid-cols-[90px_repeat(7,1fr)] border-b border-line text-center text-xs font-bold bg-surface-2/30">
              <div className="p-3.5 border-r border-line text-fg-4">Time</div>
              {currentWeekDays.map(day => (
                <div key={day.isoDate} className={`p-3.5 border-r border-line last:border-r-0 flex flex-col items-center justify-center ${day.isToday ? "bg-accent/5 text-accent" : "text-fg"}`}>
                  <span className="uppercase text-[10px] text-opacity-65 tracking-wider">{day.dayName}</span>
                  <span className="text-base font-black mt-0.5">{day.dayNum}</span>
                </div>
              ))}
            </div>

            {/* Time Slot Rows */}
            <div className="divide-y divide-line">
              {TIME_SLOTS.map(slot => {
                const hourPrefix = slot.substring(0, 2);
                return (
                  <div key={slot} className="grid grid-cols-[90px_repeat(7,1fr)] min-h-[90px]">
                    <div className="p-3 text-[11px] font-bold text-fg-5 border-r border-line bg-surface-2/30 text-center flex items-center justify-center">
                      {formatSlotHour(slot)}
                    </div>

                    {currentWeekDays.map(day => {
                      const matched = filteredSessions.filter(s => s.session_date === day.isoDate && s.session_time.startsWith(hourPrefix));
                      return (
                        <div key={day.isoDate} className="p-2 border-r border-line last:border-r-0 relative hover:bg-surface-2/50 transition-colors">
                          <div className="space-y-1.5 h-full">
                            {matched.map(s => {
                              let statusColor = "bg-accent text-white border-white/20";
                              if (s.status === "completed") statusColor = "bg-emerald-600 text-white border-white/20";
                              if (s.status === "no-show") statusColor = "bg-amber-600 text-white border-white/20";
                              if (s.status === "cancelled") statusColor = "bg-red-500/80 line-through opacity-85 text-white border-white/20";

                              return (
                                <div
                                  key={s.id}
                                  onClick={() => {
                                    setSelectedSession(s);
                                    setIsRescheduling(false);
                                    setIsReassigning(false);
                                    setShowDetailModal(true);
                                  }}
                                  className={`p-2.5 rounded-2xl text-[10px] font-extrabold shadow-sm border cursor-pointer hover:scale-[1.02] transition-transform ${statusColor}`}
                                >
                                  <p className="line-clamp-1">{s.approved_members?.full_name || "Member"}</p>
                                  <p className="opacity-75 mt-0.5">{s.session_time.substring(0, 5)} ({s.duration_minutes}m)</p>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* ─── BOOK INDIVIDUAL SESSION MODAL ────────────────────────────────── */}
      {showBookModal && (
        <Modal>
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-md p-4 sm:p-6">
          <div className="bg-surface rounded-3xl border border-line shadow-2xl max-w-lg w-full p-7 flex flex-col animate-fade-in space-y-4 max-h-[85dvh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-line pb-4">
              <div>
                <h3 className="text-xl font-extrabold text-fg">Book PT Session</h3>
                <p className="text-xs text-fg-4 mt-0.5">Pick the trainer — this assigns them to the member and books the session</p>
              </div>
              <button onClick={() => setShowBookModal(false)} className="w-8 h-8 rounded-full bg-surface-2 hover:bg-accent/10 text-base font-bold text-fg-3 flex items-center justify-center transition-colors">✕</button>
            </div>

            <form onSubmit={handleBookIndividualSession} className="space-y-4">
              {/* Member Selector */}
              <div>
                <label className="block text-[11px] font-bold text-fg-3 uppercase tracking-wider mb-1.5">Select Member (Must have active PT Package) *</label>
                <select
                  required
                  value={bookMemberId}
                  onChange={(e) => setBookMemberId(e.target.value)}
                  className="w-full p-3 rounded-2xl border border-line-2 bg-surface-2 text-xs font-semibold text-fg focus:ring-2 focus:ring-accent/30 focus:outline-none"
                >
                  <option value="">-- Choose Member --</option>
                  {members.map(m => {
                    const plan = m.ptPlans[0];
                    const label = plan ? `${plan.plan_name} (${plan.sessions_remaining} left)` : "No PT Package";
                    return (
                      <option key={m.id} value={m.id} disabled={!plan || plan.sessions_remaining <= 0}>
                        {m.full_name} — {label}
                      </option>
                    );
                  })}
                </select>
              </div>

              {/* Trainer Select — from staff */}
              <div>
                <label className="block text-[11px] font-bold text-fg-3 uppercase tracking-wider mb-1.5">Assign Trainer *</label>
                <select
                  required
                  value={bookTrainerName}
                  onChange={(e) => {
                    setBookTrainerName(e.target.value);
                    setSelectedTrainer(e.target.value);
                  }}
                  className="w-full p-3 rounded-2xl border border-line-2 bg-surface-2 text-xs font-semibold text-fg focus:ring-2 focus:ring-accent/30 focus:outline-none"
                >
                  <option value="">-- Choose Trainer --</option>
                  {trainers.length === 0 && <option value="" disabled>No trainers found in staff</option>}
                  {trainers.map(t => <option key={t.id} value={t.full_name}>{t.full_name}{t.specialization ? ` — ${t.specialization}` : ""}</option>)}
                </select>
                {bookMemberId && (() => {
                  const current = assignments.find(a => a.member_id === bookMemberId);
                  return current ? (
                    <p className="text-[11px] text-fg-4 mt-1.5">
                      Currently assigned to <span className="font-bold text-accent">{current.trainer_name}</span>. Choosing a different trainer here switches them over.
                    </p>
                  ) : (
                    <p className="text-[11px] text-fg-4 mt-1.5">This member has no trainer yet — the one you pick gets assigned.</p>
                  );
                })()}
              </div>

              {/* Book Option Choice */}
              <div>
                <label className="block text-[11px] font-bold text-fg-3 uppercase tracking-wider mb-2">Booking Option *</label>
                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex items-center gap-2 text-xs font-bold text-fg cursor-pointer">
                    <input type="radio" name="bookOption" checked={bookOption === "one"} onChange={() => setBookOption("one")} className="w-4 h-4 accent-accent" />
                    One Session
                  </label>
                  <label className="flex items-center gap-2 text-xs font-bold text-fg cursor-pointer">
                    <input type="radio" name="bookOption" checked={bookOption === "weekly"} onChange={() => setBookOption("weekly")} className="w-4 h-4 accent-accent" />
                    Weekly x
                  </label>
                  <label className="flex items-center gap-2 text-xs font-bold text-fg cursor-pointer">
                    <input type="radio" name="bookOption" checked={bookOption === "all"} onChange={() => setBookOption("all")} className="w-4 h-4 accent-accent" />
                    All Remaining
                  </label>
                </div>
              </div>

              {bookOption === "weekly" && (
                <div className="flex items-center gap-3">
                  <span className="text-[11px] font-bold text-fg-3 uppercase tracking-wider">Repeat for</span>
                  <input
                    type="number"
                    min="1"
                    max="24"
                    value={bookWeeks}
                    onChange={(e) => setBookWeeks(Math.max(1, Math.min(24, Number(e.target.value) || 1)))}
                    className="w-16 p-2 bg-surface-2 border border-line-2 rounded-lg text-center font-extrabold text-xs text-fg focus:outline-none"
                  />
                  <span className="text-[11px] font-bold text-fg-3">weeks, same weekday</span>
                </div>
              )}

              {/* Date & Time & Duration */}
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="block text-[11px] font-bold text-fg-3 uppercase tracking-wider mb-1.5">Date *</label>
                  <input type="date" required value={bookDate} onChange={(e) => setBookDate(e.target.value)} className="w-full p-2.5 rounded-xl border border-line-2 bg-surface-2 text-xs font-semibold text-fg" />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-fg-3 uppercase tracking-wider mb-1.5">Time *</label>
                  <input type="time" required value={bookTime} onChange={(e) => setBookTime(e.target.value)} className="w-full p-2.5 rounded-xl border border-line-2 bg-surface-2 text-xs font-semibold text-fg" />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-fg-3 uppercase tracking-wider mb-1.5">Duration (mins)</label>
                <input type="number" min="15" step="15" value={bookDuration} onChange={(e) => setBookDuration(Math.max(15, Number(e.target.value) || 60))} className="w-full p-2.5 rounded-xl border border-line-2 bg-surface-2 text-xs font-semibold text-fg" />
              </div>

              {(() => {
                const plan = members.find(m => m.id === bookMemberId)?.ptPlans[0];
                if (!plan) return null;
                const count = bookOption === "one" ? 1 : bookOption === "weekly" ? bookWeeks : plan.sessions_remaining;
                const over = count > plan.sessions_remaining;
                return (
                  <div className={`text-[11px] font-bold px-3 py-2 rounded-xl border ${over ? "bg-red-500/10 border-red-400/30 text-red-600" : "bg-accent/10 border-accent/20 text-accent"}`}>
                    Will book {count} session{count === 1 ? "" : "s"} — {plan.sessions_remaining - count}/{plan.sessions_total} will remain.
                  </div>
                );
              })()}

              {/* Actions */}
              <div className="flex items-center justify-end gap-3 pt-4 border-t border-line">
                <button type="button" onClick={() => setShowBookModal(false)} className="px-5 py-2.5 border border-line-2 rounded-xl font-bold text-xs text-fg hover:bg-black/5">Cancel</button>
                <button type="submit" disabled={actionLoading || !bookMemberId || !bookTrainerName} className="px-6 py-2.5 bg-accent text-white font-extrabold text-xs rounded-xl hover:bg-accent-2 disabled:opacity-50">Book Session</button>
              </div>
            </form>
          </div>
        </div>
        </Modal>
      )}

      {/* ─── SESSION DETAIL MODAL (UPDATE/REASSIGN/RESCHEDULE) ───────────── */}
      {showDetailModal && selectedSession && (
        <Modal>
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-md p-4 sm:p-6">
          <div className="bg-surface rounded-3xl border border-line shadow-2xl max-w-lg w-full p-7 flex flex-col animate-fade-in space-y-5 max-h-[85dvh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-line pb-4 flex-shrink-0">
              <div>
                <h3 className="text-xl font-extrabold text-fg">PT Session Details</h3>
                <p className="text-xs text-fg-3 mt-0.5 font-medium">Manage this personal training session appointment</p>
              </div>
              <button onClick={() => setShowDetailModal(false)} className="w-8 h-8 rounded-full bg-surface-2 hover:bg-accent/10 text-base font-bold text-fg-3 flex items-center justify-center transition-colors">✕</button>
            </div>

            {/* Session Info card */}
            <div className="bg-surface-2 p-4 rounded-2xl border border-line text-xs space-y-1.5">
              <p className="font-extrabold text-base text-fg">{selectedSession.approved_members?.full_name || "Member"}</p>
              <p className="text-fg-2 font-semibold">Trainer: {selectedSession.trainer_name}</p>
              <p className="text-fg-2 font-semibold">Date &amp; Time: {selectedSession.session_date} @ {selectedSession.session_time.substring(0, 5)} ({selectedSession.duration_minutes} mins)</p>
              <p className="font-bold">
                Status: 
                <span className={`ml-1.5 px-2 py-0.5 rounded-lg text-[10px] uppercase font-black ${
                  selectedSession.status === "completed" ? "bg-emerald-100 text-emerald-800" :
                  selectedSession.status === "no-show" ? "bg-amber-100 text-amber-800" :
                  selectedSession.status === "cancelled" ? "bg-red-100 text-red-800" :
                  "bg-purple-100 text-purple-800"
                }`}>
                  {selectedSession.status}
                </span>
              </p>
            </div>

            {/* Reschedule Subsection */}
            {isRescheduling ? (
              <form onSubmit={handleReschedule} className="p-4 bg-surface-2 rounded-2xl border border-accent/20 space-y-3">
                <h4 className="text-xs font-bold text-accent uppercase tracking-wider">Reschedule Appointment</h4>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] font-bold text-fg-4 uppercase tracking-wider mb-1">New Date *</label>
                    <input type="date" required value={reschedDate} onChange={(e) => setReschedDate(e.target.value)} className="w-full p-2 bg-surface border border-line-2 rounded-xl text-xs" />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-fg-4 uppercase tracking-wider mb-1">New Time *</label>
                    <input type="time" required value={reschedTime} onChange={(e) => setReschedTime(e.target.value)} className="w-full p-2 bg-surface border border-line-2 rounded-xl text-xs" />
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2 pt-2">
                  <button type="button" onClick={() => setIsRescheduling(false)} className="px-3.5 py-1.5 border border-line-2 rounded-lg text-[10px] font-bold">Cancel</button>
                  <button type="submit" disabled={actionLoading} className="px-4 py-1.5 bg-accent text-white rounded-lg text-[10px] font-bold">Save Change</button>
                </div>
              </form>
            ) : isReassigning ? (
              <form onSubmit={handleReassign} className="p-4 bg-surface-2 rounded-2xl border border-accent/20 space-y-3">
                <h4 className="text-xs font-bold text-accent uppercase tracking-wider">Reassign Trainer</h4>
                <div>
                  <label className="block text-[10px] font-bold text-fg-4 uppercase tracking-wider mb-1">Choose New Trainer *</label>
                  <select
                    value={reassignTrainer}
                    onChange={(e) => setReassignTrainer(e.target.value)}
                    className="w-full p-2 bg-surface border border-line-2 rounded-xl text-[11px] font-bold text-accent"
                  >
                    {trainers.filter(t => t.full_name !== selectedSession.trainer_name).map(t => <option key={t.id} value={t.full_name}>{t.full_name}{t.specialization ? ` — ${t.specialization}` : ""}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-fg-4 uppercase tracking-wider mb-2">Scope of Reassignment</label>
                  <div className="flex items-center gap-4 text-[11px] font-bold text-fg">
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input type="radio" name="reassignScope" checked={reassignScope === "only"} onChange={() => setReassignScope("only")} className="w-3.5 h-3.5 accent-accent" />
                      Only this session
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input type="radio" name="reassignScope" checked={reassignScope === "all"} onChange={() => setReassignScope("all")} className="w-3.5 h-3.5 accent-accent" />
                      This &amp; all upcoming
                    </label>
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2 pt-2">
                  <button type="button" onClick={() => setIsReassigning(false)} className="px-3.5 py-1.5 border border-line-2 rounded-lg text-[10px] font-bold">Cancel</button>
                  <button type="submit" disabled={actionLoading} className="px-4 py-1.5 bg-accent text-white rounded-lg text-[10px] font-bold">Confirm Reassign</button>
                </div>
              </form>
            ) : (
              <div className="flex flex-wrap gap-2 justify-center py-2 bg-surface-2 border border-line rounded-2xl">
                {selectedSession.status === "scheduled" && (
                  <>
                    <button
                      onClick={() => handleUpdateStatus("completed")}
                      className="px-4 py-2 bg-emerald-600 text-white rounded-xl text-xs font-bold hover:bg-emerald-700 shadow-xs"
                    >
                      Mark Complete
                    </button>
                    <button
                      onClick={() => handleUpdateStatus("no-show")}
                      className="px-4 py-2 bg-amber-600 text-white rounded-xl text-xs font-bold hover:bg-amber-700 shadow-xs"
                    >
                      Mark No-show
                    </button>
                    {hasPerm("pt.edit") && (
                    <button
                      onClick={() => {
                        setReschedDate(selectedSession.session_date);
                        setReschedTime(selectedSession.session_time);
                        setIsRescheduling(true);
                      }}
                      className="px-4 py-2 bg-blue-600 text-white rounded-xl text-xs font-bold hover:bg-blue-700 shadow-xs"
                    >
                      Reschedule
                    </button>
                    )}
                    {hasPerm("pt.assign") && (
                    <button
                      onClick={() => {
                        setReassignTrainer(trainers.find(t => t.full_name !== selectedSession.trainer_name)?.full_name || "");
                        setReassignScope("only");
                        setIsReassigning(true);
                      }}
                      className="px-4 py-2 bg-indigo-600 text-white rounded-xl text-xs font-bold hover:bg-indigo-700 shadow-xs"
                    >
                      Change Trainer
                    </button>
                    )}
                    {hasPerm("pt.cancel") && (
                    <button
                      onClick={() => handleUpdateStatus("cancelled")}
                      className="px-4 py-2 bg-red-600 text-white rounded-xl text-xs font-bold hover:bg-red-700 shadow-xs"
                    >
                      Cancel Session
                    </button>
                    )}
                  </>
                )}
                {selectedSession.status !== "scheduled" && (
                  <p className="text-xs text-fg-3 font-semibold py-2">
                    Cannot modify a session that is already {selectedSession.status}.
                  </p>
                )}
              </div>
            )}

            <div className="flex items-center justify-end pt-3 border-t border-line">
              <button onClick={() => setShowDetailModal(false)} className="px-5 py-2.5 border border-line-2 rounded-xl font-bold text-xs text-fg hover:bg-black/5">Close</button>
            </div>
          </div>
        </div>
        </Modal>
      )}

      {/* ─── PT MEMBERS LIST MODAL ─────────────────────────────────────── */}
      {showPtMembersModal && (
        <Modal>
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-md p-4 sm:p-6">
          <div className="bg-surface rounded-3xl border border-line shadow-2xl max-w-lg w-full p-6 flex flex-col animate-fade-in space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-line pb-4 flex-shrink-0">
              <div>
                <h3 className="text-xl font-extrabold text-fg">PT Members — All PT Packages</h3>
                <p className="text-xs text-fg-3 mt-0.5">{ptMembers.length} members with active PT package</p>
              </div>
              <button onClick={() => setShowPtMembersModal(false)} className="w-8 h-8 rounded-full bg-surface-2 hover:bg-accent/10 text-base font-bold text-fg-3 flex items-center justify-center transition-colors">✕</button>
            </div>
            <div className="space-y-2">
              {ptMembers.length === 0 ? (
                <p className="text-xs text-fg-4 text-center py-8">No PT members found.</p>
              ) : (
                ptMembers.map(m => {
                  const plan = m.ptPlans[0];
                  const assigned = assignments.find(a => a.member_id === m.id);
                  return (
                    <div key={m.id} className="flex items-center justify-between p-3 rounded-2xl border border-line bg-surface-2">
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-fg truncate">{m.full_name}</p>
                        <p className="text-xs text-fg-3 truncate">{plan?.plan_name || "PT Package"}</p>
                        <p className="text-xs text-fg-4 truncate">
                          {m.email} • {m.phone_number}
                        </p>
                        <p className="text-xs mt-1 truncate">
                          <span className="text-fg-4">Trainer: </span>
                          <span className={assigned ? "font-bold text-accent" : "text-fg-5 italic"}>
                            {assigned ? assigned.trainer_name : "not assigned yet"}
                          </span>
                        </p>
                      </div>
                      <span className="text-xs font-bold text-accent bg-accent/10 px-2.5 py-1 rounded-full flex-shrink-0 ml-3">
                        {plan ? `${plan.sessions_remaining}/${plan.sessions_total}` : "—"}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
            <div className="flex justify-end pt-3 border-t border-line">
              <button onClick={() => setShowPtMembersModal(false)} className="px-5 py-2.5 border border-line-2 rounded-xl font-bold text-xs text-fg hover:bg-black/5">Close</button>
            </div>
          </div>
        </div>
        </Modal>
      )}
    </div>
  );
}
