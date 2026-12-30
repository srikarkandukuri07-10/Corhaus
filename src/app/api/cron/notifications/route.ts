import { NextResponse } from "next/server";
import crypto from "crypto";
import { getServiceClient } from "@/lib/auth/server";
import { runMemberExpiryAlerts, runTomorrowClassesCheck } from "@/lib/push/jobs";

export async function GET(req: Request) {
  const authHeader = req.headers.get("authorization") || "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const cronSecret = process.env.CRON_SECRET?.trim();

  const secretOk = (() => {
    if (!cronSecret || !token) return false;
    const a = Buffer.from(token, "utf8");
    const b = Buffer.from(cronSecret, "utf8");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  })();
  if (!secretOk) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const supabase = getServiceClient();
    const [expiry, tomorrowClasses] = await Promise.all([
      runMemberExpiryAlerts(supabase),
      runTomorrowClassesCheck(supabase, { enforceAfternoonWindow: false }),
    ]);

    return NextResponse.json({
      success: true,
      expiry,
      tomorrowClasses,
    });
  } catch (err: any) {
    console.error("[CRON NOTIFICATIONS] Error:", err);
    return NextResponse.json({ error: err.message || "Internal error" }, { status: 500 });
  }
}
