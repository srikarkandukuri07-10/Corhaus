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

    } else {
      [bkRes, clsRes, attRes] = await Promise.all([
        supabase.from("bookings").select("*").eq("location_id", locationId).order("created_at", { ascending: false }),
        supabase.from("classes").select("*").eq("location_id", locationId),
        supabase.from("attendance").select("id, booking_id, class_id, member_id, attendance_status, scanned_at").eq("location_id", locationId),
      ]);
    }

    if (bkRes.error) {
      console.error("[ADMIN BOOKINGS] Bookings fetch error:", bkRes.error);
      return NextResponse.json({ error: bkRes.error.message }, { status: 500 });
    }

    const bookings = bkRes.data || [];
    const classes = clsRes.data || [];
    const attendances = attRes.data || [];

    const classesById: Record<string, any> = {};
    classes.forEach((c: any) => {
      classesById[c.id] = c;
    });

    const attendanceByBookingId: Record<string, any> = {};
    attendances.forEach((a: any) => {
      if (a.booking_id && a.attendance_status === "attended") {
        attendanceByBookingId[a.booking_id] = a;
      }
    });

    // 5. Fetch members and profiles for enrichment (branch-scoped)
    const [membersRes, profilesRes] = await Promise.all([
      supabase.from("approved_members").select("id, full_name, email, phone_number").eq("location_id", locationId).order("full_name"),
      supabase.from("profiles").select("id, email, full_name, phone_number"),
    ]);

    const members = membersRes.data || [];
    const profiles = profilesRes.data || [];

    // Build lookup maps
    const memberById: Record<string, any> = {};
    const memberByEmail: Record<string, any> = {};
    members.forEach((m: any) => {
      memberById[m.id] = m;
      if (m.email) memberByEmail[m.email.toLowerCase()] = m;
    });

    const profileById: Record<string, any> = {};
    const profileEmailById: Record<string, string> = {};
    profiles.forEach((p: any) => {
      profileById[p.id] = p;
      if (p.email) profileEmailById[p.id] = p.email.toLowerCase();
    });

    // Enrich each booking with member and attendance info
    const enrichedBookings = (bookings || []).map((b: any) => {
      // Path 1: booking.member_id == approved_members.id (admin-assigned old bookings)
      let member = memberById[b.member_id] || null;
      let prof = profileById[b.member_id] || null;

      // Path 2: booking.member_id == profiles.id (auth.uid - member self-bookings)
      if (!member) {
        const email = profileEmailById[b.member_id];
        if (email) member = memberByEmail[email] || null;
      }

      const email = prof?.email || member?.email || "";
      const fullName = (member?.full_name && member.full_name.trim() !== "" && member.full_name !== "N/A")
        ? member.full_name
        : ((prof?.full_name && prof.full_name.trim() !== "" && prof.full_name !== "N/A")
          ? prof.full_name
          : (email ? email.split("@")[0] : "Member"));

      const phoneNumber = (member?.phone_number && member.phone_number.trim() !== "" && member.phone_number !== "N/A")
        ? member.phone_number
        : ((prof?.phone_number && prof.phone_number.trim() !== "" && prof.phone_number !== "N/A")
          ? prof.phone_number
          : "N/A");

      const finalMember = {
        id: member?.id || prof?.id || b.member_id,
        full_name: fullName,
        email: email,
        phone_number: phoneNumber,
      };

      const attRecord = attendanceByBookingId[b.id] || null;
      const isAttended =
        b.booking_status === "checked_in" ||
        b.booking_status === "attended" ||
        b.booking_status === "completed" ||
        b.attendance_status === "present" ||
        b.attendance_status === "attended" ||
        Boolean(b.checked_in_at) ||
        Boolean(attRecord);

      return {
        ...b,
        classes: classesById[b.class_id] || b.classes || null,
        approved_members: finalMember,
        attendance: attRecord,
        is_attended: isAttended,
      };
    });

    return NextResponse.json({ bookings: enrichedBookings, total: enrichedBookings.length });
  } catch (err: any) {
    console.error("[ADMIN BOOKINGS] Unexpected error:", err);
    return NextResponse.json({ error: err.message || "Internal server error" }, { status: 500 });
  }
}
