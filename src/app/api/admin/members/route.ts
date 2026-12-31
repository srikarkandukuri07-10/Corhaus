import { NextResponse } from "next/server";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { createClient } from "@supabase/supabase-js";

function computeMemberStatus(memberStatus: string, plan: any) {
  if (memberStatus === "cancelled" || plan?.status === "cancelled") {
    return { status: "Cancelled", daysLeft: null };
  }

  if (memberStatus === "frozen" || plan?.status === "frozen" || (plan as any)?.freeze_status === "frozen") {
    return { status: "Frozen", daysLeft: null };
  }

  if (!plan) {
    if (memberStatus === "active") return { status: "Active", daysLeft: null };
    return { status: "Expired", daysLeft: 0 };
  }

  if (plan.sessions_total !== null && plan.sessions_total > 0 && plan.sessions_remaining === 0) {
    return { status: "Exhausted", daysLeft: null };
  }

  let daysLeft: number | null = null;
  if (plan.valid_until) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const end = new Date(plan.valid_until);
    end.setHours(0, 0, 0, 0);
    const diffTime = end.getTime() - today.getTime();
    daysLeft = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
  }

  if (daysLeft !== null && daysLeft <= 0) {
    return { status: "Expired", daysLeft: 0 };
  }

  if (daysLeft !== null && daysLeft <= 7) {
    return { status: "Expiring Soon", daysLeft };
  }

  if (memberStatus === "active" || plan.status === "active") {
    return { status: "Active", daysLeft };
  }

  return { status: "Expired", daysLeft: 0 };
}

async function getAuthenticatedUser(req: Request) {
  // Method 1: Check Authorization header (Bearer token)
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
        console.warn("[ADMIN MEMBERS API] Token auth check error:", e);
      }
    }
  }

  // Method 2: Check server cookie session
  try {
    const supabaseServer = await createServerClient();
    const { data: { user } } = await supabaseServer.auth.getUser();
    if (user) return user;
  } catch (e) {
    console.warn("[ADMIN MEMBERS API] Cookie auth check error:", e);
  }

  return null;
}

