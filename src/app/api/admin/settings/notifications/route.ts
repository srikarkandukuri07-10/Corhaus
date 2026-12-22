import { NextResponse } from "next/server";
import { requireOwnerOrManager } from "@/lib/rbac";
import { getServiceClient } from "@/lib/auth/server";
import { getNotificationSettings } from "@/lib/push/settings";
import { hasVapidKeys } from "@/lib/push/service";
import type { NotificationToggleKey } from "@/lib/push/types";

const TOGGLE_KEYS: NotificationToggleKey[] = [
  "admin_inbox_message",
  "admin_new_lead",
  "admin_member_expiry",
  "admin_no_classes_tomorrow",
  "admin_payment_received",
  "member_booking_confirmed",
  "member_payment_confirmed",
  "member_session_reminder",
  "member_studio_holiday",
];

export async function GET() {
  try {
    const auth = await requireOwnerOrManager();
    if (!auth.ok) return auth.response;

    const service = getServiceClient();
    const settings = await getNotificationSettings(service);

    return NextResponse.json({
      settings,
      envStatus: {
        vapidConfigured: hasVapidKeys(),
        cronSecretConfigured: Boolean(process.env.CRON_SECRET?.trim()),
      },
    });
  } catch (err: any) {
    console.error("[ADMIN NOTIF SETTINGS GET] Error:", err);
    return NextResponse.json(
      { error: err.message || "Failed to load notification settings." },
      { status: 500 }
    );
  }
}

export async function PUT(req: Request) {
  try {
    const auth = await requireOwnerOrManager();
    if (!auth.ok) return auth.response;

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
    }

    const patch: Record<string, unknown> = {
      updated_by: auth.user.email || auth.user.role,
      updated_at: new Date().toISOString(),
    };

    for (const key of TOGGLE_KEYS) {
      if (typeof body[key] === "boolean") {
        patch[key] = body[key];
      }
    }

    if (body.admin_expiry_days !== undefined) {
      const days = Number(body.admin_expiry_days);
      if (!Number.isInteger(days) || days < 1 || days > 30) {
        return NextResponse.json(
          { error: "Expiry alert threshold must be between 1 and 30 days." },
          { status: 400 }
        );
      }
      patch.admin_expiry_days = days;
    }

    const service = getServiceClient();
    const { error } = await service
      .from("notification_settings")
      .upsert({ id: "default", ...patch }, { onConflict: "id" });

    if (error) {
      console.error("[ADMIN NOTIF SETTINGS PUT] Save error:", error);
      return NextResponse.json(
        { error: "Failed to save notification settings." },
        { status: 500 }
      );
    }

    const settings = await getNotificationSettings(service);
    return NextResponse.json({ success: true, settings });
  } catch (err: any) {
    console.error("[ADMIN NOTIF SETTINGS PUT] Error:", err);
    return NextResponse.json(
      { error: err.message || "Failed to save notification settings." },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  return PUT(req);
}
