/**
 * Login rules as plain functions: no database and no network, so every rule
 * can be tested directly (scripts/verify-auth.ts).
 */

export interface StaffMatch {
  id: string;
  full_name: string;
  phone_number: string | null;
  email: string | null;
  role: string;
  location_id: string | null;
  active: boolean;
  by_email: boolean;
  by_phone: boolean;
}

export interface MemberMatch {
  id: string;
  full_name: string;
  phone_number: string | null;
  email: string | null;
  membership_status: string;
  freeze_status: string | null;
  membership_level: string | null;
  location_id: string | null;
  has_access: boolean;
  by_email: boolean;
  by_phone: boolean;
}

/** What the login_lookup() database function returns. */
export interface LoginLookup {
  staff: StaffMatch[];
  members: MemberMatch[];
  auth_user_id: string | null;
  /** True once this email's account has finished first login. */
  claimed: boolean;
}

export interface PrivilegedEmail {
  owner: boolean;
  developer: boolean;
}

export type AccountKind = "developer" | "staff" | "member";

export const PORTAL_PATH: Record<AccountKind, string> = {
  developer: "/developer/support",
  staff: "/admin",
  member: "/member",
};

export { MIN_PASSWORD_LENGTH } from "@/lib/auth/password";

// "%" and "*" are valid in addresses but are wildcards in database searches.
const EMAIL_PATTERN = /^[^\s@%*]+@[^\s@%*]+\.[^\s@%*]+$/;

/** Returns a clean email, or null when it is not valid. */
export function parseEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && EMAIL_PATTERN.test(email) ? email : null;
}

/** Returns "" when nothing was entered, or null when it is not a valid number. */
export function parsePhone(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string") return null;
  const digits = value.replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 13 ? digits.slice(-10) : null;
}

export type Access =
  | { kind: "developer" }
  | { kind: "staff"; role: string; staff: StaffMatch | null }
  | { kind: "member"; member: MemberMatch }
  | { kind: "none"; reason: "not_approved" | "staff_inactive" };

/**
 * Which portal a signed-in email may use. Only the verified login email
 * counts: never a saved profile role, a phone number or user metadata.
 */
export function decideAccess(lookup: LoginLookup, privileged: PrivilegedEmail): Access {
  if (privileged.developer) return { kind: "developer" };

  const staffMatches = lookup.staff.filter((s) => s.by_email);
  const activeStaff = staffMatches.find((s) => s.active) ?? null;
  if (privileged.owner) return { kind: "staff", role: "Owner", staff: activeStaff };
  if (activeStaff) return { kind: "staff", role: activeStaff.role, staff: activeStaff };
  if (staffMatches.length > 0) return { kind: "none", reason: "staff_inactive" };

  const member = lookup.members.find((m) => m.by_email && m.has_access);
  if (member) return { kind: "member", member };
  return { kind: "none", reason: "not_approved" };
}

export type FirstLogin =
  | {
      ok: true;
      kind: AccountKind;
      name: string;
      /** Set when the email must be saved on the record found by phone. */
      link: { kind: "staff" | "member"; id: string } | null;
    }
  | {
      ok: false;
      reason: "already_set_up" | "not_found" | "inactive" | "ambiguous" | "email_mismatch" | "phone_required";
    };

/**
 * First login. The phone number is checked first, against staff and then
 * members. Staff, owners and developers may also use just their email.
 */
