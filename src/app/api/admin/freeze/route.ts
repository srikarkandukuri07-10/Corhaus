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

export async function GET(req: Request) {
  try {
    const { verifyApiPermission } = await import("@/lib/rbac");
    const check = await verifyApiPermission("members.edit");
    if (!check.authorized) return check.response!;

    const auth = await getAdminClient();
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    const { serviceClient } = auth;

    // Branch isolation: verified active location (never trust client input).
    const { getLocationAccess, resolveActiveLocation, locationDenied } = await import("@/lib/location");
    const locAccess = await getLocationAccess(auth.user);
    const locationId = resolveActiveLocation(locAccess, req);
    if (!locationId) return locationDenied("No accessible location found for this account.");

    // Fetch all members
    const { data: members, error: mErr } = await serviceClient
      .from("approved_members")
      .select("*")
      .eq("location_id", locationId)
      .order("full_name", { ascending: true });

    if (mErr) {
      console.error("Error fetching members for freeze management:", mErr);
      return NextResponse.json({ error: "Failed to fetch members" }, { status: 500 });
    }

    // Fetch all active/purchased plans
    const { data: plans } = await serviceClient
      .from("member_purchased_plans")
      .select("*")
      .eq("location_id", locationId)
      .order("created_at", { ascending: false });

    // Fetch customers mapping
    const { data: customers } = await serviceClient
      .from("customers")
      .select("id, approved_member_id, email")
      .eq("location_id", locationId);

    const custToMemberMap = new Map<string, string>();
    (customers || []).forEach((c: any) => {
      if (c.approved_member_id) custToMemberMap.set(c.id, c.approved_member_id);
    });

    // Fetch invoices
    const { data: invoicesData } = await serviceClient
      .from("invoices")
      .select("*")
      .eq("location_id", locationId)
      .order("created_at", { ascending: false });

    const invoiceByMemberMap = new Map<string, any>();
    (invoicesData || []).forEach((inv: any) => {
      let memberId: string | null = null;
      if (inv.customer_id) memberId = custToMemberMap.get(inv.customer_id) || null;
      if (!memberId && inv.customer_email) {
        const match = (members || []).find((m: any) => m.email.toLowerCase() === inv.customer_email.toLowerCase());
        if (match) memberId = match.id;
      }
      if (memberId && !invoiceByMemberMap.has(memberId)) {
        invoiceByMemberMap.set(memberId, inv);
      }
    });

    // Fetch all freeze requests with graceful fallback if table missing
    let requests: any[] = [];
    const { data: reqData, error: reqErr } = await serviceClient
      .from("freeze_requests")
      .select("*")
      .order("requested_at", { ascending: false });
    if (!reqErr && reqData) {
      requests = reqData;
    }

    // Fetch all membership freezes with graceful fallback if table missing
    let freezes: any[] = [];
    const { data: freezeData, error: fErr } = await serviceClient
      .from("membership_freezes")
      .select("*")
      .order("created_at", { ascending: false });
    if (!fErr && freezeData) {
      freezes = freezeData;
    }

    // Branch isolation for freeze tables (works with or without the
    // location_id column): keep only rows whose member is in this branch.
    const branchMemberIds = new Set((members || []).map((m: any) => m.id));
    requests = requests.filter((r: any) => !r.member_id || branchMemberIds.has(r.member_id));
    freezes = freezes.filter((f: any) => !f.member_id || branchMemberIds.has(f.member_id));

    const todayStr = new Date().toISOString().split("T")[0];

    // Auto-off expired freezes whose end date has passed
    const expiredFreezes = (freezes || []).filter((f) => {
      if (f.status !== "active") return false;
      const endDateVal = f.freeze_end || f.end_date;
      return endDateVal && endDateVal < todayStr;
    });

    if (expiredFreezes.length > 0) {
      for (const ef of expiredFreezes) {
        ef.status = "completed";
        try {
          await serviceClient
            .from("membership_freezes")
            .update({ status: "completed" })
            .eq("id", ef.id);
        } catch (_) {}

        try {
          await serviceClient
            .from("approved_members")
            .update({ membership_status: "active", freeze_status: "active" })
            .eq("id", ef.member_id);
        } catch (_) {}

        try {
          await serviceClient
            .from("member_purchased_plans")
            .update({ status: "active" })
            .eq("approved_member_id", ef.member_id)
            .eq("status", "frozen");
        } catch (_) {}
      }
    }

    // Combine data per member using exact purchased plans or paid invoices
    const result = (members || []).map((m) => {
      const memberPlans = (plans || []).filter((p) => p.approved_member_id === m.id);
      let activePlan = memberPlans.find((p) => p.status === "active" || p.status === "frozen") || memberPlans[0] || null;

      if (!activePlan) {
        const inv = invoiceByMemberMap.get(m.id);
        if (inv) {
          const invItems = inv.items || [];
          const item = invItems[0] || null;
          const planName = item?.name || inv.plan_name || null;
          if (planName) {
            const invDate = inv.created_at ? new Date(inv.created_at) : new Date();
            const validFrom = invDate.toISOString().split("T")[0];

            let validityDays = 30;
            const lower = planName.toLowerCase();
            if (lower.includes("quarterly")) validityDays = 90;
            else if (lower.includes("half")) validityDays = 180;
            else if (lower.includes("annual")) validityDays = 365;
            else if (lower.includes("couple")) validityDays = 60;

            const validUntil = new Date(invDate.getTime() + validityDays * 86400000).toISOString().split("T")[0];

            activePlan = {
              id: `inv-${inv.id}`,
              plan_name: planName,
              category: "Membership Plans",
              valid_from: validFrom,
              valid_until: validUntil,
              status: "active",
              freezes_used: 0,
            };
          }
        }
      }

      const packageName = activePlan ? activePlan.plan_name : "No package selected";
      const packageCategory = activePlan ? activePlan.category : "N/A";
      const validFrom = activePlan ? activePlan.valid_from : null;
      const validUntil = activePlan ? activePlan.valid_until : null;

      const memberFreezes = freezes.filter((f) => f.member_id === m.id);
      const activeFreeze = memberFreezes.find((f) => {
        if (f.status !== "active") return false;
        const end = f.freeze_end || f.end_date;
        if (end && end < todayStr) return false;
        return true;
      }) || null;

      const memberRequests = requests.filter((r) => r.member_id === m.id);
      const pendingRequest = memberRequests.find((r) => r.status === "pending") || null;

      const freezesUsed = activePlan?.freezes_used ?? m.freezes_used ?? 0;
      const freezeRemaining = Math.max(0, 2 - freezesUsed);

      let currentStatus: "Active" | "Frozen" | "Freeze Requested" = "Active";
      if (activeFreeze) {
        currentStatus = "Frozen";
      } else if (pendingRequest || m.freeze_status === "freeze_requested") {
        currentStatus = "Freeze Requested";
      }


      return {
        id: m.id,
        member_name: m.full_name,
        email: m.email,
        phone_number: m.phone_number,
        package_type: packageName,
        package_category: packageCategory,
        valid_from: validFrom,
        valid_until: validUntil,
        plan_id: activePlan?.id || null,
        current_status: currentStatus,
        freezes_used: freezesUsed,
        freeze_remaining: freezeRemaining,
        active_freeze: activeFreeze,
        pending_request: pendingRequest,
        freeze_history: memberFreezes,
      };
    });

    return NextResponse.json({ members: result, all_freezes: freezes, pending_requests: requests.filter(r => r.status === 'pending') });
  } catch (err: any) {
    console.error("GET /api/admin/freeze error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const { verifyApiPermission } = await import("@/lib/rbac");
    const check = await verifyApiPermission("members.edit");
    if (!check.authorized) return check.response!;

    const auth = await getAdminClient();
    if ("error" in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    const { serviceClient, user } = auth;

    const body = await request.json();
    const memberId = body.memberId || body.member_id;
    const planId = body.planId || body.plan_id;
    const freezeStart = body.freezeStart || body.start_date || body.freeze_start;
    const freezeDays = body.freezeDays || body.freeze_days;
    const reason = body.reason;

    if (!memberId || !freezeStart || !freezeDays) {
      return NextResponse.json({ error: "Missing required fields: memberId, freezeStart, freezeDays" }, { status: 400 });
    }

    const days = parseInt(freezeDays, 10);
    if (isNaN(days) || days < 2 || days > 15) {
      return NextResponse.json({ error: "Freeze duration must be between 2 and 15 days" }, { status: 400 });
    }

    // Check member & plan — both must belong to the verified active branch.
    const { getLocationAccess: getPostAccess, resolveActiveLocation: resolvePostLoc, locationDenied: postDenied } = await import("@/lib/location");
    const postAccess = await getPostAccess(auth.user);
    const postLocationId = resolvePostLoc(postAccess, request);
    if (!postLocationId) return postDenied("No accessible location found for this account.");

    const { data: member } = await serviceClient
      .from("approved_members")
      .select("*")
      .eq("id", memberId)
      .single();

    if (!member) {
      return NextResponse.json({ error: "Member not found" }, { status: 404 });
    }
    if ((member as any).location_id && (member as any).location_id !== postLocationId) {
      return postDenied("This member belongs to another location.");
    }

    let targetPlan = null;
    if (planId) {
      const { data: p } = await serviceClient
        .from("member_purchased_plans")
        .select("*")
        .eq("id", planId)
        .single();
      targetPlan = p;
    }

    if (!targetPlan) {
      const { data: plans } = await serviceClient
        .from("member_purchased_plans")
        .select("*")
        .eq("approved_member_id", memberId)
        .order("created_at", { ascending: false });

      targetPlan = plans?.[0] || null;
    }

    // Cross-branch validation: the plan must belong to the same branch.
    if (targetPlan && (targetPlan as any).location_id && (targetPlan as any).location_id !== postLocationId) {
      return postDenied("This plan belongs to another location.");
    }

    const currentUsed = targetPlan?.freezes_used ?? member.freezes_used ?? 0;
    if (currentUsed >= 2) {
      return NextResponse.json({ error: "Member has already used all available freezes (2/2) for this membership period." }, { status: 400 });
    }

    const startDate = new Date(freezeStart);
    const endDate = new Date(startDate.getTime() + (days * 24 * 60 * 60 * 1000));
    const endDateStr = endDate.toISOString().split("T")[0];

    const packageType = targetPlan?.plan_name || targetPlan?.category || "Membership Package";

    // Safely insert into membership_freezes if table exists
    let freezeRecord = null;
    try {
      const { data: fRec } = await serviceClient
        .from("membership_freezes")
        .insert({
          member_id: memberId,
          plan_id: targetPlan?.id || null,
          package_type: packageType,
          freeze_start: freezeStart,
          freeze_end: endDateStr,
          freeze_days: days,
          reason: reason || "Admin Direct Freeze",
          status: "active",
          created_by: user.id,
          location_id: postLocationId,
        })
        .select()
        .maybeSingle();
      freezeRecord = fRec;
    } catch (e) {
      console.warn("Could not insert into membership_freezes table:", e);
    }

    // Extend plan valid_until by freezeDays so paid membership days are preserved.
    // NOTE: do not set plan status="frozen" — member_purchased_plans_status_check only
    // allows 'active' | 'expired' | 'cancelled'; freeze state lives in freeze_status.
    if (targetPlan) {
      const updateObj: any = {
        freeze_status: "frozen",
        freezes_used: (targetPlan.freezes_used || 0) + 1,
      };
      if (targetPlan.valid_until) {
        const origValidUntil = new Date(targetPlan.valid_until);
        updateObj.valid_until = new Date(origValidUntil.getTime() + days * 86400000).toISOString().split("T")[0];
      }
      const { error: planUpdateErr } = await serviceClient
        .from("member_purchased_plans")
        .update(updateObj)
        .eq("id", targetPlan.id);
      if (planUpdateErr) {
        console.error("Error updating purchased plan freeze status:", planUpdateErr);
        return NextResponse.json({ error: "Failed to update plan freeze status: " + planUpdateErr.message }, { status: 500 });
      }
    }

    // Update approved_members freeze_status & freezes_used
    const { error: memUpdateErr } = await serviceClient
      .from("approved_members")
      .update({
        freeze_status: "frozen",
        freezes_used: currentUsed + 1,
      })
      .eq("id", memberId);

    if (memUpdateErr) {
      console.error("Error updating approved_members freeze_status:", memUpdateErr);
      return NextResponse.json({ error: "Failed to update member freeze status: " + memUpdateErr.message }, { status: 500 });
    }

    // Resolve pending freeze requests if table exists
    try {
      await serviceClient
        .from("freeze_requests")
        .update({
          status: "approved",
          approved_by: user.id,
          approved_at: new Date().toISOString(),
        })
        .eq("member_id", memberId)
        .eq("status", "pending");
    } catch (e) {}

    // Clear notifications for member email
    try {
      await serviceClient
        .from("admin_notifications")
        .update({ is_read: true })
        .eq("type", "freeze_request")
        .eq("email", member.email);
    } catch (e) {}

    return NextResponse.json({ success: true, freeze: freezeRecord });
  } catch (err: any) {
    console.error("POST /api/admin/freeze error:", err);
    return NextResponse.json({ error: "Internal server error: " + err.message }, { status: 500 });
  }
}
