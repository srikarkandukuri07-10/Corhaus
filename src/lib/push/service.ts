import webpush from "web-push";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { isAdminEmail } from "@/lib/constants";
import { isNotificationEnabled } from "./settings";
import type { NotificationToggleKey } from "./types";

export interface PushSubscriptionData {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface NotificationPayload {
  title: string;
  body: string;
  icon?: string;
  badge?: string;
  url?: string;
  tag?: string;
  data?: Record<string, any>;
}

const ADMIN_STAFF_ROLES = new Set(["owner", "manager"]);

function getServiceClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export function hasVapidKeys(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() &&
      process.env.VAPID_PRIVATE_KEY?.trim()
  );
}

function ensureVapidConfig(): boolean {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim() || "mailto:admin@corhaus.com";

  if (!publicKey || !privateKey) {
    console.error("[PUSH] VAPID keys are not set, so notifications are off.");
    return false;
  }

  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    return true;
  } catch (err) {
    console.error("[PUSH] Error configuring VAPID details:", err);
    return false;
  }
}

/**
 * Sends a push notification to a specific subscription endpoint.
 * Automatically cleans up unsubscribed / expired endpoints (HTTP 404, 410).
 */
export async function sendPushNotification(
  sub: PushSubscriptionData,
  payload: NotificationPayload
): Promise<boolean> {
  if (!ensureVapidConfig()) return false;

  const pushSubscription = {
    endpoint: sub.endpoint,
    keys: {
      p256dh: sub.p256dh,
      auth: sub.auth,
    },
  };

  const formattedPayload = JSON.stringify({
    title: payload.title,
    body: payload.body,
    icon: payload.icon || "/corhaus-logo.png",
    badge: payload.badge || "/corhaus-badge.png",
    data: {
      url: payload.url || "/",
      ...payload.data,
    },
    tag: payload.tag || `corhaus-${Date.now()}`,
  });

  try {
    await webpush.sendNotification(pushSubscription, formattedPayload, {
      TTL: 60 * 60 * 24, // 24 hours
    });
    return true;
  } catch (err: any) {
    if (err.statusCode === 404 || err.statusCode === 410) {
      console.log(`[PUSH] Cleaning expired subscription: ${sub.endpoint.slice(0, 30)}...`);
      try {
        const supabase = getServiceClient();
        await supabase.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
      } catch (dbErr) {
        console.warn("[PUSH] Could not delete expired subscription:", dbErr);
      }
    } else {
      console.error("[PUSH] Send error:", err.statusCode, err.message);
    }
    return false;
  }
}

async function dispatchToSubscriptions(
  subs: PushSubscriptionData[],
  payload: NotificationPayload
): Promise<number> {
  if (!subs || subs.length === 0) return 0;

  const unique = new Map<string, PushSubscriptionData>();
  for (const s of subs) {
    if (s.endpoint && !unique.has(s.endpoint)) {
      unique.set(s.endpoint, s);
    }
  }

  let successCount = 0;
  await Promise.all(
    Array.from(unique.values()).map(async (s) => {
      const ok = await sendPushNotification(s, payload);
      if (ok) successCount++;
    })
  );
  return successCount;
}

/**
 * Resolves any member/customer/auth UUIDs into all candidate auth user IDs
 * so sendPushToUser works regardless of whether the caller passes auth.users.id,
 * approved_members.id, or customers.id.
 */
async function resolveUserIds(supabase: SupabaseClient, id: string): Promise<string[]> {
  const ids = new Set<string>([id]);
  const emails = new Set<string>();

  try {
    const [{ data: am }, { data: cust }] = await Promise.all([
      supabase.from("approved_members").select("email").eq("id", id).maybeSingle(),
      supabase.from("customers").select("email").eq("id", id).maybeSingle(),
    ]);

    if (am?.email) emails.add(am.email.trim().toLowerCase());
    if (cust?.email) emails.add(cust.email.trim().toLowerCase());

    if (emails.size > 0) {
      const emailList = Array.from(emails);
      const [{ data: claims }, { data: profiles }] = await Promise.all([
        supabase.from("login_claims").select("user_id").in("email", emailList),
        supabase.from("profiles").select("id").in("email", emailList),
      ]);
      for (const c of claims || []) {
        if (c.user_id) ids.add(c.user_id);
      }
      for (const p of profiles || []) {
        if (p.id) ids.add(p.id);
      }
    }
  } catch (err) {
    console.warn("[PUSH] User ID resolution warning:", err);
  }

  return Array.from(ids);
}

/**
 * Sends a notification to all devices registered to a specific user (member, staff, or developer).
 */
