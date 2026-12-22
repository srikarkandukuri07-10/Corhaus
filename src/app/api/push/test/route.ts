import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getUserAccess } from "@/lib/auth/server";
import { hasVapidKeys, sendPushToUser } from "@/lib/push/service";
import { PORTAL_PATH } from "@/lib/auth/rules";

/**
 * Temporary authenticated endpoint so a logged-in user can verify push delivery
 * on their own subscribed device(s). Never exposes cross-user or public sends.
 */
export async function POST(req: Request) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    const access = await getUserAccess(user);

    if (!user || access.kind === "none") {
      return NextResponse.json({ error: "Please sign in." }, { status: 401 });
    }

    if (!hasVapidKeys()) {
      return NextResponse.json(
        {
          success: false,
          sentCount: 0,
          error: "Server VAPID keys are not configured in environment variables yet.",
        },
        { status: 503 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const title =
      typeof body?.title === "string" && body.title.trim()
        ? body.title.trim().slice(0, 120)
        : "🔔 Corhaus Test Notification";
    const message =
      typeof body?.body === "string" && body.body.trim()
        ? body.body.trim().slice(0, 300)
        : "Push notifications are active and working for your account.";

    const sentCount = await sendPushToUser(user.id, {
      title,
      body: message,
      url: PORTAL_PATH[access.kind],
      tag: `test-${user.id}-${Date.now()}`,
    });

    if (sentCount === 0) {
      return NextResponse.json(
        {
          success: false,
          sentCount: 0,
          error: "No active push subscription found for this device. Try disabling and re-enabling alerts.",
        },
        { status: 200 }
      );
    }

    return NextResponse.json({ success: true, sentCount });
  } catch (err: any) {
    console.error("[PUSH TEST] Error:", err);
    return NextResponse.json({ error: err.message || "Internal error" }, { status: 500 });
  }
}
