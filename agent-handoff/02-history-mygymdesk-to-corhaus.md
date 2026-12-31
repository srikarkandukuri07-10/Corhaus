# 02 — History: MyGymDesk → Corhaus migration & everything since

All dates IST, 2026. Owner decisions are marked ◆.

## Before Dec 28: two systems, one earlier partial migration

- Studio ran on **MyGymDesk** (`app.mygymdesk.in`, tenant "CorhausPilates –
  Main Branch", tenant_id `f7aab201-ed78-4178-837b-cdf83983c684`, backend
  Supabase-compatible at `db.mygymdesk.in`). Owner Srikar staff account.
- Corhaus already existed in production with an **earlier partial migration**
  from MyGymDesk done by someone else: most people already present
  (164 members, 315 leads, 106 trials, 9 staff), plan catalogue seeded
  (31 items), and **283 invoices numbered `MGD-…`** matching source bills.
  That earlier copy was incomplete/stale in places (see divergences below).
- Prod code last changed 22 Dec (`main` @ `129f230`) until the 31 Dec merges.

## Dec 28 — Migration run 1 (the big copy)

Method ◆: hybrid — Leads CSV export via UI (417 rows, verified = API count)
+ read-only API GETs inside the logged-in browser session. **Zero writes to
MyGymDesk ever** (still true today). Corhaus backup taken first
(`scratch/migration-source/corhaus-backup-2026-12-28/backup.json` — local only).
Mapping report before any write (`MIGRATION_REPORT.md` in scratch).

Owner decisions ◆:
- Trials ≠ Leads: trial-stage leads → `trial_members` only; other leads → `leads`
- Expired members: basic details only for now; cancelled subs: full info
- Skip existing persons (match by 10-digit phone; email rarely present in source)
- Insert missing plans/invoices **linked to existing** Corhaus persons
- Cancelled invoices skipped; drafts → `due`
- Attendance/bookings history deferred; files/PDFs/photos deferred
- Only common fields (no schema changes for non-common columns)
- Dry-run + backup first

**Source inventory (tenant-scoped):** members 200 · class_subscriptions 293 ·
pt_assignments 3 · freezes 29 · attendance check-ins 40 · bills 367 ·
bill_items 371 · payments 370 · invoices 379 (372 INV + 7 PF proforma) ·
leads 417 (352 plain + 65 trial-stage) · follow_ups 114 ·
profiles 183 · class_bookings 1,978 · class_sessions 4,858 · staff 9 (+1 pay
record) · class_packages 15 · pt_plans 9 · products 4.

**Inserted run 1:** staff +3 · members +37 · catalogue +2 · customers +49 ·
invoices +94 · invoice_items +84 · leads +69 · trials +62 · plans +262
(259 class subs + 3 PT). Counts verified by recount.
**Exceptions (36, in `exceptions_dryrun.json`):** 1 no-phone member (CP000192),
11 cancelled invoices, 6 short-phone leads/trials, 18 plans (10 date-overlap
dupes of pre-existing plans, 7 on cancelled bills, 1 without bill).
Overlap reality: 162/200 members, 278/352 plain leads, 6/9 staff already in
Corhaus by phone — hence small insert counts. Only 24/293 source subscriptions
existed as Corhaus plans before; run 1 closed most of that gap.
Caveats baked in: emails missing for 161/200 members (Corhaus email nullable —
fine); non-common fields dropped (gender, DOB, medical, notes×144, member_code,
portal accounts×175 — passwords cannot migrate); payment splits collapsed to
`amount_paid` (no payments table in Corhaus); invoice PDFs not copied (deferred).

## Dec 30 — Sync run 2

Fresh extract + fresh backup (`scratch/migration-run2-2026-12-30/`). Deltas
since Dec 28: members +4 (CP000203–206), leads +3, invoices +2
(INV-2026-00373/374), subs +4, freezes +2 (incl. Chinmai's freeze starting
that day), bookings +16. Inserted exactly those (+1 trial, +1 customer,
+1 item, +4 plans), zero errors first pass. **Caught pre-insert:** PT
assignments had no dedup in the builder and would have duplicated the 3 PT
plans from run 1 — fixed in run-2 builder.
Counts after run 2: members 205 · leads 386 · trials 169 · staff 12 ·
invoices 387 · plans 298 · customers 232.

## Dec 30 — Full field audit (the "prove it's correct" pass)