export async function sendPushToUser(
  userId: string,
  payload: NotificationPayload,
  settingKey?: NotificationToggleKey
): Promise<number> {
  if (!userId) return 0;
  const supabase = getServiceClient();

  if (settingKey && !(await isNotificationEnabled(settingKey, supabase))) {
    return 0;
  }

  const candidateIds = await resolveUserIds(supabase, userId);
  const { data: subs } = await supabase
    .from("push_subscriptions")
    .select("endpoint, p256dh, auth")
    .in("user_id", candidateIds);

  return dispatchToSubscriptions(subs || [], payload);
}

/**
 * Sends a notification ONLY to active Owners and Managers (Admins).
 * Trainers, Receptionists, and other non-admin staff are excluded.
 */
export async function sendPushToAdmins(
  payload: NotificationPayload,
  settingKey?: NotificationToggleKey
): Promise<number> {
  const supabase = getServiceClient();

  if (settingKey && !(await isNotificationEnabled(settingKey, supabase))) {
    return 0;
  }

  const { data: subs, error } = await supabase
    .from("push_subscriptions")
    .select("endpoint, p256dh, auth, user_id, role, staff_role")
    .in("role", ["admin", "staff", "owner", "manager"]);

  if (error || !subs || subs.length === 0) return 0;

  const legacyUserIds = Array.from(
    new Set(
      subs
        .filter((s: any) => !s.staff_role && s.user_id)
        .map((s: any) => s.user_id as string)
    )
  );

  const legacyAdminUserIds = new Set<string>();
  if (legacyUserIds.length > 0) {
    const { data: claims } = await supabase
      .from("login_claims")
      .select("user_id, email")
      .in("user_id", legacyUserIds);

    if (claims && claims.length > 0) {
      const emails = claims.map((c: any) => c.email).filter(Boolean);
      const { data: staffRows } = await supabase
        .from("staff_members")
        .select("email, role, employment_status")
        .in("email", emails);

      const emailRoleMap = new Map<string, string>();
      for (const st of staffRows || []) {
        if (st.email && st.employment_status !== "Inactive") {
          emailRoleMap.set(st.email.trim().toLowerCase(), (st.role || "").trim().toLowerCase());
        }
      }

      for (const c of claims) {
        const em = (c.email || "").trim().toLowerCase();
        const stRole = emailRoleMap.get(em) || "";
        if (isAdminEmail(em) || ADMIN_STAFF_ROLES.has(stRole)) {
          legacyAdminUserIds.add(c.user_id);
        }
      }
    }
  }

  const eligibleSubs = subs.filter((s: any) => {
    if (s.staff_role) {
      return ADMIN_STAFF_ROLES.has(String(s.staff_role).trim().toLowerCase());
    }
    if (s.role === "owner" || s.role === "manager" || s.role === "admin") {
      return s.user_id ? legacyAdminUserIds.has(s.user_id) : true;
    }
    return s.user_id ? legacyAdminUserIds.has(s.user_id) : false;
  });

  return dispatchToSubscriptions(eligibleSubs, payload);
}

/**
 * Sends a notification to all users with a specific role ('admin', 'staff', 'member', 'developer').
 * Note: 'admin' is strictly scoped to Owners and Managers.
 */
export async function sendPushToRole(
  role: "admin" | "staff" | "member" | "developer",
  payload: NotificationPayload,
  settingKey?: NotificationToggleKey
): Promise<number> {
  if (role === "admin") {
    return sendPushToAdmins(payload, settingKey);
  }

  const supabase = getServiceClient();
  if (settingKey && !(await isNotificationEnabled(settingKey, supabase))) {
    return 0;
  }

  const query = supabase.from("push_subscriptions").select("endpoint, p256dh, auth");
  if (role === "staff") {
    query.in("role", ["admin", "staff", "owner", "manager"]);
  } else {
    query.eq("role", role);
  }

  const { data: subs, error } = await query;
  if (error || !subs || subs.length === 0) return 0;

  return dispatchToSubscriptions(subs, payload);
}

/**
 * Broadcasts a push notification to ALL registered devices (e.g. for Studio Holidays).
 */
export async function broadcastPush(
  payload: NotificationPayload,
  settingKey?: NotificationToggleKey
): Promise<number> {
  const supabase = getServiceClient();
  if (settingKey && !(await isNotificationEnabled(settingKey, supabase))) {
    return 0;
  }

  const { data: subs, error } = await supabase
    .from("push_subscriptions")
    .select("endpoint, p256dh, auth");

  if (error || !subs || subs.length === 0) return 0;

  return dispatchToSubscriptions(subs, payload);
}
