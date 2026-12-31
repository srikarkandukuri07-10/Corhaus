import { NextResponse } from "next/server";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { createClient } from "@supabase/supabase-js";
import { getPeriodRange, computeRevenue } from "@/lib/reportMetrics";

export async function GET(req: Request) {
  try {
    const supabaseServer = await createServerClient();
    const { data: { user } } = await supabaseServer.auth.getUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { getUserRolePermissions, hasPermission } = await import("@/lib/rbac");
    const perms = await getUserRolePermissions(user);
    if (!hasPermission(perms.permissions, "dashboard.view")) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    // Branch isolation: every statistic computed from the active branch only.
    const { getLocationAccess, resolveActiveLocation, locationDenied } = await import("@/lib/location");
    const locAccess = await getLocationAccess(user);
    const locationId = resolveActiveLocation(locAccess, req);
    if (!locationId) return locationDenied("No accessible location found for this account.");

    const service = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } });

    const todayStr = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const now = new Date();
    // Single source of truth for "This Month" boundaries — the same function
    // the reports page uses, so the two pages can never disagree on the window.
    const thisMonthRange = getPeriodRange("thisMonth", now);

    // Start independent queries immediately, instead of waiting for classes.
    // One response powers both the summary cards and today's schedule,
    // avoiding a second authenticated API request from the dashboard page.
    const todayStartIso = `${todayStr}T00:00:00+05:30`;
    const todayEndIst = new Date(Date.parse(todayStartIso) + 86400000).toISOString();
    const [classesRes, membersRes, invoicesRes, attendanceRes] = await Promise.all([
      service.from("classes")
        .select("id,title,instructor,class_date,class_time,max_capacity,created_at,status")
        .eq("location_id", locationId).eq("class_date", todayStr).order("class_time"),
      service.from("approved_members").select("id", { count: "exact", head: true }).eq("location_id", locationId),
      service.from("invoices")
        .select("grand_total,amount_paid,payment_status,created_at")
        .eq("location_id", locationId)
        .gte("created_at", (thisMonthRange.start as Date).toISOString()),
      service.from("attendance").select("id,attendance_status,scanned_at,created_at")
        .eq("location_id", locationId).eq("attendance_status", "attended")
        .gte("created_at", todayStartIso).lt("created_at", todayEndIst),
    ]);
    if (classesRes.error || membersRes.error || invoicesRes.error || attendanceRes.error) {
      console.error("Dashboard metrics query failed", {
        classes: classesRes.error?.code,
        members: membersRes.error?.code,
        invoices: invoicesRes.error?.code,
        attendance: attendanceRes.error?.code,
      });
      return NextResponse.json({ error: "Unable to load dashboard metrics." }, { status: 503 });
    }
    const todayClasses = (classesRes.data || []).filter(c => c.status !== "cancelled");
    const ids = todayClasses.map(c => c.id);
    const bookingsRes = ids.length
      ? await service.from("bookings")
          .select("class_id,booking_status")
          .eq("location_id", locationId)
          .neq("booking_status", "cancelled")
          .in("class_id", ids)
      : { data: [] as { class_id: string | null; booking_status: string | null }[], error: null };
    if (bookingsRes.error) {
      console.error("Dashboard booking counts failed", bookingsRes.error.code);
      return NextResponse.json({ error: "Unable to load booking counts." }, { status: 503 });
    }
    const todaysClasses = todayClasses.length;
    const totalMembers = membersRes.count ?? (membersRes.data?.length || 0);

    const bookingsCountMap: Record<string, number> = {};
    if (bookingsRes.data) {
      bookingsRes.data.forEach((b: any) => {
        if (b.class_id) {
          bookingsCountMap[b.class_id] = (bookingsCountMap[b.class_id] || 0) + 1;
        }
      });
    }

    // Same computeRevenue() the reports page's "This Month" card uses.
    const revenue = computeRevenue(invoicesRes.data || [], thisMonthRange);

    let checkIns = 0;
    if (attendanceRes.data) {
      checkIns = attendanceRes.data.filter((a: any) => {
        const dt = a.scanned_at || a.created_at;
        if (!dt) return false;
        const timestamp = Date.parse(dt);
        return Number.isFinite(timestamp) && timestamp >= Date.parse(todayStartIso) && timestamp < Date.parse(todayEndIst);
      }).length;
    }

    return NextResponse.json({
      todaysClasses,
      sessions: todayClasses,
      totalMembers,
      monthlyRevenue: revenue,
      checkInsToday: checkIns,
      bookingsCountMap,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Internal server error" }, { status: 500 });
  }
}
