/** Server-only login helpers. Uses the service role: never import in the browser. */

import { createHash, randomBytes } from "crypto";
import { NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { isAdminEmail, isDeveloperEmail } from "@/lib/constants";
import { getClientIp } from "@/lib/rateLimit";
import {
  decideAccess,
  parseEmail,
  type Access,
  type LoginLookup,
  type PrivilegedEmail,
} from "@/lib/auth/rules";

export function getServiceClient(): SupabaseClient {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/** Runs a database function and throws on failure, so checks fail closed. */
async function callDb<T>(service: SupabaseClient, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await service.rpc(name, args);
  if (error) throw new Error(`${name} failed: ${error.message}`);
  return data as T;
}

export function privilegedEmail(email: string): PrivilegedEmail {
  return { owner: isAdminEmail(email), developer: isDeveloperEmail(email) };
}

export function lookupLogin(service: SupabaseClient, email: string, phone = ""): Promise<LoginLookup> {
  return callDb<LoginLookup>(service, "login_lookup", { p_email: email, p_phone: phone || null });
}

/**
 * What a signed-in user may do right now. Read fresh from the database, so
 * removing someone takes effect on their next request.
 */
export async function getUserAccess(
  user: { id: string; email?: string | null } | null | undefined,
  service: SupabaseClient = getServiceClient()
): Promise<Access> {
  const email = parseEmail(user?.email);
  if (!user || !email) return { kind: "none", reason: "not_approved" };
  const lookup = await lookupLogin(service, email);
  // The account must have finished first login, and be this exact account.
  if (!lookup.claimed || lookup.auth_user_id !== user.id) return { kind: "none", reason: "not_approved" };
  return decideAccess(lookup, privilegedEmail(email));
}

/** Records a first password login. False when it was already completed. */
export function claimAccount(service: SupabaseClient, userId: string): Promise<boolean> {
  return callDb<boolean>(service, "claim_login", { p_user_id: userId, p_method: "password" });
}

/** Records a first Google login, and clears older passwords and sessions. */
export function claimGoogleAccount(
  service: SupabaseClient,
  userId: string,
  sessionId: string
): Promise<boolean> {
  return callDb<boolean>(service, "claim_google_login", { p_user_id: userId, p_session_id: sessionId });
}

export async function releaseClaim(service: SupabaseClient, userId: string): Promise<void> {
  const { error } = await service.from("login_claims").delete().eq("user_id", userId);
  if (error) console.error("[auth] could not release claim:", error.message);
}

export function linkLoginEmail(
  service: SupabaseClient,
  link: { kind: "staff" | "member"; id: string },
  email: string
): Promise<boolean> {
  return callDb<boolean>(service, "link_login_email", { p_kind: link.kind, p_id: link.id, p_email: email });
}

/** Finds or creates the login account. New accounts get an unusable password. */
export async function ensureAuthUser(
  service: SupabaseClient,
  email: string,
  existingId: string | null
): Promise<string> {
  if (existingId) return existingId;
  const { data, error } = await service.auth.admin.createUser({
    email,
    password: randomBytes(32).toString("base64url"),
    email_confirm: true,
  });
  if (data?.user) return data.user.id;
  // Someone may have created it a moment ago.
  const again = await lookupLogin(service, email);
  if (again.auth_user_id) return again.auth_user_id;
  throw new Error(`Could not create login account: ${error?.message}`);
}

/** Sets a password and signs out every existing session for the account. */
export async function replacePassword(
  service: SupabaseClient,
  userId: string,
  password: string
): Promise<{ ok: boolean; message?: string }> {
  const { error } = await service.auth.admin.updateUserById(userId, { password, email_confirm: true });
  if (error) return { ok: false, message: error.message };
  await callDb<null>(service, "revoke_login_sessions", { p_user_id: userId });
  return { ok: true };
}

/** Keeps display details current. Never used to decide access. */
export async function syncProfile(service: SupabaseClient, userId: string, email: string, access: Access) {
  if (access.kind === "none") return;
  const person = access.kind === "staff" ? access.staff : access.kind === "member" ? access.member : null;
  const { error } = await service.from("profiles").upsert(
    {
      id: userId,
      email,
      role: access.kind === "staff" ? "admin" : access.kind,
      ...(person ? { full_name: person.full_name, phone_number: person.phone_number ?? "" } : {}),
    },
    { onConflict: "id" }
  );
  if (error) console.error("[auth] profile sync failed:", error.message);
}

/**
 * Signs in and puts the session cookies on the response. They stay readable by
 * the browser because the dashboards query Supabase directly.
 */
export async function signInWithCookies(email: string, password: string) {
  const jar = new Map<string, { value: string; options: Record<string, unknown> }>();
  const client = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => [],
        setAll: (list) =>
          list.forEach(({ name, value, options }) =>
            jar.set(name, {
              value,
              options: { ...options, maxAge: 604800, secure: true, sameSite: "lax" },
            })
          ),
      },
    }
  );
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  return {
    user: error ? null : data.user,
    signOut: () => client.auth.signOut({ scope: "local" }),
    applyCookies<T extends NextResponse>(response: T): T {
      jar.forEach(({ value, options }, name) => response.cookies.set(name, value, options));
      return response;
    },
  };
}

// ─── Reset codes ────────────────────────────────────────────────────────────

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L
const CODE_LENGTH = 8;

export function createResetCode(): string {
  let code = "";
  while (code.length < CODE_LENGTH) {
    // Skip values past the last whole multiple so every letter is equally likely.
    const byte = randomBytes(1)[0];
    if (byte < 256 - (256 % CODE_ALPHABET.length)) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  }
  return code;
}

export function hashResetCode(userId: string, code: string): string {
  const clean = code.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return createHash("sha256").update(`${userId}:${clean}`).digest("hex");
}

export function consumeResetCode(service: SupabaseClient, userId: string, code: string): Promise<boolean> {
  return callDb<boolean>(service, "use_password_reset_code", {
    p_user_id: userId,
    p_code_hash: hashResetCode(userId, code),
  });
}

// ─── Limits ─────────────────────────────────────────────────────────────────

/**
 * Limits attempts across all servers. The per-account limit is strict; the
 * per-network one is loose because the whole studio shares one Wi-Fi address.
 * Returns a ready-made response when the caller must wait.
 */
export async function limitAuthAttempts(
  req: Request,
  service: SupabaseClient,
  action: string,
  account: string,
  perAccount = 10
): Promise<NextResponse | null> {
  const key = (value: string) => createHash("sha256").update(value).digest("hex");
  const waits = await Promise.all([
    callDb<number>(service, "hit_auth_rate_limit", {
      p_key: key(`${action}:account:${account}`),
      p_limit: perAccount,
      p_window_seconds: 900,
    }),
    callDb<number>(service, "hit_auth_rate_limit", {
      p_key: key(`${action}:network:${getClientIp(req)}`),
      p_limit: 100,
      p_window_seconds: 900,
    }),
  ]);
  const wait = Math.max(...waits);
  if (wait <= 0) return null;
  return NextResponse.json(
    { error: `Too many attempts. Please try again in ${Math.ceil(wait / 60)} minute(s).` },
    { status: 429, headers: { "Retry-After": String(wait) } }
  );
}
