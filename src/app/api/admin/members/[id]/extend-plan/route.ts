import { NextResponse } from "next/server";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { createClient } from "@supabase/supabase-js";
import { addDaysYmd } from "@/lib/businessDates";

/**
 * Manually extend a regular member's purchased plan: add sessions and/or
 * days (e.g. a client asks for 10 more days or 3 more sessions).
 *
 * Rules:
 *  - Regular members only: this operates on approved_members +
 *    member_purchased_plans. Trial members live in trial_members and are
 *    never touched here; "Trial" plans are rejected explicitly.
 *  - Unlimited plans (sessions_total is null) can only be extended by days.
 *  - Expired plans: added days count from TODAY, not from the old expiry —
 *    adding days to a past valid_until would leave the plan expired.
 *  - Frozen plans stay frozen (valid_until was already pushed out at freeze
 *    time; extending days simply adds on top of it).
 *  - Cancelled plans/members cannot be extended.
 *  - Status follows the CHECK-safe values only (active/expired): a plan
 *    revived by an extension becomes active; a session plan still at zero
 *    remaining stays expired in DB terms (UI derives "Exhausted" itself).
 */

function istTodayYmd(): string {
  // en-CA gives YYYY-MM-DD; Asia/Kolkata keeps this on the studio calendar
  // regardless of the server timezone (Vercel runs UTC).
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const supabaseServer = await createServerClient();
    const { data: { user } } = await supabaseServer.auth.getUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { getUserRolePermissions, hasPermission } = await import("@/lib/rbac");
    const perms = await getUserRolePermissions(user);
    if (!hasPermission(perms.permissions, "members.edit")) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { id: memberId } = await params;
    if (!memberId) return NextResponse.json({ error: "Missing member ID" }, { status: 400 });

    const body = await req.json().catch(() => null);
    const planId = String(body?.planId || "");
    const addDaysRaw = Number(body?.addDays ?? 0);
    const addSessionsRaw = Number(body?.addSessions ?? 0);
    if (!planId) return NextResponse.json({ error: "planId is required." }, { status: 400 });
    if (!Number.isInteger(addDaysRaw) || addDaysRaw < 0 || addDaysRaw > 3650) {
      return NextResponse.json({ error: "Added days must be a whole number between 0 and 3650." }, { status: 400 });
    }
    if (!Number.isInteger(addSessionsRaw) || addSessionsRaw < 0 || addSessionsRaw > 1000) {
      return NextResponse.json({ error: "Added sessions must be a whole number between 0 and 1000." }, { status: 400 });
    }
    if (addDaysRaw === 0 && addSessionsRaw === 0) {
      return NextResponse.json({ error: "Enter days or sessions to add (both are 0)." }, { status: 400 });
    }

    const service = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // Branch isolation + member must be a regular (non-cancelled) member.
    const { getLocationAccess, resolveActiveLocation, locationDenied } = await import("@/lib/location");
    const locAccess = await getLocationAccess(user);
    const locationId = resolveActiveLocation(locAccess, req);
    if (!locationId) return locationDenied("No accessible location found for this account.");

    const { data: member } = await service
      .from("approved_members")
      .select("id, membership_status, location_id")
      .eq("id", memberId)
      .eq("location_id", locationId)
      .maybeSingle();
    if (!member) return NextResponse.json({ error: "Member not found in this branch." }, { status: 404 });
    if (member.membership_status === "cancelled") {
      return NextResponse.json({ error: "This member is cancelled — extensions are not available." }, { status: 400 });
    }

    const { data: plan } = await service
      .from("member_purchased_plans")
      .select("*")
      .eq("id", planId)
      .eq("approved_member_id", memberId)
      .eq("location_id", locationId)
      .maybeSingle();
    if (!plan) return NextResponse.json({ error: "Purchased plan not found for this member." }, { status: 404 });

    if ((plan.plan_name || "").toLowerCase().includes("trial")) {
      return NextResponse.json({ error: "Extensions apply to regular member packages only, not trial plans." }, { status: 400 });
    }
    if (plan.status === "cancelled") {
      return NextResponse.json({ error: "A cancelled plan cannot be extended." }, { status: 400 });
    }

    const isSessionPlan = plan.sessions_total !== null && plan.sessions_total !== undefined;
    if (!isSessionPlan && addSessionsRaw > 0) {
      return NextResponse.json({ error: "This is an unlimited plan — extend days instead of sessions." }, { status: 400 });
    }

    const today = istTodayYmd();

    // Sessions: both the total and the remaining balance grow.
    let nextTotal = plan.sessions_total as number | null;
    let nextRemaining = (plan.sessions_remaining ?? null) as number | null;
    if (isSessionPlan && addSessionsRaw > 0) {
      nextTotal = Number(plan.sessions_total) + addSessionsRaw;
      nextRemaining = Number(plan.sessions_remaining ?? plan.sessions_total ?? 0) + addSessionsRaw;
    }

    // Days: count from the current expiry when it is still in the future,
    // otherwise from today (expired-plan edge case).
    let nextValidUntil = (plan.valid_until as string | null) || null;
    if (addDaysRaw > 0) {
      const base = nextValidUntil && nextValidUntil >= today ? nextValidUntil : today;
      nextValidUntil = addDaysYmd(base, addDaysRaw);
    }

    // Status: frozen plans keep their freeze untouched; everything else is
    // recomputed with CHECK-safe values (active / expired only).
    const isFrozen = plan.status === "frozen" || plan.freeze_status === "frozen";
    let nextStatus = plan.status as string;
    if (!isFrozen) {
      const dateExpired = !!nextValidUntil && nextValidUntil < today;
      const sessionsExhausted = isSessionPlan && (nextRemaining ?? 0) <= 0;
      nextStatus = dateExpired || sessionsExhausted ? "expired" : "active";
    }

    const { data: updated, error: updErr } = await service
      .from("member_purchased_plans")
      .update({
        sessions_total: nextTotal,
        sessions_remaining: nextRemaining,
        valid_until: nextValidUntil,
        status: nextStatus,
        updated_at: new Date().toISOString(),
      })
      .eq("id", planId)
      .eq("approved_member_id", memberId)
      .select("id, plan_name, category, sessions_total, sessions_remaining, valid_from, valid_until, status, freeze_status")
      .single();

    if (updErr || !updated) {
      console.error("[extend-plan] update failed:", updErr);
      return NextResponse.json({ error: updErr?.message || "Could not extend the plan." }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      message: "Plan extended.",
      plan: updated,
      applied: { addDays: addDaysRaw, addSessions: addSessionsRaw },
    });
  } catch (err: any) {
    console.error("[extend-plan] error:", err);
    return NextResponse.json({ error: err.message || "Internal server error" }, { status: 500 });
  }
}
