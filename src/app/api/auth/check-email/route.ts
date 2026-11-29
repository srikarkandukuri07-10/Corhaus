import { NextResponse } from "next/server";
import { decideFirstLogin, FIRST_LOGIN_MESSAGES, parseEmail, parsePhone } from "@/lib/auth/rules";
import { getServiceClient, limitAuthAttempts, lookupLogin, privilegedEmail } from "@/lib/auth/server";

/** Says which step comes next. Read-only: it never changes any record. */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const email = parseEmail(body.email);
    const phone = parsePhone(body.phone);
    if (!email) return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 });
    if (phone === null) return NextResponse.json({ error: "Please enter a valid 10-digit phone number." }, { status: 400 });

    const service = getServiceClient();
    const limited = await limitAuthAttempts(request, service, "check", phone || email, 20);
    if (limited) return limited;

    const lookup = await lookupLogin(service, email, phone);
    const result = decideFirstLogin(lookup, { email, phone }, privilegedEmail(email));
    if (result.ok) return NextResponse.json({ next: "set_password" });
    if (result.reason === "already_set_up") return NextResponse.json({ next: "password" });
    return NextResponse.json({ error: FIRST_LOGIN_MESSAGES[result.reason] }, { status: 403 });
  } catch (err) {
    console.error("[auth/check-email]", err);
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
