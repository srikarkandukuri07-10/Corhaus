import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { decideAccess, parseEmail } from "@/lib/auth/rules";
import { getServiceClient, limitAuthAttempts, lookupLogin, privilegedEmail } from "@/lib/auth/server";

/**
 * Emails a reset link. The reply is always the same, so it can't be used to
 * find out who has an account.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const email = parseEmail(body.email);
    if (!email) return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 });

    const service = getServiceClient();
    const limited = await limitAuthAttempts(request, service, "forgot", email, 3);
    if (limited) return limited;

    const lookup = await lookupLogin(service, email);
    if (lookup.claimed && decideAccess(lookup, privilegedEmail(email)).kind !== "none") {
      // A plain client (not the cookie one), so the link also works when it is
      // opened on a different phone or browser.
      const client = createClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        { auth: { autoRefreshToken: false, persistSession: false, flowType: "implicit" } }
      );
      const { error } = await client.auth.resetPasswordForEmail(email, {
        redirectTo: `${new URL(request.url).origin}/auth/reset-password`,
      });
      if (error) console.error("[auth/forgot-password] email not sent:", error.message);
    }

    return NextResponse.json({
      success: true,
      message:
        "If this email has an account, we've sent a reset link. If it doesn't arrive, ask the studio for a reset code.",
    });
  } catch (err) {
    console.error("[auth/forgot-password]", err);
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
