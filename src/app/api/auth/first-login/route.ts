import { NextResponse } from "next/server";
import {
  decideFirstLogin,
  FIRST_LOGIN_MESSAGES,
  MIN_PASSWORD_LENGTH,
  parseEmail,
  parsePhone,
  PORTAL_PATH,
} from "@/lib/auth/rules";
import {
  claimAccount,
  ensureAuthUser,
  getServiceClient,
  getUserAccess,
  limitAuthAttempts,
  linkLoginEmail,
  lookupLogin,
  privilegedEmail,
  releaseClaim,
  replacePassword,
  signInWithCookies,
  syncProfile,
} from "@/lib/auth/server";

/** First login only: links the email, sets the first password and signs in. */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const email = parseEmail(body.email);
    const phone = parsePhone(body.phone);
    const password = body.password;
    if (!email) return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 });
    if (phone === null) return NextResponse.json({ error: "Please enter a valid 10-digit phone number." }, { status: 400 });
    if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
      return NextResponse.json(
        { error: `Your password must be at least ${MIN_PASSWORD_LENGTH} characters.` },
        { status: 400 }
      );
    }

    const service = getServiceClient();
    const limited = await limitAuthAttempts(request, service, "first-login", phone || email);
    if (limited) return limited;

    const lookup = await lookupLogin(service, email, phone);
    const result = decideFirstLogin(lookup, { email, phone }, privilegedEmail(email));
    if (!result.ok) {
      return NextResponse.json({ error: FIRST_LOGIN_MESSAGES[result.reason] }, { status: 403 });
    }

    // Claim BEFORE changing anything. The database lets only one request win.
    const userId = await ensureAuthUser(service, email, lookup.auth_user_id);
    if (!(await claimAccount(service, userId))) {
      return NextResponse.json({ error: FIRST_LOGIN_MESSAGES.already_set_up }, { status: 403 });
    }

    // Password first, email link second: if the password is rejected, the
    // email has not been saved and the person can simply try again.
    try {
      const changed = await replacePassword(service, userId, password);
      if (!changed.ok) {
        await releaseClaim(service, userId);
        return NextResponse.json({ error: changed.message || "That password can't be used." }, { status: 400 });
      }
      if (result.link && !(await linkLoginEmail(service, result.link, email))) {
        await releaseClaim(service, userId);
        return NextResponse.json({ error: FIRST_LOGIN_MESSAGES.email_mismatch }, { status: 403 });
      }
    } catch (err) {
      await releaseClaim(service, userId);
      throw err;
    }

    const session = await signInWithCookies(email, password);
    if (!session.user) {
      return NextResponse.json(
        { error: "Your password is set. Please sign in with your email and new password." },
        { status: 409 }
      );
    }
    const access = await getUserAccess(session.user, service);
    if (access.kind === "none") {
      return NextResponse.json({ error: FIRST_LOGIN_MESSAGES.inactive }, { status: 403 });
    }
    await syncProfile(service, userId, email, access);
    return session.applyCookies(NextResponse.json({ success: true, redirectUrl: PORTAL_PATH[access.kind] }));
  } catch (err) {
    console.error("[auth/first-login]", err);
    return NextResponse.json({ error: "We couldn't set up your login. Please try again." }, { status: 500 });
  }
}
