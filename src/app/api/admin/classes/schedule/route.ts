import { NextResponse } from "next/server";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { createClient } from "@supabase/supabase-js";

async function getAdminClient() {
  const supabase = await createServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Unauthorized", status: 401 };

  const { getUserRolePermissions } = await import("@/lib/rbac");
  const userPerms = await getUserRolePermissions(user);
  if (userPerms.role === "Member" || userPerms.role === "Guest") {
    return { error: "Forbidden", status: 403 };
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role, full_name")
    .eq("id", user.id)
    .maybeSingle();

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  const serviceClient = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  return { client: serviceClient, serviceClient, user, profile };
}

export async function POST(req: Request) {
  try {
    const { verifyApiPermission } = await import("@/lib/rbac");
    const check = await verifyApiPermission("classes.create");
    if (!check.authorized) return check.response!;

    const auth = await getAdminClient();
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    const { serviceClient } = auth;

    // Branch isolation: verified active location (client values never trusted).
    const { getLocationAccess, resolveActiveLocation, locationDenied } = await import("@/lib/location");
    const locAccess = await getLocationAccess(auth.user);
    const locationId = resolveActiveLocation(locAccess, req);
    if (!locationId) return locationDenied("No accessible location found for this account.");

    const body = await req.json();
    const sessions: unknown = body?.sessions;
    const MAX_BATCH = 20;
    const MAX_DAYS_AHEAD = 90;

    if (!Array.isArray(sessions) || sessions.length === 0 || sessions.length > MAX_BATCH) {
      return NextResponse.json({ error: `Schedule between 1 and ${MAX_BATCH} classes per request.` }, { status: 400 });
    }

    // Keep schedule writes small and predictable. Do not trust arbitrary fields
    // or location IDs supplied by the browser.
    const nowIst = new Date(Date.now() + 330 * 60_000);
    const todayIst = nowIst.toISOString().slice(0, 10);
    const lastAllowed = new Date(Date.UTC(
      Number(todayIst.slice(0, 4)), Number(todayIst.slice(5, 7)) - 1,
      Number(todayIst.slice(8, 10)) + MAX_DAYS_AHEAD,
    )).toISOString().slice(0, 10);
    const seen = new Set<string>();
    const inserts: Record<string, unknown>[] = [];
    for (const raw of sessions) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return NextResponse.json({ error: "Invalid class payload." }, { status: 400 });
      }
      const s = raw as Record<string, unknown>;
      const title = typeof s.title === "string" ? s.title.trim() : "";
      const instructor = typeof s.instructor === "string" ? s.instructor.trim() : "";
      const date = typeof s.class_date === "string" ? s.class_date : "";
      const time = typeof s.class_time === "string" ? s.class_time : "";
      const capacity = s.max_capacity;
      if (!title || title.length > 120 || !instructor || instructor.toLowerCase() === "staff" ||
          instructor.length > 120 || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
          Number.isNaN(Date.parse(date + "T00:00:00Z")) ||
          date < todayIst || date > lastAllowed ||
          !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(time) ||
          !Number.isInteger(capacity) || (capacity as number) < 1 || (capacity as number) > 100) {
        return NextResponse.json({
          error: `Each class needs a real instructor, valid time and capacity, and a date within ${MAX_DAYS_AHEAD} days.`,
        }, { status: 400 });
      }
      const key = `${date}|${time.slice(0, 5)}|${title.toLowerCase()}|${instructor.toLowerCase()}`;
      if (seen.has(key)) {
        return NextResponse.json({ error: "Duplicate classes within this schedule request." }, { status: 409 });
      }
      seen.add(key);
      // Whitelist supported columns rather than forwarding arbitrary client values.
      const allowed = [
        "class_type_id", "end_time", "buffer_minutes", "category",
        "difficulty", "duration_minutes", "location_room",
        "equipment_required", "recurring_rule", "parent_recurring_id",
      ];
      const item: Record<string, unknown> = {
        title, instructor, class_date: date, class_time: time,
        max_capacity: capacity, location_id: locationId, status: "scheduled", is_active: true,
      };
      for (const field of allowed) if (s[field] !== undefined) item[field] = s[field];
      inserts.push(item);
    }

    // Detect a repeated bulk submission before writing. This protects against
    // double-clicks/retries; a future DB unique constraint can also cover races.
    const dates = inserts.map(s => s.class_date as string).sort();
    const { data: existing, error: existingError } = await serviceClient.from("classes")
      .select("title,instructor,class_date,class_time")
      .eq("location_id", locationId)
      .gte("class_date", dates[0])
      .lte("class_date", dates[dates.length - 1]);
    if (existingError) {
      console.error("Schedule duplicate check failed:", existingError);
      return NextResponse.json({ error: "Unable to verify existing schedule." }, { status: 503 });
    }
    if ((existing || []).some(s => seen.has(
      `${s.class_date}|${String(s.class_time).slice(0, 5)}|${String(s.title).toLowerCase()}|${String(s.instructor).toLowerCase()}`
    ))) {
      return NextResponse.json({ error: "One or more classes already exist. Refresh the schedule before retrying." }, { status: 409 });
    }

    // Location-wide burst brake: a mistaken recurring configuration cannot
    // generate hundreds of classes through repeated requests in a few minutes.
    // This is a safety limit, not a substitute for transactional DB idempotency.
    const threeMinutesAgo = new Date(Date.now() - 3 * 60_000).toISOString();
    const { count: recentCount, error: countError } = await serviceClient.from("classes")
      .select("id", { count: "exact", head: true })
      .eq("location_id", locationId)
      .gte("created_at", threeMinutesAgo);
    if (countError) {
      console.error("Schedule burst check failed:", countError);
      return NextResponse.json({ error: "Unable to verify scheduling limits." }, { status: 503 });
    }
    if ((recentCount ?? 0) + inserts.length > 30) {
      return NextResponse.json({
        error: "Scheduling limit reached: at most 30 classes per branch in 3 minutes. Try again later.",
      }, { status: 429 });
    }

    const { data, error } = await serviceClient.from("classes").insert(inserts).select();
    if (error) {
      console.error("Schedule insert failed:", error);
      return NextResponse.json({ error: "Unable to create classes." }, { status: 500 });
    }
    return NextResponse.json({ success: true, count: inserts.length, data });

  } catch (err: any) {
    console.error("POST /api/admin/classes/schedule error:", err);
    return NextResponse.json({ error: err.message || "Internal server error" }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  try {
    const { verifyApiPermission } = await import("@/lib/rbac");
    const check = await verifyApiPermission("classes.edit");
    if (!check.authorized) return check.response!;

    const auth = await getAdminClient();
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    const { serviceClient } = auth;

    const { getLocationAccess, resolveActiveLocation, locationDenied } = await import("@/lib/location");
    const locAccess = await getLocationAccess(auth.user);
    const locationId = resolveActiveLocation(locAccess, req);
    if (!locationId) return locationDenied("No accessible location found for this account.");

    const body = await req.json();
    const { id, ...updateFields } = body;

    if (!id) {
      return NextResponse.json({ error: "Session ID is required." }, { status: 400 });
    }

    // Verify the session belongs to the active branch; never allow moves.
    const { data: target } = await serviceClient.from("classes").select("location_id").eq("id", id).maybeSingle();
    if (!target) {
      return NextResponse.json({ error: "Session not found." }, { status: 404 });
    }
    if (target.location_id !== locationId) {
      return locationDenied("This session belongs to another location.");
    }
    delete (updateFields as any).location_id;

    let currentUpdate: any = JSON.parse(JSON.stringify(updateFields));
    let lastError: any = null;

    for (let attempt = 0; attempt < 10; attempt++) {
      const { data, error } = await serviceClient
        .from("classes")
        .update(currentUpdate)
        .eq("id", id)
        .select();

      if (!error) {
        return NextResponse.json({ success: true, data });
      }

      lastError = error;
      const errMsg = error.message || "";

      const match = errMsg.match(/Could not find the '([^']+)' column/i);
      if (match && match[1]) {
        const missingCol = match[1];
        console.warn(`[Schedule API PUT] Stripping un-cached column '${missingCol}' and retrying...`);
        delete currentUpdate[missingCol];
      } else {
        console.warn(`[Schedule API PUT] General update error: ${errMsg}. Stripping extra fields.`);
        const { title, instructor, class_date, class_time, max_capacity, is_active } = currentUpdate;
        currentUpdate = { title, instructor, class_date, class_time, max_capacity: max_capacity || 10, is_active: is_active !== false };
      }
    }

    return NextResponse.json({ error: lastError?.message || "Failed to update session after retries." }, { status: 500 });
  } catch (err: any) {
    console.error("PUT /api/admin/classes/schedule error:", err);
    return NextResponse.json({ error: err.message || "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const { verifyApiPermission } = await import("@/lib/rbac");
    const check = await verifyApiPermission("classes.delete");
    if (!check.authorized) return check.response!;

    const auth = await getAdminClient();
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    const { serviceClient } = auth;

    const { getLocationAccess, resolveActiveLocation, locationDenied } = await import("@/lib/location");
    const locAccess = await getLocationAccess(auth.user);
    const locationId = resolveActiveLocation(locAccess, req);
    if (!locationId) return locationDenied("No accessible location found for this account.");

    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");

    if (!id) {
      return NextResponse.json({ error: "Session ID parameter is required." }, { status: 400 });
    }

    // Verify the session belongs to the active branch before deleting.
    const { data: target } = await serviceClient.from("classes").select("location_id").eq("id", id).maybeSingle();
    if (!target) {
      return NextResponse.json({ error: "Session not found." }, { status: 404 });
    }
    if (target.location_id !== locationId) {
      return locationDenied("This session belongs to another location.");
    }

    const { error } = await serviceClient.from("classes").delete().eq("id", id);
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  } catch (err: any) {
    console.error("DELETE /api/admin/classes/schedule error:", err);
    return NextResponse.json({ error: err.message || "Internal server error" }, { status: 500 });
  }
}
