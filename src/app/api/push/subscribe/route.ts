import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getServiceClient, getUserAccess } from "@/lib/auth/server";
import { hasVapidKeys } from "@/lib/push/service";

async function getSubscriber() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const access = await getUserAccess(user);
  return user && access.kind !== "none" ? { userId: user.id, access } : null;
}

export async function GET() {
  try {
    const subscriber = await getSubscriber();
    if (!subscriber) {
      return NextResponse.json({ error: "Please sign in." }, { status: 401 });
    }

    return NextResponse.json({
      publicKey: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() || null,
      serverConfigured: hasVapidKeys(),
    });
  } catch (err: any) {
    console.error("[PUSH SUBSCRIBE GET] Error:", err);
    return NextResponse.json({ error: err.message || "Internal error" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const subscriber = await getSubscriber();
    if (!subscriber) return NextResponse.json({ error: "Please sign in." }, { status: 401 });

    const body = await req.json();
    const { subscription } = body;

    if (!subscription || !subscription.endpoint || !subscription.keys) {
      return NextResponse.json({ error: "Invalid subscription payload" }, { status: 400 });
    }

    const { endpoint, keys } = subscription;
    const { p256dh, auth } = keys;

    if (!p256dh || !auth) {
      return NextResponse.json({ error: "Missing subscription keys" }, { status: 400 });
    }

    const supabase = getServiceClient();
    const userAgent = req.headers.get("user-agent") || "";
    const staffRole =
      subscriber.access.kind === "staff"
        ? subscriber.access.role || "Staff"
        : subscriber.access.kind === "developer"
        ? "Developer"
        : "Member";

    const { error } = await supabase.from("push_subscriptions").upsert(
      {
        endpoint,
        p256dh,
        auth,
        user_id: subscriber.userId,
        role: subscriber.access.kind === "staff" ? "staff" : subscriber.access.kind,
        staff_role: staffRole,
        user_agent: userAgent.slice(0, 500),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "endpoint" }
    );

    if (error) {
      console.error("[PUSH SUBSCRIBE] Upsert error:", error);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, staffRole });
  } catch (err: any) {
    console.error("[PUSH SUBSCRIBE] Server error:", err);
    return NextResponse.json({ error: err.message || "Internal error" }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const subscriber = await getSubscriber();
    if (!subscriber) return NextResponse.json({ error: "Please sign in." }, { status: 401 });

    const body = await req.json();
    const { endpoint } = body;

    if (!endpoint) {
      return NextResponse.json({ error: "Endpoint required" }, { status: 400 });
    }

    const supabase = getServiceClient();
    await supabase
      .from("push_subscriptions")
      .delete()
      .eq("endpoint", endpoint)
      .eq("user_id", subscriber.userId);

    return NextResponse.json({ success: true });
  } catch (err: any) {
    console.error("[PUSH UNSUBSCRIBE] Error:", err);
    return NextResponse.json({ error: err.message || "Internal error" }, { status: 500 });
  }
}
