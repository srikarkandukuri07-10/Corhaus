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

    const todayStr = new Date().toISOString().split("T")[0];
    const now = new Date();
    // Single source of truth for "This Month" boundaries — the same function
    // the reports page uses, so the two pages can never disagree on the window.
    const thisMonthRange = getPeriodRange("thisMonth", now);

    // Classes first (today onwards) so bookings can be scoped to them —
    // fetching every booking/attendance row ever made dominated this endpoint.
    const { data: futureClasses } = await service.from("classes").select("id, class_date").eq("location_id", locationId).gte("class_date", todayStr);
    const futureClassIds = (futureClasses || []).map((c: any) => c.id);
    const todayStartIso = `${todayStr}T00:00:00.000Z`;
    const [membersRes, invoicesRes, attendanceRes, bookingsRes] = await Promise.all([
      service.from("approved_members").select("id", { count: "exact", head: true }).eq("location_id", locationId),
      service
        .from("invoices")
        .select("grand_total, amount_paid, payment_status, created_at")
        .eq("location_id", locationId)
        .gte("created_at", (thisMonthRange.start as Date).toISOString()),
      service.from("attendance").select("id, attendance_status, scanned_at, created_at").eq("location_id", locationId).eq("attendance_status", "attended").gte("created_at", todayStartIso),
      futureClassIds.length
        ? service.from("bookings").select("class_id, booking_status").eq("location_id", locationId).neq("booking_status", "cancelled").in("class_id", futureClassIds)
        : Promise.resolve({ data: [] as any[] }),
    ]);
    const classesRes = { data: futureClasses };

    const todaysClasses = (classesRes.data || []).filter((c: any) => c.class_date === todayStr).length;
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
        return dt && dt.startsWith(todayStr);
      }).length;
    }

    return NextResponse.json({
      todaysClasses,
      totalMembers,
      monthlyRevenue: revenue,
      checkInsToday: checkIns,
      bookingsCountMap,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Internal server error" }, { status: 500 });
  }
}