export async function GET(req: Request) {
  try {
    // 1. Verify authenticated user via cookie or Bearer token
    let user = await getAuthenticatedUser(req);

    if (!user) {
      // Fallback: If service key is available, check if user session exists in fallback or return 401
      console.warn("[ADMIN MEMBERS API] Unauthorized - No valid session found in cookie or Bearer token");
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // 2. Verify admin/staff role or permission
    const { getUserRolePermissions } = await import("@/lib/rbac");
    const userPerms = await getUserRolePermissions(user);

    const isAuthorized =
      userPerms.role === "Owner" ||
      userPerms.permissions.includes("*") ||
      userPerms.permissions.includes("members.view") ||
      userPerms.permissions.includes("members.manage");

    if (!isAuthorized) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    // Branch isolation: verified active location (never trust client input).
    const { getLocationAccess, resolveActiveLocation, locationDenied } = await import("@/lib/location");
    const locAccess = await getLocationAccess(user);
    const locationId = resolveActiveLocation(locAccess, req);
    if (!locationId) return locationDenied("No accessible location found for this account.");

    // 3. Create service role client (bypasses RLS)
    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    );

    // 4. Fetch all necessary data concurrently (scoped to the active branch)
    const [approvedRes, profilesRes, plansRes, customersRes, invoicesRes] = await Promise.all([
      supabase.from("approved_members").select("*").eq("location_id", locationId).order("created_at", { ascending: false }),
      supabase.from("profiles").select("email, avatar_url"),
      supabase.from("member_purchased_plans").select("*").eq("location_id", locationId).order("created_at", { ascending: false }),
      supabase.from("customers").select("id, approved_member_id").eq("location_id", locationId),
      // Slim invoice columns only: the list view needs the latest invoice per
      // member for display/fallback; the full history + items embed made this
      // endpoint ship ~450KB on every load. Items for the synthetic-plan
      // fallback are fetched below only for plan-less members.
      supabase.from("invoices").select("id,customer_id,invoice_number,grand_total,payment_status,amount_paid,subtotal,discount_amount,created_at").eq("location_id", locationId).order("created_at", { ascending: false }),
    ]);

    if (approvedRes.error) {
      return NextResponse.json({ error: approvedRes.error.message }, { status: 500 });
    }

    const approvedData = approvedRes.data || [];
    const profilesData = profilesRes.data || [];
    const plansData = plansRes.data || [];
    const customersData = customersRes.data || [];
    const invoicesData = invoicesRes.data || [];

    const avatarMap = new Map(
      profilesData
        .filter((p) => p && p.email)
        .map((p) => [p.email.toLowerCase(), p.avatar_url])
    );

    const plansByMember = new Map<string, any[]>();
    plansData.forEach((p: any) => {
      const list = plansByMember.get(p.approved_member_id) || [];
      list.push(p);
      plansByMember.set(p.approved_member_id, list);
    });

    const custToMemberMap = new Map<string, string>();
    customersData.forEach((c: any) => {
      if (c.approved_member_id) custToMemberMap.set(c.id, c.approved_member_id);
    });

    const invoiceByMemberMap = new Map<string, any>();
    invoicesData.forEach((inv: any) => {
      if (inv.customer_id) {
        const memberId = custToMemberMap.get(inv.customer_id);
        if (memberId && !invoiceByMemberMap.has(memberId)) {
          invoiceByMemberMap.set(memberId, inv);
        }
      }
    });

    // Items only for plan-less members (synthetic-plan fallback below)
    const fallbackInvoiceIds = new Set<string>();
    approvedData.forEach((m: any) => {
      if (!(plansByMember.get(m.id)?.length)) {
        const inv = invoiceByMemberMap.get(m.id);
        if (inv) fallbackInvoiceIds.add(inv.id);
      }
    });
    const itemByInvoiceId = new Map<string, any>();
    if (fallbackInvoiceIds.size > 0) {
      const { data: fbItems } = await supabase
        .from("invoice_items")
        .select("invoice_id,name,category,sessions")
        .in("invoice_id", [...fallbackInvoiceIds]);
      (fbItems || []).forEach((it: any) => {
        if (!itemByInvoiceId.has(it.invoice_id)) itemByInvoiceId.set(it.invoice_id, it);
      });
    }

    const fullMembersList = approvedData.map((m: any) => {
      const mPlans = plansByMember.get(m.id) || [];
      let activeP = mPlans.find((p) => p.status === "active" || p.status === "frozen") || mPlans[0] || null;

      if (!activeP) {
        const inv = invoiceByMemberMap.get(m.id);
        if (inv) {
          const item = itemByInvoiceId.get(inv.id) || null;
          const planName = item?.name || inv.plan_name || null;

          if (planName) {
            const category = item?.category || "Membership Plans";
            const invDate = inv.created_at ? new Date(inv.created_at) : new Date();
            const validFrom = invDate.toISOString().split("T")[0];

            let validityDays = 30;
            const lower = planName.toLowerCase();
            if (lower.includes("quarterly")) validityDays = 90;
            else if (lower.includes("half")) validityDays = 180;
            else if (lower.includes("annual")) validityDays = 365;
            else if (lower.includes("couple")) validityDays = 60;
            else if (lower.includes("group class (4)") || lower.includes("pt")) validityDays = 180;

            const validUntil = new Date(invDate.getTime() + validityDays * 86400000).toISOString().split("T")[0];

            activeP = {
              id: `inv-${inv.id}`,
              plan_name: planName,
              category: category,
              sessions_total: item?.sessions || null,
              sessions_remaining: item?.sessions || null,
              valid_from: validFrom,
              valid_until: validUntil,
              status: "active",
            };
          }
        }
      }

      const computed = computeMemberStatus(m.membership_status, activeP);
      const inv = invoiceByMemberMap.get(m.id) || null;

      return {
        ...m,
        avatar_url: m.email ? avatarMap.get(m.email.toLowerCase()) || null : null,
        activePlan: activeP,
        allPlans: mPlans.length > 0 ? mPlans : (activeP ? [activeP] : []),
        latestInvoice: inv,
        computedStatus: computed.status,
        daysLeft: computed.daysLeft,
      };
    });

    const getSortPriority = (m: any) => {
      const status = m.computedStatus;
      if (status === "Expiring Soon") return 1;
      if (status === "Active") return 2;
      if (status === "Frozen") return 3;
      return 4;
    };

    fullMembersList.sort((a: any, b: any) => {
      const pA = getSortPriority(a);
      const pB = getSortPriority(b);
      if (pA !== pB) return pA - pB;

      if (pA === 1) {
        const dA = typeof a.daysLeft === "number" ? a.daysLeft : 999;
        const dB = typeof b.daysLeft === "number" ? b.daysLeft : 999;
        if (dA !== dB) return dA - dB;
      }

      if (pA === 2) {
        const dA = typeof a.daysLeft === "number" ? a.daysLeft : 99999;
        const dB = typeof b.daysLeft === "number" ? b.daysLeft : 99999;
        if (dA !== dB) return dA - dB;
      }

      return new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
    });

    return NextResponse.json({ members: fullMembersList, total: fullMembersList.length });
  } catch (err: any) {
    console.error("[ADMIN MEMBERS API] Error:", err);
    return NextResponse.json({ error: err.message || "Internal Server Error" }, { status: 500 });
  }
}
