/**
 * Login rules, page rules, and a scan for unprotected APIs.
 * No network and no database. Run: npm run verify:auth
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { emailPattern } from "../src/lib/email-match";
import { kindMayUse, mayOpenAdminPage, needsLogin } from "../src/lib/auth/routes";
import {
  canIssueResetCode,
  canManageStaffRole,
  decideAccess,
  decideFirstLogin,
  isRecoverySession,
  isVerifiedGoogleSession,
  parseEmail,
  parsePhone,
  type LoginLookup,
  type MemberMatch,
  type StaffMatch,
} from "../src/lib/auth/rules";

const NOBODY = { owner: false, developer: false };
const PHONE = "9876543210";
const EMAIL = "person@example.com";

const staff = (over: Partial<StaffMatch> = {}): StaffMatch => ({
  id: "s1", full_name: "Staff", phone_number: PHONE, email: EMAIL, role: "Trainer",
  location_id: "l1", active: true, by_email: true, by_phone: false, ...over,
});
const member = (over: Partial<MemberMatch> = {}): MemberMatch => ({
  id: "m1", full_name: "Member", phone_number: PHONE, email: null, membership_status: "active",
  freeze_status: null, membership_level: null, location_id: "l1", has_access: true,
  by_email: false, by_phone: true, ...over,
});
const lookup = (over: Partial<LoginLookup> = {}): LoginLookup => ({
  staff: [], members: [], auth_user_id: null, claimed: false, ...over,
});
const first = (l: LoginLookup, phone = PHONE, who = NOBODY) =>
  decideFirstLogin(l, { email: EMAIL, phone }, who);
const reason = (r: ReturnType<typeof first>) => (r.ok ? "ok" : r.reason);

test("first login: member with no email is linked by phone", () => {
  const r = first(lookup({ members: [member()] }));
  assert.deepEqual(r, { ok: true, kind: "member", name: "Member", link: { kind: "member", id: "m1" } });
});

test("first login: member whose email is already on file needs no link", () => {
  const r = first(lookup({ members: [member({ email: EMAIL, by_email: true })] }));
  assert.ok(r.ok && r.kind === "member" && r.link === null);
});

test("first login: an email on file can never be replaced", () => {
  assert.equal(reason(first(lookup({ members: [member({ email: "real@example.com" })] }))), "email_mismatch");
  assert.equal(
    reason(first(lookup({ staff: [staff({ email: "real@example.com", by_email: false, by_phone: true })] }))),
    "email_mismatch"
  );
});

test("first login: only works once, for every kind of account", () => {
  assert.equal(reason(first(lookup({ claimed: true, members: [member({ email: EMAIL, by_email: true })] }))), "already_set_up");
  assert.equal(reason(first(lookup({ claimed: true, staff: [staff()] }), "")), "already_set_up");
  assert.equal(reason(first(lookup({ claimed: true }), "", { owner: true, developer: false })), "already_set_up");
  assert.equal(reason(first(lookup({ claimed: true }), "", { owner: false, developer: true })), "already_set_up");
});

test("first login: staff can use email only, or phone and email", () => {
  const byEmail = first(lookup({ staff: [staff()] }), "");
  assert.ok(byEmail.ok && byEmail.kind === "staff" && byEmail.link === null);
  const byPhone = first(lookup({ staff: [staff({ email: null, by_email: false, by_phone: true })] }));
  assert.ok(byPhone.ok && byPhone.kind === "staff" && byPhone.link?.id === "s1");
});

test("first login: the phone number is checked in staff before members", () => {
  const r = first(lookup({ staff: [staff({ by_phone: true })], members: [member()] }));
  assert.ok(r.ok && r.kind === "staff");
});

test("first login: owners and developers can use email only", () => {
  const owner = first(lookup(), "", { owner: true, developer: false });
  const developer = first(lookup(), "", { owner: false, developer: true });
  assert.ok(owner.ok && owner.kind === "staff");
  assert.ok(developer.ok && developer.kind === "developer");
});

test("first login: members must enter their phone number", () => {
  const known = member({ email: EMAIL, by_email: true, by_phone: false });
  assert.equal(reason(first(lookup({ members: [known] }), "")), "phone_required");
  assert.equal(reason(first(lookup({ members: [known] }), "9000000000")), "not_found");
});

test("first login: shared numbers, no access and inactive staff are refused", () => {
  assert.equal(reason(first(lookup({ members: [member(), member({ id: "m2" })] }))), "ambiguous");
  assert.equal(reason(first(lookup({ members: [member({ has_access: false })] }))), "inactive");
  assert.equal(reason(first(lookup({ staff: [staff({ active: false })] }), "")), "inactive");
  // An inactive staff number must not fall through to a member record.
  assert.equal(
    reason(first(lookup({ staff: [staff({ active: false, by_phone: true })], members: [member()] }))),
    "inactive"
  );
});

test("first login: someone else's email can't be attached to a record", () => {
  assert.equal(reason(first(lookup({ staff: [staff()], members: [member()] }))), "email_mismatch");
  const other = member({ id: "m2", email: EMAIL, by_email: true, by_phone: false });
  assert.equal(reason(first(lookup({ members: [member(), other] }))), "email_mismatch");
});

test("access: each account only opens its own portal", () => {
  assert.equal(decideAccess(lookup(), { owner: false, developer: true }).kind, "developer");
  const owner = decideAccess(lookup(), { owner: true, developer: false });
  assert.ok(owner.kind === "staff" && owner.role === "Owner");
  assert.equal(decideAccess(lookup({ staff: [staff()] }), NOBODY).kind, "staff");
  assert.equal(decideAccess(lookup({ members: [member({ by_email: true })] }), NOBODY).kind, "member");
});

test("access: a matching phone number alone never gives access", () => {
  const l = lookup({ staff: [staff({ by_email: false, by_phone: true })], members: [member()] });
  assert.deepEqual(decideAccess(l, NOBODY), { kind: "none", reason: "not_approved" });
});

test("access: removed, inactive and expired people are blocked", () => {
  assert.equal(decideAccess(lookup(), NOBODY).kind, "none");
  assert.deepEqual(decideAccess(lookup({ staff: [staff({ active: false })] }), NOBODY), {
    kind: "none", reason: "staff_inactive",
  });
  assert.equal(decideAccess(lookup({ members: [member({ by_email: true, has_access: false })] }), NOBODY).kind, "none");
});

test("emails and phones: wildcards and bad input are rejected", () => {
  assert.equal(parseEmail("  Person@Example.COM "), EMAIL);
  for (const bad of ["%@%.%", "*@example.com", "a b@example.com", "none", "", null, {}]) {
    assert.equal(parseEmail(bad), null, String(bad));
  }
  assert.equal(emailPattern("a_b%c@x.com"), "a\\_b\\%c@x.com");
  assert.equal(parsePhone("+91 98765-43210"), PHONE);
  assert.equal(parsePhone(undefined), "");
  for (const bad of ["12345", "98765432109999", {}]) assert.equal(parsePhone(bad), null);
});

const token = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`;

test("google: needs a Google session whose email matches the account", () => {
  const oauth = token({ amr: [{ method: "oauth" }] });
  const google = (email: string) => ({ email: EMAIL, identities: [{ provider: "google", identity_data: { email } }] });
  assert.equal(isVerifiedGoogleSession(oauth, google(EMAIL)), true);
  assert.equal(isVerifiedGoogleSession(oauth, google("attacker@example.com")), false);
  assert.equal(isVerifiedGoogleSession(token({ amr: [{ method: "password" }] }), google(EMAIL)), false);
  assert.equal(isVerifiedGoogleSession(oauth, { email: EMAIL, identities: [] }), false);
  assert.equal(isVerifiedGoogleSession("broken", google(EMAIL)), false);
});

test("reset links: a normal session can't be used to reset a password", () => {
  assert.equal(isRecoverySession(token({ amr: [{ method: "recovery" }] })), true);
  assert.equal(isRecoverySession(token({ amr: [{ method: "otp" }] })), true);
  assert.equal(isRecoverySession(token({ amr: [{ method: "password" }] })), false);
  assert.equal(isRecoverySession(token({})), false);
});

test("reset codes: Managers help members, only Owners help staff", () => {
  assert.equal(canIssueResetCode("Manager", "member"), true);
  assert.equal(canIssueResetCode("Manager", "staff"), false);
  assert.equal(canIssueResetCode("Owner", "staff"), true);
  assert.equal(canIssueResetCode("Owner", "developer"), false);
  assert.equal(canIssueResetCode("Receptionist", "member"), false);
});

test("staff: nobody can create or change someone above them", () => {
  assert.equal(canManageStaffRole("Manager", "Owner"), false);
  assert.equal(canManageStaffRole("Manager", " owner "), false);
  assert.equal(canManageStaffRole("Receptionist", "Manager"), false);
  assert.equal(canManageStaffRole("Manager", "Trainer"), true);
  assert.equal(canManageStaffRole("Owner", "Owner"), true);
});

test("pages: new APIs need a login, and lookalike paths aren't public", () => {
  for (const p of ["/api/brand-new", "/api/push/subscribe", "/api/admin/x", "/api/authentic", "/api/trial-data", "/api/whatsapp/diagnose", "/admin", "/member/bookings"]) {
    assert.equal(needsLogin(p), true, p);
  }
  for (const p of ["/api/auth/login", "/api/trial", "/api/trial/classes", "/api/webhooks/razorpay", "/api/whatsapp/webhook", "/trial", "/membership-info"]) {
    assert.equal(needsLogin(p), false, p);
  }
});

test("pages: accounts can't enter another portal", () => {
  assert.equal(kindMayUse("/api/admin/members", "member"), false);
  assert.equal(kindMayUse("/api/admin/members", "developer"), false);
  assert.equal(kindMayUse("/member", "staff"), false);
  assert.equal(kindMayUse("/developer/support", "staff"), false);
  assert.equal(kindMayUse("/admin", "staff"), true);
});

test("pages: admin pages follow the role's permissions", () => {
  const none = () => false;
  assert.equal(mayOpenAdminPage("/admin/reports", "Manager", none), false);
  assert.equal(mayOpenAdminPage("/admin/reports", "Trainer", (k) => k === "reports.view"), true);
  assert.equal(mayOpenAdminPage("/admin/billing/invoices", "Trainer", none), false);
  assert.equal(mayOpenAdminPage("/admin/settings/invoice-settings", "Trainer", () => true), false);
  assert.equal(mayOpenAdminPage("/admin/settings/invoice-settings", "Manager", none), true);
  assert.equal(mayOpenAdminPage("/admin/settings/roles", "Manager", () => true), false);
  assert.equal(mayOpenAdminPage("/admin/settings/roles", "Owner", none), true);
  assert.equal(mayOpenAdminPage("/admin", "Other", none), true);
});

// ─── Scan the real code ─────────────────────────────────────────────────────

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? files(full) : [full];
  });
}
const rel = (f: string) => path.relative(process.cwd(), f).replace(/\\/g, "/");

test("every method of every admin API checks access", () => {
  // These answer only about the caller, and check for a signed-in user.
  const selfOnly = ["my-permissions", "my-profile"];
  const CHECK = /requireStaff\(|requireOwnerOrManager\(|verifyApiPermission\(|requireWhatsapp\(|getUserRolePermissions\(|hasPermission\(/;
  const missing: string[] = [];

  for (const file of files("src/app/api/admin").filter((f) => f.endsWith("route.ts"))) {
    if (selfOnly.some((name) => rel(file).includes(`/admin/${name}/`))) continue;
    const source = fs.readFileSync(file, "utf8");
    const blocks = source.split(/^\s*(?=(?:export )?async function \w+)/m);
    const bodies = new Map<string, string>();
    for (const block of blocks) {
      const name = block.match(/^(?:export )?async function (\w+)/)?.[1];
      if (name) bodies.set(name, block);
    }
    // A method is covered by its own check, or by a helper in the same file.
    const covered = (name: string, seen = new Set<string>()): boolean => {
      const body = bodies.get(name);
      if (!body || seen.has(name)) return false;
      seen.add(name);
      if (CHECK.test(body)) return true;
      return [...bodies.keys()].some((h) => h !== name && new RegExp(`\\b${h}\\(`).test(body) && covered(h, seen));
    };
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      if (bodies.has(method) && !covered(method)) missing.push(`${rel(file)} ${method}`);
    }
  }
  assert.deepEqual(missing, []);
});

test("no code trusts a saved role, editable details or wildcard emails", () => {
  const problems: string[] = [];
  for (const file of files("src").filter((f) => /\.tsx?$/.test(f))) {
    const source = fs.readFileSync(file, "utf8");
    if (/profile\??\.role === "(admin|developer)"/.test(source)) problems.push(`${rel(file)}: saved role`);
    if (/user_metadata\??\.(phone_number|has_password|password_set_at)/.test(source)) problems.push(`${rel(file)}: user_metadata`);
    if (/\.ilike\("(email|customer_email|applicant_email)", (?!emailPattern\()/.test(source)) problems.push(`${rel(file)}: unescaped email search`);
    if (/isAdminByEmail|role === "Manager" \|\|/.test(source) && rel(file).includes("/api/")) problems.push(`${rel(file)}: permission shortcut`);
    if (/VAPID_PRIVATE_KEY\s*=\s*"/.test(source)) problems.push(`${rel(file)}: hardcoded key`);
  }
  assert.deepEqual(problems, []);
});