Independent re-derivation vs live Corhaus: 1,278 records checked
(540 inserted-by-us, 738 pre-existing). **41 mismatches; zero confirmed copy
mistakes in inserted data.** 18 on our rows were all source drift
Dec 28→30 (2 leads converted, 1 follow-up set, 1 member exhausted, 6 plans'
sessions used, PF invoice's 2nd payment) or audit pairing artifacts
(same-day duplicate Trial subs; multi-invoice bills). 23 on pre-existing rows:
stale statuses/sessions from the earlier partial migration + name variants.
Drift patch applied to our 10 rows (leads×3, member×1, plans×5, invoice×1);
re-audit left only the 3 artifacts. Report: `AUDIT_REPORT.md` (run2 scratch).

## Dec 30 — Frozen-members investigation & patches

Owner spotted: Members list shows Active, detail→Subscriptions shows Frozen.
Exhaustively verified (fresh API + live UI click-through of all 26
freeze-history members): **exactly 2 currently frozen** —
CP000189 Komaragiri Ramya (medical freeze 28–30 Dec) and CP000164 Chinmai
Kodam (freeze 30 Dec–04 Jan). Patched Corhaus to mirror MyGymDesk
(end dates extended 08→10 Jan / 15→20 Jan 2027, `freeze_status='frozen'`,
freezes_used=1, freeze records inserted).
Also found + patched the same drift class: **Vaishnavi CP000198** (freeze
completed 28 Dec, Corhaus still frozen → activated + completed record) and
**Sarojini CP000141** (pre-existing row: Frozen/6-left/active → Expired/4/freeze
cleared + completed record). ⚠️ During this we discovered Corhaus' own admin
freeze API writes plan `status='frozen'`, which the DB CHECK rejects — silently
failing in prod. Fixed in code (branch `fix/freeze-plan-status`, merged 31 Dec).
**Ramya** was manually unfrozen 31 Dec (freeze ended 30 Dec; record resumed).

## Dec 30–31 — RBAC alignment (MyGymDesk → Corhaus)

Extracted MyGymDesk matrix (Owner 100, Manager 98, Receptionist 42, Trainer 18
UI-counted; DB joins 111/109/45/19) and Corhaus live state. Applied DB changes:
Receptionist 18→27 perms (+dashboard.view, classes.create, packages.view,
pt.log, expenses.view/create, whatsapp.view/send/manage), Trainer corrected
(+members.view/details, −classes.create/edit, pt.cancel, staff.view).
Kept `support.reply` for Receptionist (front-desk job; no MG equivalent).
Code (branch `fix/rbac-hide-inaccessible`): nav/topbar/billing-subitems/
members/packages/PT actions now **hidden entirely** without permission
(previously dimmed links → Access Denied page). Owner rule going forward:
hide, don't deny-show. Notes: `scratch/RBAC_NOTES.md`.

## Dec 30–31 — Security sweep

Live anon-key probes (read + write-attempt with invalid row). **Writes blocked
everywhere ✓. Reads: 26 tables returned HTTP 200 — corrected probe showed
0 rows on all of them (RLS filters anon out): no leak today**, but anon held
GRANTs (defense-in-depth risk). Also verified: no service-role in client code,
no hardcoded secrets, WhatsApp routes gated via `requireWhatsapp()`, Razorpay
webhook timing-safe HMAC, trial payment signature+fetch+rate-limit+idempotent,
order amount server-priced, referral rate-limited, crons secret-gated,
CSP/X-Frame/nosniff present. Fixes pushed (`fix/security-hardening`):
timing-safe compares (verify-payment, 2 crons), generic errors on
member-facing routes (push/support/trial-classes; 148 staff-route occurrences
remain, low risk), HSTS + Permissions-Policy. **Migration 065 applied by owner
30 Dec — verified: anon now 401 on all 27 tables.**

## Dec 31 — The crash, restart, and performance rounds

Midday: app became unusably slow/crashed under real multi-user load.
Diagnosis (measured live): **Vercel healthy (~200ms), Supabase DB completely
unresponsive** (every REST query >15s timeout; stateless health endpoints
answered fine; Supabase platform status green → project-specific saturation).
Owner restarted the Supabase project → queries back to 110–470ms.
Root causes in code (prod was still 22 Dec code): Members API shipped full
invoice+items history per load (446KB, 893ms→225ms after slimming); Reports
API ran 19 full-table scans (incl. a dead attendance fetch); Dashboard API
fetched all bookings/attendance ever; realtime pages refetched everything on
every row change; classes page polled every 5s; layout blocked rendering on
sequential permission+profile calls; functions likely US-East vs Mumbai DB.
Fixes deployed 31 Dec (branches merged to main, Vercel `bom1` region):
slim/date-scoped queries everywhere, realtime debounce 2.5s, polling eased
(classes 60s, inbox 30s, unread 60s), shared caches (location/logo/permissions
client 60s + server memo 60s), layout bootstrap parallelized, classes page
parallel windowed loads. Migration **066 (perf indexes) applied by owner 31 Dec**.
User reported still 2–3s latency after first perf deploy; second round
(region + caches + parallel bootstrap) deployed same day — warm timings
improved (classes/data 3.8s→2.4s cold); final warm re-measure was interrupted
(Chrome browse detached) — **re-measure before assuming more work is needed**.

## Dec 31 — Classes incident

At 11:19–11:22 IST someone bulk-created 149 classes in Corhaus via the app
(Morning/Evening Reformer through 02 Mar 2027, instructor literally "Staff",
09:00). **Not** the migration (no classes were ever imported; 28 Dec backup
had 18 classes) and not MyGymDesk (no sync exists) — a staff session using
Corhaus bulk scheduling, which has no cap/confirmation. Owner ordered deletion:
**137 today+future classes deleted** (0 bookings attached), 30 past remain.
Follow-up candidate: require instructor + cap bulk generation in Classes UI.

## Branch / deploy state at handoff (31 Dec evening)

All fix branches merged to `main` and pushed (Vercel auto-deploys main):
`fix/pt-trainers-dropdown`, `fix/freeze-plan-status`,
`fix/auto-unfreeze-freezes` (migration 064 file), `fix/rbac-hide-inaccessible`,
`fix/security-hardening`, `fix/perf-data-loading`, plus direct-to-main perf
commits (`f25ae7e`, `67e87a8`, `546ab5c`). Unmerged branches in repo are
historical only. Migration 064: owner believes applied 30 Dec — **verify**
(see doc 03). Ramya/Chinmai freezes: Ramya manually resumed 31 Dec ✓;
Chinmai freeze runs to 04 Jan 2027 → auto-resume only if 064 + edge schedule
are actually live, else manual resume 05 Jan.
