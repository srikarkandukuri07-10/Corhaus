import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { decideAccess, isVerifiedGoogleSession, parseEmail, PORTAL_PATH, readSessionId } from "@/lib/auth/rules";
import {
  claimGoogleAccount,
  getServiceClient,
  lookupLogin,
  privilegedEmail,
  syncProfile,
} from "@/lib/auth/server";

/** Where Google sends people back. Handles first and later Google logins. */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const jar = new Map<string, { value: string; options: object }>();
  const go = (path: string) => {
    const res = NextResponse.redirect(`${origin}${path}`);
    jar.forEach(({ value, options }, name) => res.cookies.set(name, value, options));
    return res;
  };

  // A fresh code is required: an existing session is never enough.
  const code = searchParams.get("code");
  if (!code) return go("/auth/login?error=auth_failed");

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (list) => list.forEach(({ name, value, options }) => jar.set(name, { value, options })),
      },
    }
  );
  const refuse = async (error: string) => {
    await supabase.auth.signOut({ scope: "local" });
    return go(`/auth/login?error=${error}`);
  };

  try {
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (error || !data.session) return go("/auth/login?error=auth_failed");

    const { user, access_token: accessToken } = data.session;
    const email = parseEmail(user.email);
    const sessionId = readSessionId(accessToken);
    if (!email || !sessionId || !isVerifiedGoogleSession(accessToken, user)) return refuse("auth_failed");

    const service = getServiceClient();
    const lookup = await lookupLogin(service, email);
    const access = decideAccess(lookup, privilegedEmail(email));
    if (access.kind === "none") return refuse(access.reason);
    if (lookup.auth_user_id !== user.id) return refuse("auth_failed");

    // A false result only means it was claimed a moment ago, which is fine:
    // Google has proved this person owns the email address.
    if (!lookup.claimed) await claimGoogleAccount(service, user.id, sessionId);

    await syncProfile(service, user.id, email, access);
    return go(PORTAL_PATH[access.kind]);
  } catch (err) {
    console.error("[auth/callback]", err);
    return refuse("auth_failed");
  }
}
