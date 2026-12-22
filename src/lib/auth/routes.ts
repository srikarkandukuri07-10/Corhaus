/** Which paths are public, and what each protected page needs. */

// Everything else under /api requires a login, so a new route starts locked.
const PUBLIC_API = [
  "/api/auth",
  "/api/trial",
  "/api/webhooks/razorpay", // checks Razorpay's signature
  "/api/whatsapp/webhook", // checks Meta's signature
  "/api/whatsapp/cron", // checks CRON_SECRET
  "/api/cron", // checks CRON_SECRET
  "/api/referral/request",
  "/api/referral/validate",
  "/api/holidays/active",
];

const PROTECTED_PAGES = ["/admin", "/member", "/developer"];

// The most specific match wins.
const PAGE_PERMISSIONS: Record<string, string> = {
  "/admin/members": "members.view",
  "/admin/inbox": "members.view",
  "/admin/trial-members": "members.trial",
  "/admin/leads": "members.trial",
  "/admin/freeze": "members.edit",
  "/admin/classes": "classes.view",
  "/admin/previous-classes": "classes.view",
  "/admin/pt": "pt.view",
  "/admin/scanner": "attendance.scan",
  "/admin/billing": "billing.view",
  "/admin/cancelled": "classes.bookings",
  "/admin/discounts": "billing.apply_discounts",
  "/admin/packages": "packages.view",
  "/admin/expenses": "expenses.view",
  "/admin/reports": "reports.view",
  "/admin/staff": "staff.view",
  "/admin/support": "support.view",
};

/** "/admin/pt" matches "/admin/pt/x" but never "/admin/pthing". */
export function isUnder(pathname: string, base: string): boolean {
  return pathname === base || pathname.startsWith(`${base}/`);
}

export function isApi(pathname: string): boolean {
  return isUnder(pathname, "/api");
}

export function needsLogin(pathname: string): boolean {
  if (isApi(pathname)) return !PUBLIC_API.some((base) => isUnder(pathname, base));
  return PROTECTED_PAGES.some((base) => isUnder(pathname, base));
}

/** Whether this kind of account may use a protected path at all. */
export function kindMayUse(pathname: string, kind: "developer" | "staff" | "member"): boolean {
  if (isUnder(pathname, "/admin") || isUnder(pathname, "/api/admin")) return kind === "staff";
  if (isUnder(pathname, "/member") || isUnder(pathname, "/api/member")) return kind === "member";
  if (isUnder(pathname, "/developer")) return kind === "developer";
  return true; // shared APIs, such as support, which do their own checks
}

export function mayOpenAdminPage(
  pathname: string,
  role: string,
  hasPermission: (key: string) => boolean
): boolean {
  if (role === "Owner") return true;
  if (isUnder(pathname, "/admin/settings/roles") || isUnder(pathname, "/admin/settings/locations")) return false;
  if (isUnder(pathname, "/admin/settings")) return role === "Manager";
  const base = Object.keys(PAGE_PERMISSIONS)
    .filter((b) => isUnder(pathname, b))
    .sort((a, b) => b.length - a.length)[0];
  return !base || hasPermission(PAGE_PERMISSIONS[base]);
}
