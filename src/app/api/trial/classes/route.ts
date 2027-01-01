import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getTrialScheduleSettings } from "@/lib/trialSettings";
import { getUpiPlatformFeePct, platformFeeRupees } from "@/lib/invoiceSettings";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const service = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } });

    // Public storefront: optional ?branch=<slug> scopes to one active branch.
    // Without it, upcoming classes across active branches are listed (class
    // schedules are public info); downstream trial/invoice records always
    // inherit the selected CLASS's branch server-side.
    let branchId: string | null = null;
    try {
      const slug = new URL(req.url).searchParams.get("branch")?.trim().toLowerCase() || "";
      if (slug) {
        const { data: loc } = await service.from("locations").select("id").eq("slug", slug).eq("status", "active").maybeSingle();
        if (loc) branchId = loc.id;
      }
    } catch {}

    const today = new Date().toISOString().split("T")[0];

    // Fetch upcoming classes that are active and not cancelled
    let query = service
      .from("classes")
      .select("id, title, instructor, class_date, class_time, max_capacity, is_active, status, location_id")
      .gte("class_date", today)
      .eq("is_active", true)
      .neq("status", "cancelled")
      .order("class_date", { ascending: true })
      .order("class_time", { ascending: true })
      .limit(50);
    if (branchId) query = query.eq("location_id", branchId);
    const { data: classes, error } = await query;

    if (error) { console.error("Trial classes error:", error); return NextResponse.json({ error: "Unable to load classes" }, { status: 400 }); }

    // Get booking counts for capacity — member bookings plus trial holders
    // (paid trials occupy a seat on the board, so they reduce spots left too)
    const classIds = (classes || []).map((c: any) => c.id);
    let bookedMap: Record<string, number> = {};
    if (classIds.length > 0) {
      const { data: bookings } = await service
        .from("bookings")
        .select("class_id")
        .in("class_id", classIds)
        .in("booking_status", ["booked", "confirmed", "checked_in", "completed"]);
      if (bookings) {
        bookings.forEach((b: any) => { bookedMap[b.class_id] = (bookedMap[b.class_id] || 0) + 1; });
      }
      const { data: trials } = await service
        .from("trial_members")
        .select("class_id")
        .in("class_id", classIds)
        .in("status", ["Scheduled", "Attended"]);
      if (trials) {
        trials.forEach((t: any) => { if (t.class_id) bookedMap[t.class_id] = (bookedMap[t.class_id] || 0) + 1; });
      }
    }

    const enriched = (classes || []).map((c: any) => ({
      ...c,
      booked_count: bookedMap[c.id] || 0,
    }));

    const slotSettings = await getTrialScheduleSettings();

    // Public price breakdown for the booking page: trial base fee for the
    // requested branch (else Main), plus the UPI Platform Fee % from
    // Settings. Display only — create-order recomputes authoritatively.
    let trialPricing = { basePaise: 50000, platformFeePct: 4, platformFeePaise: 2000, totalPaise: 52000 };
    try {
      let priceBranchId = branchId;
      if (!priceBranchId) {
        const { data: main } = await service.from("locations").select("id").eq("slug", "main-studio").maybeSingle();
        priceBranchId = main?.id || null;
      }
      let basePaise = 50000;
      let planQuery = service.from("billing_plan_items").select("price").ilike("name", "%Trial Session%").eq("is_active", true);
      if (priceBranchId) planQuery = planQuery.eq("location_id", priceBranchId);
      const { data: trialPlan } = await planQuery.maybeSingle();
      if (trialPlan?.price) basePaise = Math.round(Number(trialPlan.price) * 100);
      const platformFeePct = await getUpiPlatformFeePct();
      const platformFeePaise = Math.round(platformFeeRupees(basePaise / 100, platformFeePct) * 100);
      trialPricing = { basePaise, platformFeePct, platformFeePaise, totalPaise: basePaise + platformFeePaise };
    } catch {}

    return NextResponse.json({ classes: enriched, slotSettings, trialPricing }, {
      headers: { "Cache-Control": "no-store, max-age=0" }
    });
  } catch (err: any) {
    console.error("Trial classes error:", err); return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
