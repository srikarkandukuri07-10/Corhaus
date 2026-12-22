import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  type NotificationSettings,
  type NotificationToggleKey,
} from "./types";

function createServiceClient(): SupabaseClient {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  );
}

export async function getNotificationSettings(
  supabase?: SupabaseClient
): Promise<NotificationSettings> {
  try {
    const client = supabase ?? createServiceClient();
    const { data, error } = await client
      .from("notification_settings")
      .select("*")
      .eq("id", "default")
      .maybeSingle();

    if (error || !data) {
      return { ...DEFAULT_NOTIFICATION_SETTINGS };
    }

    return {
      admin_inbox_message: data.admin_inbox_message ?? true,
      admin_new_lead: data.admin_new_lead ?? true,
      admin_member_expiry: data.admin_member_expiry ?? true,
      admin_expiry_days: Number(data.admin_expiry_days) || 7,
      admin_no_classes_tomorrow: data.admin_no_classes_tomorrow ?? true,
      admin_payment_received: data.admin_payment_received ?? true,
      member_booking_confirmed: data.member_booking_confirmed ?? true,
      member_payment_confirmed: data.member_payment_confirmed ?? true,
      member_session_reminder: data.member_session_reminder ?? true,
      member_studio_holiday: data.member_studio_holiday ?? true,
      updated_by: data.updated_by ?? null,
      updated_at: data.updated_at ?? null,
    };
  } catch (err) {
    console.warn("[PUSH SETTINGS] Failed to load notification settings, using defaults:", err);
    return { ...DEFAULT_NOTIFICATION_SETTINGS };
  }
}

export async function isNotificationEnabled(
  key: NotificationToggleKey,
  supabase?: SupabaseClient
): Promise<boolean> {
  const settings = await getNotificationSettings(supabase);
  return Boolean(settings[key]);
}
