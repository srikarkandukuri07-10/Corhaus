import { NextResponse } from "next/server";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { createClient } from "@supabase/supabase-js";

export async function GET(req: Request) {
  try {
    const supabaseServer = await createServerClient();
    const { data: { user } } = await supabaseServer.auth.getUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { getUserRolePermissions, hasPermission } = await import("@/lib/rbac");
    const perms = await getUserRolePermissions(user);
    if (!hasPermission(perms.permissions, "classes.view")) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    // Branch isolation: verified active location (class_types stay global catalogue).
    const { getLocationAccess, resolveActiveLocation, locationDenied } = await import("@/lib/location");
    const locAccess = await getLocationAccess(user);
    const locationId = resolveActiveLocation(locAccess, req);
    if (!locationId) return locationDenied("No accessible location found for this account.");

    const service = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } });

    // Windowed sessions: the classes week view never needs ancient/far-future
    // rows, and unbounded growth here was slowing every load. -30d..+90d from
    // today covers navigation around the current schedule comfortably.
    const winFrom = new Date(Date.now() - 30 * 86400000).toISOString().split("T")[0];
    const winTo = new Date(Date.now() + 90 * 86400000).toISOString().split("T")[0];

    const [ctRes, sessRes, memRes, plansRes, profRes] = await Promise.all([
      service.from("class_types").select("*").order("name"),
      service.from("classes").select("*").eq("location_id", locationId).gte("class_date", winFrom).lte("class_date", winTo).order("class_date", { ascending: true }).order("class_time", { ascending: true }),
      service.from("approved_members").select("id, full_name, email, phone_number").eq("location_id", locationId).order("full_name"),
      service.from("member_purchased_plans").select("id, approved_member_id, plan_name, category, sessions_remaining, sessions_total, valid_until, status").eq("location_id", locationId),
      service.from("profiles").select("id, email"),
    ]);

    // Bookings only for the windowed sessions (dashboard counts + classes page fallback)
    const sessionIds = (sessRes.data || []).map((s: any) => s.id);
    const bookingsRes = sessionIds.length
      ? await service.from("bookings").select("id,class_id,member_id,booking_status,attendance_status,checked_in_at,cancelled_at,created_at,location_id").eq("location_id", locationId).in("class_id", sessionIds).order("created_at", { ascending: false })
      : { data: [] as any[] };

    // Paid/upcoming trials in the same window — rendered on the board by the
    // classes page + dashboard roster (prospects have no bookings rows).
    const { data: trialsData } = await service
      .from("trial_members")
      .select("id,full_name,phone_number,email,trial_date,trial_time,class_id,class_name,status,payment_status")
      .eq("location_id", locationId)
      .gte("trial_date", winFrom)
      .lte("trial_date", winTo)
      .in("status", ["Scheduled", "Attended"]);

    if (ctRes.error) return NextResponse.json({ error: ctRes.error.message }, { status: 400 });
    if (sessRes.error) return NextResponse.json({ error: sessRes.error.message }, { status: 400 });

    return NextResponse.json({
      classTypes: ctRes.data || [],
      sessions: sessRes.data || [],
      members: memRes.data || [],
      plans: plansRes.data || [],
      profiles: profRes.data || [],
      bookings: bookingsRes.data || [],
      trials: trialsData || [],
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Internal server error" }, { status: 500 });
  }
}
