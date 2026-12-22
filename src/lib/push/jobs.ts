import type { SupabaseClient } from "@supabase/supabase-js";
import { getNotificationSettings } from "./settings";
import { sendPushToAdmins } from "./service";

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function getIstDateInfo(offsetDays = 0): { dateStr: string; hourIst: number } {
  const istNow = new Date(Date.now() + IST_OFFSET_MS);
  const hourIst = istNow.getUTCHours();
  const shifted = new Date(istNow);
  shifted.setUTCDate(shifted.getUTCDate() + offsetDays);
  return {
    dateStr: shifted.toISOString().split("T")[0],
    hourIst,
  };
}

async function claimDispatchKey(
  supabase: SupabaseClient,
  dispatchKey: string,
  notificationType: string,
  locationId: string | null,
  dispatchDate: string,
  metadata?: Record<string, any>
): Promise<boolean> {
  const { error } = await supabase.from("notification_dispatch_log").insert({
    dispatch_key: dispatchKey,
    notification_type: notificationType,
    location_id: locationId,
    dispatch_date: dispatchDate,
    metadata: metadata || null,
  });

  if (!error) return true;
  if (error.code === "23505") return false; // Already dispatched today
  console.warn("[PUSH JOBS] Dispatch log error:", error.message);
  return false;
}

async function isAlreadyDispatched(
  supabase: SupabaseClient,
  dispatchKey: string
): Promise<boolean> {
  const { data } = await supabase
    .from("notification_dispatch_log")
    .select("dispatch_key")
    .eq("dispatch_key", dispatchKey)
    .maybeSingle();
  return Boolean(data);
}

/**
 * Checks whether tomorrow (IST) has 0 scheduled classes per active location.
 * Intended to fire the day before (via Vercel Cron in evening IST, or afternoon+ dashboard fallback)
 * so admins get notified in time to schedule tomorrow's classes.
 */
export async function runTomorrowClassesCheck(
  supabase: SupabaseClient,
  options: { enforceAfternoonWindow?: boolean } = {}
) {
  const settings = await getNotificationSettings(supabase);
  if (!settings.admin_no_classes_tomorrow) {
    return { skipped: true, reason: "disabled" };
  }

  const { dateStr: todayStr, hourIst } = getIstDateInfo(0);
  const { dateStr: tomorrowDateStr } = getIstDateInfo(1);

  if (options.enforceAfternoonWindow && hourIst < 14) {
    return { skipped: true, reason: "before_afternoon_window", hourIst };
  }

  // Skip if tomorrow is declared as an active studio holiday
  const { data: holiday } = await supabase
    .from("studio_holidays")
    .select("id, title")
    .eq("is_active", true)
    .lte("start_date", tomorrowDateStr)
    .gte("end_date", tomorrowDateStr)
    .limit(1)
    .maybeSingle();

  if (holiday) {
    return {
      hasClasses: false,
      isHoliday: true,
      tomorrowDate: tomorrowDateStr,
      message: `Tomorrow is marked as studio holiday: ${holiday.title}`,
    };
  }

  const { data: activeLocs } = await supabase
    .from("locations")
    .select("id, name")
    .eq("status", "active");

  const branches =
    activeLocs && activeLocs.length > 0
      ? activeLocs
      : [{ id: null as string | null, name: "Studio" }];

  const notifiedBranches: string[] = [];

  for (const loc of branches) {
    const locKey = loc.id || "default";
    const dispatchKey = `no-classes:${locKey}:${tomorrowDateStr}`;

    if (await isAlreadyDispatched(supabase, dispatchKey)) {
      continue;
    }

    let q = supabase
      .from("classes")
      .select("id", { count: "exact", head: true })
      .eq("class_date", tomorrowDateStr)
      .neq("status", "Cancelled")
      .neq("status", "cancelled")
      .neq("is_active", false);

    if (loc.id) {
      q = q.eq("location_id", loc.id);
    }

    const { count, error } = await q;
    if (error) {
      console.error("[CHECK TOMORROW CLASSES] Query error:", error.message);
      continue;
    }

    if ((count || 0) === 0) {
      const claimed = await claimDispatchKey(
        supabase,
        dispatchKey,
        "admin_no_classes_tomorrow",
        loc.id,
        todayStr,
        { tomorrowDate: tomorrowDateStr, branchName: loc.name }
      );
      if (!claimed) continue;

      const branchLabel = activeLocs && activeLocs.length > 1 ? ` (${loc.name})` : "";
      await sendPushToAdmins(
        {
          title: `⚠️ No Classes Scheduled Tomorrow${branchLabel}`,
          body: `Tomorrow (${tomorrowDateStr}) has 0 classes scheduled${branchLabel}. Tap to set up the schedule.`,
          url: "/admin/classes/new",
          tag: `no-class-${locKey}-${tomorrowDateStr}`,
        },
        "admin_no_classes_tomorrow"
      );

      notifiedBranches.push(loc.name);
    }
  }

  return {
    tomorrowDate: tomorrowDateStr,
    notifiedCount: notifiedBranches.length,
    notifiedBranches,
  };
}

/**
 * Checks active members whose membership plans are expiring today or within
 * the configured threshold (default 7 days) and sends 1 daily summary alert per branch to Admins/Owners.
 */
