import { NextResponse } from "next/server";
import { isRecoverySession, MIN_PASSWORD_LENGTH, parseEmail, PORTAL_PATH } from "@/lib/auth/rules";
import {
  consumeResetCode,
  getServiceClient,
  getUserAccess,
  limitAuthAttempts,
  lookupLogin,
  replacePassword,
  signInWithCookies,
  syncProfile,
} from "@/lib/auth/server";

/** Sets a new password using an emailed reset link OR a code from the studio. */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { password, accessToken, code } = body;
    if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
      return NextResponse.json(
        { error: `Your password must be at least ${MIN_PASSWORD_LENGTH} characters.` },
        { status: 400 }
      );
    }

    const service = getServiceClient();
    let userId: string | null = null;
    let email: string | null = null;

    if (typeof accessToken === "string" && accessToken) {
      const limited = await limitAuthAttempts(request, service, "reset-link", accessToken);
      if (limited) return limited;
      // Supabase verifies the token first. Only then do we read how it was made.
      const { data, error } = await service.auth.getUser(accessToken);
      if (!error && data.user && isRecoverySession(accessToken)) {
        userId = data.user.id;
        email = parseEmail(data.user.email);
      }
      if (!userId || !email) {
        return NextResponse.json({ error: "This reset link has expired. Please request a new one." }, { status: 401 });
      }
    } else {
      email = parseEmail(body.email);
      if (!email || typeof code !== "string" || !code.trim()) {
        return NextResponse.json({ error: "Please enter your email and reset code." }, { status: 400 });
      }
      const limited = await limitAuthAttempts(request, service, "reset-code", email);
      if (limited) return limited;
      const lookup = await lookupLogin(service, email);
      if (lookup.claimed && lookup.auth_user_id && (await consumeResetCode(service, lookup.auth_user_id, code))) {
        userId = lookup.auth_user_id;
      }
      if (!userId) {
        return NextResponse.json({ error: "That email or code is incorrect, or the code has expired." }, { status: 401 });
      }
    }

    // Unfinished accounts must use first login, and removed people stay out.
    const access = await getUserAccess({ id: userId, email }, service);
    if (access.kind === "none") {
      return NextResponse.json({ error: "This account doesn't have access. Please contact the studio." }, { status: 403 });
    }

    const changed = await replacePassword(service, userId, password);
    if (!changed.ok) {
      return NextResponse.json({ error: changed.message || "That password can't be used." }, { status: 400 });
    }

    const session = await signInWithCookies(email, password);
    if (!session.user) {
      return NextResponse.json({ error: "Your password was changed. Please sign in." }, { status: 409 });
    }
    await syncProfile(service, userId, email, access);
    return session.applyCookies(NextResponse.json({ success: true, redirectUrl: PORTAL_PATH[access.kind] }));
  } catch (err) {
    console.error("[auth/reset-password]", err);
    return NextResponse.json({ error: "We couldn't reset your password. Please try again." }, { status: 500 });
  }
}