export function decideFirstLogin(
  lookup: LoginLookup,
  input: { email: string; phone: string },
  privileged: PrivilegedEmail
): FirstLogin {
  if (privileged.developer || privileged.owner) {
    if (lookup.claimed) return { ok: false, reason: "already_set_up" };
    return {
      ok: true,
      kind: privileged.developer ? "developer" : "staff",
      name: lookup.staff.find((s) => s.by_email)?.full_name ?? "",
      link: null,
    };
  }

  const finish = (
    kind: "staff" | "member",
    record: { id: string; full_name: string; email: string | null }
  ): FirstLogin => {
    // An email already on file is never replaced.
    if (record.email && record.email !== input.email) return { ok: false, reason: "email_mismatch" };
    // Nor can an email that belongs to someone else be attached here.
    const usedElsewhere =
      lookup.staff.some((s) => s.by_email && s.id !== record.id) ||
      lookup.members.some((m) => m.by_email && m.id !== record.id);
    if (!record.email && usedElsewhere) return { ok: false, reason: "email_mismatch" };
    if (lookup.claimed) return { ok: false, reason: "already_set_up" };
    return { ok: true, kind, name: record.full_name, link: record.email ? null : { kind, id: record.id } };
  };

  if (input.phone) {
    const staff = lookup.staff.filter((s) => s.by_phone);
    const activeStaff = staff.filter((s) => s.active);
    if (activeStaff.length > 1) return { ok: false, reason: "ambiguous" };
    if (activeStaff.length === 1) return finish("staff", activeStaff[0]);
    if (staff.length > 0) return { ok: false, reason: "inactive" };

    const members = lookup.members.filter((m) => m.by_phone);
    const allowed = members.filter((m) => m.has_access);
    if (allowed.length > 1) return { ok: false, reason: "ambiguous" };
    if (allowed.length === 1) {
      // This email would open the staff portal, so it cannot be a member login.
      if (lookup.staff.some((s) => s.by_email)) return { ok: false, reason: "email_mismatch" };
      return finish("member", allowed[0]);
    }
    if (members.length > 0) return { ok: false, reason: "inactive" };
  }

  const staffByEmail = lookup.staff.filter((s) => s.by_email);
  const activeByEmail = staffByEmail.find((s) => s.active);
  if (activeByEmail) return finish("staff", activeByEmail);
  if (staffByEmail.length > 0) return { ok: false, reason: "inactive" };

  return { ok: false, reason: input.phone ? "not_found" : "phone_required" };
}

export const FIRST_LOGIN_MESSAGES: Record<Extract<FirstLogin, { ok: false }>["reason"], string> = {
  already_set_up: "This account is already set up. Please sign in with your email and password, or use Forgot password.",
  not_found: "We couldn't find an account with these details. Please check them or contact the studio.",
  inactive: "This account doesn't have access right now. Please contact the studio.",
  ambiguous: "More than one account uses this phone number. Please contact the studio so we can set up your login.",
  email_mismatch: "This email doesn't match the account for these details. Please use the email the studio has on file, or contact the studio.",
  phone_required: "Please enter the phone number you gave the studio.",
};

/** Reads a token's contents. Only use on tokens Supabase issued or verified. */
function readClaims(accessToken: string): Record<string, unknown> {
  try {
    return JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url").toString("utf8"));
  } catch {
    return {};
  }
}

function signInMethods(accessToken: string): string[] {
  const { amr } = readClaims(accessToken);
  if (!Array.isArray(amr)) return [];
  return amr.map((m) => (typeof m === "string" ? m : String((m as { method?: unknown })?.method)));
}

export function readSessionId(accessToken: string): string | null {
  const id = readClaims(accessToken).session_id;
  return typeof id === "string" ? id : null;
}

/** True when the session came from an emailed link, not a normal sign-in. */
export function isRecoverySession(accessToken: string): boolean {
  return signInMethods(accessToken).some((m) => m === "recovery" || m === "otp" || m === "magiclink");
}

/**
 * True only when THIS session came from Google and Google's email is the
 * account's email. Being signed in some other way is not enough.
 */
export function isVerifiedGoogleSession(
  accessToken: string,
  user: {
    email?: string | null;
    identities?: { provider: string; identity_data?: Record<string, unknown> | null }[] | null;
  }
): boolean {
  const usedOAuth = signInMethods(accessToken).includes("oauth");
  const email = parseEmail(user.email);
  return (
    usedOAuth &&
    email !== null &&
    (user.identities ?? []).some(
      (i) => i.provider === "google" && parseEmail(i.identity_data?.email) === email
    )
  );
}

/** Owners manage everyone, Managers everyone except Owners, others neither. */
export function canManageStaffRole(actorRole: string, targetRole: string): boolean {
  if (actorRole === "Owner") return true;
  const target = targetRole.trim().toLowerCase();
  if (target === "owner") return false;
  return target !== "manager" || actorRole === "Manager";
}

export { canIssueResetCode } from "@/lib/auth/reset-permission";
