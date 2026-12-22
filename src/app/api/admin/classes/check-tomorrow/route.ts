import { NextResponse } from "next/server";
import { requireStaff } from "@/lib/rbac";
import { getServiceClient } from "@/lib/auth/server";
import { runMemberExpiryAlerts, runTomorrowClassesCheck } from "@/lib/push/jobs";

export async function POST() {
  return GET();
}

export async function GET() {
  try {
    const auth = await requireStaff();
    if (!auth.ok) return auth.response;

    const supabase = getServiceClient();
    const [tomorrowClasses, expiry] = await Promise.all([
      runTomorrowClassesCheck(supabase, { enforceAfternoonWindow: true }),
      runMemberExpiryAlerts(supabase),
    ]);

    return NextResponse.json({
      success: true,
      tomorrowClasses,
      expiry,
    });
  } catch (err: any) {
    console.error("[CHECK TOMORROW CLASSES] Error:", err);
    return NextResponse.json({ error: err.message || "Internal error" }, { status: 500 });
  }
}
