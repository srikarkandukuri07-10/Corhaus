# 01 — Project & feature map

## Identity / infra

| Thing | Value |
|---|---|
| Product | Corhaus Pilates studio platform (owner: Srikar Kandukuri) |
| Repo | `srikarkandukuri07-10/Corhaus`, working dir `corhaus2` |
| Prod URL | https://corhaus-x8w6.vercel.app (Vercel project `corhaus-x8w6`) |
| Stack | Next.js 16.3.5 (App Router), React 19.2, TypeScript 5, Tailwind (PostCSS) |
| Database/Auth/Storage | Supabase project `zmzevqorbdogwishiahw` (Postgres + Auth + Storage + Realtime + Edge Functions) |
| Vercel regions | `bom1` (Mumbai) since 31 Dec 2026 perf deploy — keep aligned with DB region |
| Payments | Razorpay (trial payments + invoice payment links) |
| Messaging | Meta WhatsApp Cloud API; Web Push (VAPID) |
| Standalone worker | `worker/src/*` — long-running WhatsApp worker (separate deploy, own `node_modules`) |
| Branches (locations) | `locations` table; Kompally (`main-studio`, active) + Banjara Hills (inactive). Active branch is **server-derived per request** (`src/lib/location.ts`), never trusted from client. Almost every query filters `location_id = activeLocationId`. |

## How to run / verify

```bash
npm run dev          # local dev
npm run typecheck    # tsc --noEmit — MUST pass before every commit
npm run build        # production build
npm run lint
```

