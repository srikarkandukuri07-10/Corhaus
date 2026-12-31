import { NextResponse } from "next/server";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { createClient } from "@supabase/supabase-js";

async function getAuthenticatedUser(req: Request) {
  const authHeader = req.headers.get("authorization");
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.replace("Bearer ", "").trim();
    if (token) {
      try {
        const supabaseAnon = createClient(
          process.env.NEXT_PUBLIC_SUPABASE_URL!,
          process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
        );
        const { data: { user } } = await supabaseAnon.auth.getUser(token);
        if (user) return user;
      } catch (e) {
        console.warn("[ADMIN BOOKINGS API] Token auth check error:", e);
      }
    }
  }

  try {
    const supabaseServer = await createServerClient();
    const { data: { user } } = await supabaseServer.auth.getUser();
    if (user) return user;
  } catch (e) {
    console.warn("[ADMIN BOOKINGS API] Cookie auth check error:", e);
  }

  return null;
}

export async function GET(req: Request) {
  try {
    // 1. Verify the requester is authenticated via Bearer token or Cookie
    const user = await getAuthenticatedUser(req);

    if (!user) {
      console.error("[ADMIN BOOKINGS] Unauthorized - No valid session found in cookie or token");
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // 1b. Verify granular permission or role
    const { getUserRolePermissions } = await import("@/lib/rbac");
    const userPerms = await getUserRolePermissions(user);

    const isAuthorized =
      userPerms.role === "Owner" ||
      userPerms.permissions.includes("*") ||
      userPerms.permissions.includes("classes.manage") ||
      userPerms.permissions.includes("classes.view") ||
      userPerms.permissions.includes("classes.bookings") ||
      userPerms.permissions.includes("attendance.manual") ||
      userPerms.permissions.includes("attendance.scan") ||
      userPerms.permissions.includes("attendance.view") ||
      userPerms.permissions.includes("members.history");

    if (!isAuthorized) {
      console.warn("[ADMIN BOOKINGS] Unauthorized access attempt:", user.email);
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    // 2. Create service role client (bypasses all RLS)
    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    );

    // 3. Branch isolation: verified active location (never trust client input).
    const { getLocationAccess, resolveActiveLocation, locationDenied } = await import("@/lib/location");
    const locAccess = await getLocationAccess(user);
    const locationId = resolveActiveLocation(locAccess, req);
    if (!locationId) return locationDenied("No accessible location found for this account.");

    // 4. Fetch bookings using service role (bypasses RLS entirely).
    // ?window=1 (classes page): only bookings whose class falls in the
    // -30d..+90d schedule window, slim columns + slim class embed.
    // Default (legacy callers: dashboard roster, member history): unchanged.
    const windowed = new URL(req.url).searchParams.get("window") === "1";
    let bkRes: any;
    let clsRes: any = { data: [] as any[] };
    let attRes: any;
    const classId = new URL(req.url).searchParams.get("classId");
    if (classId) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(classId)) {
        return NextResponse.json({ error: "Invalid class ID." }, { status: 400 });
      }
      [bkRes, clsRes] = await Promise.all([
        supabase.from("bookings").select("id,class_id,member_id,booking_status,attendance_status,checked_in_at,cancelled_at,created_at,location_id")
          .eq("location_id", locationId).eq("class_id", classId).order("created_at", { ascending: false }),
        supabase.from("classes").select("id,title,class_date,class_time,instructor,max_capacity,status,location_id")
          .eq("location_id", locationId).eq("id", classId),
      ]);
      const bookingIds = (bkRes.data || []).map((b: any) => b.id);
      attRes = bookingIds.length
        ? await supabase.from("attendance")
            .select("id,booking_id,class_id,member_id,attendance_status,scanned_at")
            .eq("location_id", locationId).in("booking_id", bookingIds)
        : { data: [] as any[] };
    } else if (windowed) {

      const winFrom = new Date(Date.now() - 30 * 86400000).toISOString().split("T")[0];
      const winTo = new Date(Date.now() + 90 * 86400000).toISOString().split("T")[0];
      bkRes = await supabase
        .from("bookings")
        .select("id,class_id,member_id,booking_status,attendance_status,checked_in_at,cancelled_at,created_at,location_id, classes!inner(id,title,class_date,class_time,instructor,max_capacity,status,location_id)")
        .eq("location_id", locationId)
        .gte("classes.class_date", winFrom)
        .lte("classes.class_date", winTo)
        .order("created_at", { ascending: false });
      const bkIds = (bkRes.data || []).map((b: any) => b.id);
      attRes = bkIds.length
        ? await supabase.from("attendance").select("id, booking_id, class_id, member_id, attendance_status, scanned_at").in("booking_id", bkIds)
        : { data: [] as any[] };
