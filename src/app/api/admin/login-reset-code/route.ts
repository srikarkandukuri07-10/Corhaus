import { NextResponse } from "next/server";
import { canIssueResetCode, decideAccess, parseEmail } from "@/lib/auth/rules";
import { createResetCode, hashResetCode, lookupLogin, privilegedEmail } from "@/lib/auth/server";
import { getLocationAccess } from "@/lib/location";
import { requireStaff } from "@/lib/rbac";

const VALID_MINUTES = 30;

/** Creates a one-time reset code. Shown once; only its hash is stored. */
export async function POST(request: Request) {
  try {
    const auth = await requireStaff();
    if (!auth.ok) return auth.response;
    const { service, user, role } = auth;

    const { kind, id } = await request.json().catch(() => ({}));
    if ((kind !== "member" && kind !== "staff") || typeof id !== "string") {
      return NextResponse.json({ error: "Choose a member or staff member." }, { status: 400 });
    }
    if (!canIssueResetCode(role, kind)) {
      return NextResponse.json({ error: "You don't have permission to create this code." }, { status: 403 });
    }

    const { data: target, error } = await service
      .from(kind === "member" ? "approved_members" : "staff_members")
      .select("email, location_id")
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    const branches = (await getLocationAccess(user)).locationIds;
    if (!target || !branches.includes(target.location_id)) {
      return NextResponse.json({ error: "Account not found in your branch." }, { status: 404 });
    }

    const email = parseEmail(target.email);
    const lookup = email ? await lookupLogin(service, email) : null;
    if (!email || !lookup?.claimed || !lookup.auth_user_id) {
      return NextResponse.json(
        { error: "They haven't set up their login yet. Ask them to use First-time login." },
        { status: 409 }
      );
    }
    // Check who the email REALLY opens, so a Manager can't reach a staff or
    // owner login through a member record that shares its email.
    const access = decideAccess(lookup, privilegedEmail(email));
    if (access.kind === "none" || !canIssueResetCode(role, access.kind)) {
      return NextResponse.json({ error: "You can't create a code for this account." }, { status: 403 });
    }

    const code = createResetCode();
    const { error: saveError } = await service.from("password_reset_codes").upsert({
      user_id: lookup.auth_user_id,
      code_hash: hashResetCode(lookup.auth_user_id, code),
      attempts: 0,
      expires_at: new Date(Date.now() + VALID_MINUTES * 60_000).toISOString(),
      created_by: user.id,
      created_at: new Date().toISOString(),
    });
    if (saveError) throw saveError;

    return NextResponse.json(
      { code: `${code.slice(0, 4)}-${code.slice(4)}`, email, validMinutes: VALID_MINUTES },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("[admin/login-reset-code]", err);
    return NextResponse.json({ error: "Couldn't create a reset code. Please try again." }, { status: 500 });
  }
}
