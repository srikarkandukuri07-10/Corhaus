import { NextResponse } from "next/server";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { createClient } from "@supabase/supabase-js";

async function getAdminClient() {
  const supabase = await createServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Unauthorized", status: 401 };
  const { getUserRolePermissions } = await import("@/lib/rbac");
  const userPerms = await getUserRolePermissions(user);
  if (userPerms.role === "Member" || userPerms.role === "Guest") return { error: "Forbidden", status: 403 };
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  const serviceClient = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
  return { client: serviceClient, serviceClient, user };
}

export async function GET(req: Request) {
  try {
    const { verifyApiPermission } = await import("@/lib/rbac");
    const check = await verifyApiPermission("members.trial");
    if (!check.authorized) return check.response!;
    const auth = await getAdminClient();
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    // Branch isolation: verified active location (never trust client input).
    const { getLocationAccess, resolveActiveLocation, locationDenied } = await import("@/lib/location");
    const locAccess = await getLocationAccess(auth.user);
    const locationId = resolveActiveLocation(locAccess, req);
    if (!locationId) return locationDenied("No accessible location found for this account.");
    const { data, error } = await auth.client.from("leads").select("id,full_name,phone_number,email,source,source_detail,primary_location,interest,convertibility,pipeline_stage,assigned_to,follow_up_at,follow_up_completed_at,follow_up_outcome,notes,preferred_time,message,converted_member_id,converted_at,payment_status,created_at,updated_at,location_id").eq("location_id", locationId).order("created_at", { ascending: false });
    if (error) {
      // Graceful handling for DBs where migration hasn't run yet
      if (error.code === "42P01" || error.message?.includes("leads") || error.code === "PGRST204") {
        return NextResponse.json({ data: [], error: "Leads table not yet migrated. Please run 044_create_leads_table.sql in Supabase SQL Editor.", needsMigration: true });
      }
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return NextResponse.json({ data: data || [] });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Internal server error" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const { verifyApiPermission } = await import("@/lib/rbac");
    const check = await verifyApiPermission("members.trial");
    if (!check.authorized) return check.response!;
    const auth = await getAdminClient();
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

    // Branch isolation: verified active location (never trust client input).
    const { getLocationAccess, resolveActiveLocation, locationDenied } = await import("@/lib/location");
    const locAccess = await getLocationAccess(auth.user);
    const leadLocationId = resolveActiveLocation(locAccess, req);
    if (!leadLocationId) return locationDenied("No accessible location found for this account.");

    const body = await req.json();
    const { full_name, phone_number, email, source, primary_location, interest, convertibility, pipeline_stage, assigned_to, follow_up_at, notes, preferred_time, message } = body;

    if (!full_name?.trim()) return NextResponse.json({ error: "Full Name is required" }, { status: 400 });
    const cleanPhone = (phone_number || "").replace(/\D/g, "");
    if (cleanPhone.length !== 10) return NextResponse.json({ error: "Phone must be 10 digits" }, { status: 400 });
    if (!email?.trim()) return NextResponse.json({ error: "Email is required" }, { status: 400 });
    const emailTrimmed = email.trim().toLowerCase();
    if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(emailTrimmed)) return NextResponse.json({ error: "Invalid email" }, { status: 400 });

    const allowedSources = ["Walk-in", "Phone", "Instagram", "Website", "WhatsApp", "Referral", "Facebook", "Google", "Other"];
    const allowedConvert = ["Hot", "Warm", "Cold"];
    const allowedStage = ["New", "Converted", "Trial booked", "Trial attended"];
    const allowedInterests = ["General Membership", "Personal Training", "Group Classes", "Yoga", "Zumba", "CrossFit", "Kickboxing/MMA", "Trial Class", "Just Enquiring", "Other", "Reformer Pilates", "Mat Pilates", "Private Session"];

    if (!source || !allowedSources.includes(source)) return NextResponse.json({ error: "Valid Source is required" }, { status: 400 });
    if (!convertibility || !allowedConvert.includes(convertibility)) return NextResponse.json({ error: "Convertibility (Hot, Warm or Cold) is required" }, { status: 400 });
    if (!pipeline_stage || !allowedStage.includes(pipeline_stage)) return NextResponse.json({ error: "Status (New, Converted, Trial booked or Trial attended) is required" }, { status: 400 });
    if (interest && !allowedInterests.includes(interest)) return NextResponse.json({ error: "Invalid Interest" }, { status: 400 });

    // New leads always land in the verified active branch.
    const record: Record<string, unknown> = {
      full_name: full_name.trim(),
      phone_number: cleanPhone,
      email: emailTrimmed,
      source,
      primary_location: primary_location || "CorhausPilates - Main Branch",
      interest: interest || null,
      convertibility,
      pipeline_stage,
      assigned_to: assigned_to || null,
      follow_up_at: follow_up_at || null,
      notes: notes || null,
      preferred_time: preferred_time || null,
      message: message || null,
      location_id: leadLocationId,
    };

    const { data, error } = await auth.client.from("leads").insert(record).select("*").single();
    if (error) {
      if (error.code === "42P01" || error.code === "PGRST204" || error.message?.includes("leads")) {
        return NextResponse.json({ error: "Leads table not yet migrated. Please run 044_create_leads_table.sql in Supabase SQL Editor. Meanwhile, use Trial Members.", needsMigration: true }, { status: 503 });
      }
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return NextResponse.json({ data, success: true });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Internal server error" }, { status: 500 });
  }
}