Env vars (names only — values live in `.env.local`, never commit):
`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
`SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_EMAIL(S)`, `DEVELOPER_EMAILS`,
`RAZORPAY_KEY_ID/SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `CRON_SECRET`,
`NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`,
`WHATSAPP_ENABLED`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`,
`WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_GRAPH_VERSION`,
`WHATSAPP_*_TEMPLATE`, `WHATSAPP_REMINDER_WINDOW_*`, `WHATSAPP_AUTO_REPLY_TEXT`.

## Request/auth architecture (read before touching anything)

- **Proxy gate** `src/lib/supabase/proxy.ts` runs on pages+APIs: login →
  `getUserAccess()` (`src/lib/auth/server.ts`, kinds: `developer|staff|member|none`
  from `src/lib/auth/rules.ts`) → kindMayUse → for `/admin/*` pages
  `mayOpenAdminPage()` (`src/lib/auth/routes.ts`: `PAGE_PERMISSIONS` map,
  settings = Owner/Manager, settings/roles+locations = Owner only).
  Failures redirect pages to `/admin/access-denied`, APIs get 401/403 JSON.
- **RBAC** `src/lib/rbac.ts`: Owner bypasses everything (`"*"`). Others get
  exactly their `role_permissions` rows (tables `roles`, `permissions`,
  `role_permissions`; 48 catalogued action_keys like `members.view`,
  `billing.create`, `pt.log`). `has_database_permission(text)` SQL mirrors it
  in RLS. Client: `usePermissions()` (60s module cache, refresh events).
  Server: `getUserRolePermissions()` memoized 60s per warm lambda.
  UI rule (owner-mandated, Dec 2026): **no permission → element hidden entirely**,
  never a lock/dimmed/"not accessible" placeholder.
- **Layouts block rendering** until permissions resolve (admin layout spinner) —
  that's why permissions latency = perceived latency everywhere.
- **Canonical member identity** (055/058/061/062): `approved_members` is the
  member record (email + phone identity); `profiles` = auth.users mirror.
  Member access requires an active purchased plan (`member_purchased_plans`)
  under the canonical rules in `src/lib/auth-canonical.ts`.

## Feature map (admin = `/admin/*`, staff-facing)

| Area | Page(s) | API(s) | Notes |
|---|---|---|---|
| Dashboard | `admin/page.tsx` | `GET /api/admin/dashboard` | KPI cards: today's classes, members, month revenue, check-ins. Loads classes/data + dashboard in parallel. |
| Members | `admin/members/page.tsx` (+`[id]/history`) | `GET/POST /api/admin/members`, `[id]`, `[id]/history`, `delete` | List API computes per-member plan/status/days-left server-side. Freeze/unfreeze/edit/delete actions in detail drawer. |
| Trial members | `admin/trial-members/page.tsx` | `/api/admin/trial-members(+/[id]/convert)`, `trial-settings` | Trials are **separate** from leads (owner rule). Convert → member. |
| Leads & Enquiries | `admin/leads/page.tsx` | `/api/admin/leads(+/[id])` | CRM pipeline (New…Converted/Lost). Gated by `members.trial` perm in Corhaus. |
| Classes & Schedule | `admin/classes/page.tsx`, `classes/new` | `classes/data`, `classes/schedule`, `classes/assign`, `classes/cancel`, `classes/previous`, `classes/check-tomorrow` | Week board; `class_types` = 2 Reformer types; instances in `classes`. Realtime + (now 60s) safety poll. Data windowed −30d…+90d in `classes/data`. |
| Previous classes | `admin/previous-classes/page.tsx` | `classes/previous` | History view. |
| Cancelled bookings | `admin/cancelled/page.tsx` | (direct queries + realtime) | |
| PT Scheduler | `admin/pt/page.tsx` | `pt/notify` (+ direct `pt_sessions`/`pt_assignments`) | Trainers dropdown = Active staff whose role/designation/specialization matches trainer/instructor. `pt_assignments` = recurring schedule rows; `pt_sessions` = instances. |
| Attendance | `admin/scanner/page.tsx` | `/api/attendance/scan`, `member-scan`, `token`; `admin/attendance/manual` | Static QR (045) + token QR. Frozen members blocked at scan/booking. |
| Billing | `admin/billing/page.tsx`, `billing/invoices`, `billing/plan-items` | `billing/invoice-number`, `payment-link`, `decrement-stock`; direct inserts from page | Invoice chain: `customers → invoices → invoice_items → member_purchased_plans`. Number = `COR-YYYY-NNNN` for new; historical numbers preserved (INV-/PF-/MGD-). |
| Packages & Plans | `admin/packages/page.tsx` | `billing-plan-items` API + direct | Catalogue = `billing_plan_items` by category. |
| Discounts | `admin/discounts/page.tsx` | `admin/discounts(+/[id])` | Gated `billing.apply_discounts`. |
| Expenses | `admin/expenses/page.tsx` | `admin/expenses(+/categories,/[id])` | |
| Reports | `admin/reports/page.tsx` | `GET /api/admin/reports` | All metrics via shared `src/lib/reportMetrics.ts` (same engine as dashboard cards). JS aggregation over fetched rows. |
| Staff & Trainers | `admin/staff/page.tsx` | `admin/staff` | `staff_members`; pt_available flag; salary/bank fields (only 1 migrated pay record exists). |
| Freeze | `admin/freeze/page.tsx` | `admin/freeze(+/request,/resume)` | See freeze semantics below. |
| Inbox (WhatsApp) | `admin/inbox/page.tsx` | `admin/whatsapp/*` (conversations, templates, jobs, connect, settings, test, status, unread-count, preview, members) | `requireWhatsapp(perm)` in `src/lib/whatsapp/admin.ts`. 30s polling. |
| Support | `admin/support/page.tsx` | `/api/support/tickets(+/[id]), messages, upload, attachment` | Member-facing tickets; staff replies. |
| Settings | `admin/settings/*` | `settings/business-profile(+logo)`, `settings/invoice`, `settings/cancellation-policy`, `settings/freeze-policies`, `settings/notifications`, `locations(+/[id])`, `roles(+/[id]/permissions)` | Owner = roles+locations; Manager also settings; Receptionist/Trainer: no Settings at all (nav hidden + proxy-blocked). |
| Profile | `admin/profile`, `admin/my-profile` API | | Staff own profile incl. pt_available toggle. |
| Notifications (push) | `NotificationsButton` in layout | `/api/push/subscribe`, `push/notify-payment`; cron `/api/cron/notifications` (Vercel cron daily) | Web Push via VAPID; jobs in `src/lib/push/jobs.ts`. |

## Member portal (`/member/*`, kind=member)

Dashboard (`member/page.tsx`), My bookings, Attendance history, QR scanner
(member shows code), **Freeze self-service** (`member/freeze` + `/api/member/freeze`),
Referrals. APIs: `/api/member/book` (freeze-blocked, credit/capacity checks),
`/api/member/cancel`, `/api/member/reminders`, `/api/member/cancellation-policy`.
Booking writes go through APIs (direct REST writes intentionally blocked by 062).

## Public flows

- **Trial booking** `/book-trial`, `/trial` → `POST /api/trial/create-order`
  (server-priced from active "Trial Session" plan, rate-limited) → Razorpay
  checkout → `/api/trial/verify-payment` (HMAC + payment fetch + idempotency)
  **and/or** `/api/webhooks/razorpay` (HMAC timing-safe; fulfils if browser
  dies) → `trial_members` + booking + invoice via `src/lib/razorpay/trialFulfilment.ts`.
- **Referral** `/referral` + `/api/referral/{validate,request,resolve}` (rate-limited).
- **Holidays** public read `/api/holidays/active`.
- Legal pages under `(legal)/*`. Developer support portal `/developer/support`.

## Data model essentials (51 tables; see `corhaus_probe.json` in scratch for full column lists from live OpenAPI)

Core chain: `approved_members` (member) ← `member_purchased_plans` (plan with
`valid_from/valid_until`, sessions_total/remaining, status
active|expired|cancelled, `freeze_status` active|frozen|freeze_requested,
`freezes_used`) → `invoices` (customer_id → `customers`) → `invoice_items`.
**Plan status CHECK only allows active/expired/cancelled — never write
`status='frozen'`** (freeze lives in `freeze_status` + `membership_freezes`).
`classes` (instances) ← `bookings` → `attendance`; `class_types` catalogue.
`leads` (CRM, stage in `pipeline_stage`) is **separate** from `trial_members`
(trial bookings; status Scheduled|Attended|No Show|Converted).
`staff_members` (+ `staff_locations` junction, `roles`/`permissions`/`role_permissions`).
Auth support: `profiles`, `password_reset_codes`, `login_claims`,
`auth_rate_limits`, `forgot_login_requests`. Ops: `whatsapp_*`, `push_subscriptions`,
`notification_dispatch_log`, `admin_notifications`, `support_tickets/messages`,
`expenses(+categories)`, `member_discounts`, `referral_codes/requests`,
`membership_credit_tiers`, `business_profile`, `studio_holidays`, `locations`.

Timezone: business dates are IST. `freeze_end`/`valid_until` are inclusive dates.
Daily job = Supabase Edge Function `daily-plan-expiry` (midnight IST) → RPC
`check_plan_expiry()` (migration 019, extended by 064): expire plans →
auto-resume ended freezes → deactivate members with no active plan.

## Freeze semantics (critical, hard-won)

- Freeze = `membership_freezes` row (status active) + `freeze_status='frozen'`
  on plan **and** member + `valid_until` extended by freeze days **at freeze time**.
- Frozen blocks booking + scan (`api/member/book`, `api/attendance/member-scan`,
  member dashboard banner). Login itself is **not** freeze-blocked.
- Resume (manual APIs set record `resumed`+`resumed_at`, statuses → active).
  Migration 064 adds auto-resume in the daily job (owner believes applied
  30 Dec — **verify** `pg_get_functiondef('check_plan_expiry')` in dashboard).
- Max 2 freezes per plan (`freezes_used`).

## Migrations

`supabase/migrations/001…066` (see 03 doc for status of 064/065/066).
Key eras: 001–022 founding schema/billing seeds; 023–034 classes/PT/trials;
036–042 RBAC + RLS hardening; 044–053 leads/trials/Razorpay; 054 multi-branch
(`location_id` everywhere); 055–058 canonical auth + WhatsApp; 060–063 push +
login foundation + access-rule enforcement (062 is the big RLS tightening);
064 auto-unfreeze; 065 anon hardening; 066 perf indexes.
**Live DB ≠ repo text in places** (062+ dashboard-applied tweaks) — probe live
before assuming.
