import { NextResponse } from "next/server";
import { decideAccess, parseEmail, PORTAL_PATH } from "@/lib/auth/rules";
import {
  getServiceClient,
  limitAuthAttempts,
  lookupLogin,
  privilegedEmail,
  signInWithCookies,
  syncProfile,
} from "@/lib/auth/server";

const WRONG_DETAILS =
  "The email or password is incorrect. If this is your first time signing in, choose First-time login.";

/** Email and password. The portal depends only on who the verified email is. */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const email = parseEmail(body.email);
    if (!email || typeof body.password !== "string" || !body.password) {
      return NextResponse.json({ error: "Please enter your email and password." }, { status: 400 });
    }

    const service = getServiceClient();
    const limited = await limitAuthAttempts(request, service, "login", email);
    if (limited) return limited;

    const session = await signInWithCookies(email, body.password);
    if (!session.user) return NextResponse.json({ error: WRONG_DETAILS }, { status: 401 });

    const lookup = await lookupLogin(service, email);
    if (!lookup.claimed || lookup.auth_user_id !== session.user.id) {
      await session.signOut();
      return NextResponse.json({ error: WRONG_DETAILS }, { status: 401 });
    }

    const access = decideAccess(lookup, privilegedEmail(email));
    if (access.kind === "none") {
      await session.signOut();
      // The password was right, so it is safe to say why access was refused.
      const error =
        access.reason === "staff_inactive"
          ? "Your staff account is inactive. Please contact your manager."
          : "Your account doesn't have access right now. Please contact the studio about your plan.";
      return NextResponse.json({ error }, { status: 403 });
    }

    await syncProfile(service, session.user.id, email, access);
    return session.applyCookies(NextResponse.json({ success: true, redirectUrl: PORTAL_PATH[access.kind] }));
  } catch (err) {
    console.error("[auth/login]", err);
    return NextResponse.json({ error: "We couldn't sign you in. Please try again." }, { status: 500 });
  }
}