export async function runMemberExpiryAlerts(supabase: SupabaseClient) {
  const settings = await getNotificationSettings(supabase);
  if (!settings.admin_member_expiry) {
    return { skipped: true, reason: "disabled" };
  }

  const daysWindow = Math.max(1, Math.min(30, Number(settings.admin_expiry_days) || 7));
  const { dateStr: todayStr } = getIstDateInfo(0);
  const { dateStr: cutoffStr } = getIstDateInfo(daysWindow);

  const { data: activeLocs } = await supabase
    .from("locations")
    .select("id, name")
    .eq("status", "active");

  const branches =
    activeLocs && activeLocs.length > 0
      ? activeLocs
      : [{ id: null as string | null, name: "Studio" }];

  const todayMs = new Date(`${todayStr}T00:00:00Z`).getTime();
  const results: Array<{ branch: string; expiringToday: number; expiringSoon: number; notified: boolean }> = [];

  for (const loc of branches) {
    const locKey = loc.id || "default";
    const dispatchKey = `expiry:${locKey}:${todayStr}`;

    if (await isAlreadyDispatched(supabase, dispatchKey)) {
      continue;
    }

    let membersQ = supabase
      .from("approved_members")
      .select("id, full_name, email, membership_status")
      .in("membership_status", ["active", "Active"]);

    if (loc.id) {
      membersQ = membersQ.eq("location_id", loc.id);
    }

    const { data: members, error: memErr } = await membersQ;
    if (memErr || !members || members.length === 0) {
      continue;
    }

    const memberIds = members.map((m: any) => m.id);
    const memberMap = new Map<string, any>(members.map((m: any) => [m.id, m]));

    const { data: plans, error: planErr } = await supabase
      .from("member_purchased_plans")
      .select("approved_member_id, plan_name, valid_until, sessions_total, sessions_remaining, status, created_at")
      .in("approved_member_id", memberIds)
      .eq("status", "active")
      .gte("valid_until", todayStr)
      .lte("valid_until", cutoffStr)
      .order("created_at", { ascending: false });

    if (planErr || !plans || plans.length === 0) {
      continue;
    }

    // Deduplicate to latest active plan per member
    const seenMembers = new Set<string>();
    const expiringToday: Array<{ name: string; planName: string }> = [];
    const expiringSoon: Array<{ name: string; planName: string; daysLeft: number }> = [];

    for (const p of plans) {
      if (!p.approved_member_id || seenMembers.has(p.approved_member_id)) continue;
      seenMembers.add(p.approved_member_id);

      const member = memberMap.get(p.approved_member_id);
      if (!member || !p.valid_until) continue;

      const endDateOnly = String(p.valid_until).slice(0, 10);
      const endMs = new Date(`${endDateOnly}T00:00:00Z`).getTime();
      const daysLeft = Math.round((endMs - todayMs) / (1000 * 60 * 60 * 24));

      if (daysLeft === 0) {
        expiringToday.push({ name: member.full_name || "Member", planName: p.plan_name || "Plan" });
      } else if (daysLeft >= 1 && daysLeft <= daysWindow) {
        expiringSoon.push({
          name: member.full_name || "Member",
          planName: p.plan_name || "Plan",
          daysLeft,
        });
      }
    }

    const total = expiringToday.length + expiringSoon.length;
    if (total === 0) continue;

    const claimed = await claimDispatchKey(
      supabase,
      dispatchKey,
      "admin_member_expiry",
      loc.id,
      todayStr,
      {
        expiringTodayCount: expiringToday.length,
        expiringSoonCount: expiringSoon.length,
        daysWindow,
      }
    );
    if (!claimed) continue;

    const parts: string[] = [];
    if (expiringToday.length > 0) {
      const names = expiringToday.slice(0, 2).map((x) => x.name).join(", ");
      const extra = expiringToday.length > 2 ? ` +${expiringToday.length - 2}` : "";
      parts.push(`${expiringToday.length} expiring today (${names}${extra})`);
    }
    if (expiringSoon.length > 0) {
      const names = expiringSoon.slice(0, 2).map((x) => `${x.name} (${x.daysLeft}d)`).join(", ");
      const extra = expiringSoon.length > 2 ? ` +${expiringSoon.length - 2}` : "";
      parts.push(`${expiringSoon.length} expiring in ${daysWindow}d (${names}${extra})`);
    }

    const branchLabel = activeLocs && activeLocs.length > 1 ? ` · ${loc.name}` : "";
    const messageBody = parts.join(" • ");

    await sendPushToAdmins(
      {
        title: `⏳ Member Expiry Update${branchLabel}`,
        body: messageBody,
        url: "/admin/members",
        tag: `member-expiry-${locKey}-${todayStr}`,
      },
      "admin_member_expiry"
    );

    try {
      await supabase.from("admin_notifications").insert({
        type: "member_expiry",
        email: "expiry@system",
        message: `Expiry update${branchLabel}: ${messageBody}`,
        is_read: false,
        ...(loc.id ? { location_id: loc.id } : {}),
      });
    } catch {}

    results.push({
      branch: loc.name,
      expiringToday: expiringToday.length,
      expiringSoon: expiringSoon.length,
      notified: true,
    });
  }

  return { date: todayStr, daysWindow, results };
}
