# 03 — Operations, pending items & gotchas

## Live state at handoff (31 Dec 2026, post all deploys)

Counts (verify before quoting): members 205 · leads 386 · trial_members 169 ·
staff 12 · customers 232 · invoices 387 · invoice_items 402 ·
member_purchased_plans 298 · billing_plan_items 33 · classes 30 (past only) ·
bookings 3 · attendance 1. All 6 fix branches merged to `main`; prod =
`main` @ ≥ `546ab5c` (plus `67e87a8` bom1/caches, `f25ae7e` classes parallel).
Supabase project restarted 31 Dec (DB healthy again after). Ramya unfrozen
manually 31 Dec.

## Migration application status — VERIFY THESE IN DASHBOARD

| Migration | What | Status |
|---|---|---|
| 064 auto-unfreeze | `check_plan_expiry()` resumes ended freezes | Owner *believes* applied 30 Dec — **unverified**. Check: SQL editor `select pg_get_functiondef('check_plan_expiry'::regprocedure);` look for `freezes_resumed`. If missing, run `supabase/migrations/064_*.sql` |
| 065 anon hardening | Revoke anon/PUBLIC on 27 tables, drop anon-only policies, scoped discounts policies | ✅ Applied 30 Dec — **verified live** (anon 401 on all 27) |
| 066 perf indexes | 14 composite indexes | ✅ Owner reported applied 31 Dec |

Also verify: **Edge Function schedule exists** for `daily-plan-expiry`
(Supabase Dashboard → Edge Functions → Schedules, cron `30 18 * * *`).
Evidence it might be missing: many pre-existing plans sat `active` months
past `valid_until` (the job is what flips them). Without the schedule, 064
never runs and expiries don't flip either.

## Pending / known issues (ranked)

1. **Chinmai Kodam freeze ends 04 Jan 2027** — needs resume on 05 Jan if 064+schedule aren't live. Check Corhaus then; mirror MyGymDesk.
2. **Re-measure page speed warm** (post bom1+caches deploy): classes/members/dashboard first-load vs repeat. If still 2–3s *warm*, next suspects: JS bundle/hydration on gym devices (members/classes pages are 1,500–2,900-line client components), Vercel cold starts per route, Supabase compute size (consider upgrade if CPU pinned in dashboard reports).
3. **Pre-existing data divergences (untouched, skip-existing rule):** ~14 old plans still `status=active` in Corhaus though expired in source (daily job would flip them once scheduled); 5× identical "Monthly" plans (Oct 2026, previous migration); sessions_remaining stale on pre-existing plans; Corhaus `leads` still contains 38 trial-stage rows from the earlier migration (new trials go to `trial_members` only); name variants (e.g. CP000001).
4. **In-page gating leftovers:** billing void/delete/export buttons rely on API enforcement (Complete button uses disabled+title pattern); leads/trials delete/convert buttons not client-gated. APIs enforce — UX-only issue.
5. **Error-message leakage:** ~148 `err.message` returns in staff-only admin routes (authenticated staff only). Member-facing routes fixed Dec 30. Sweep remaining if desired.
6. **Storage:** bucket list returns [] to anon (good); `profile-photos` bucket object-level policies unverified — check in dashboard (public-bucket URLs are guessable if names known).
7. **Reports page** still JS-aggregates full slimmed datasets per load (Manager/Owner only, low concurrency). Proper fix = SQL aggregate RPCs if it ever feels slow.
8. **Classes bulk-schedule guardrail (suggested):** require instructor + cap horizon on recurring/bulk creation (the 31 Dec incident: 149 classes in 3 minutes, instructor "Staff").
9. **Deferred migration scope (still untouched):** attendance check-ins (40) + class bookings history (1,978) import; invoice PDFs/photos (files skipped; URLs exist in source snapshot); non-common member fields (gender/DOB/address/medical/notes/member_code/portal accounts) — add columns only if owner asks; follow-up/freeze history detail beyond latest/counts.
10. **MyGymDesk remains source-of-truth until cutover is declared.** Any data created there after 30 Dec is NOT in Corhaus. Re-running the sync = follow doc 02 method (fresh backup → fresh extract → build vs current Corhaus → dry-run counts review → insert new-only). Scripts/snapshots from Dec runs live in `scratch/migration-source/` + `scratch/migration-run2-2026-12-30/` on the owner's machine only (gitignored).

## Invariants — do not break

- **Phone-10 identity matching** for sync/dedup (emails mostly absent in source and in Corhaus members).
- **Plan `status` CHECK = active|expired|cancelled only.** Freeze state = `freeze_status` + `membership_freezes` rows. (Writing `status='frozen'` silently fails — this bug shipped in prod freeze routes until 31 Dec fix.)
- **Freeze extends `valid_until` by freeze days at freeze time**; resume never shortens it. Booking/scan block on `freeze_status='frozen'` OR active freeze record with `freeze_end >= today` (IST).
- **Invoice numbers are historical artifacts** (INV-/PF-/MGD-/COR-): preserve on insert; never renumber. `invoice_number` is UNIQUE.
- **Branch isolation is server-derived** (`location_id` from verified access, never client input) on every admin API. Kompally = `main-studio`.
- **Realtime debounce 2.5s; polling:** classes safety 60s, inbox 30s, layout unread 60s. Don't reintroduce 5s polling.
- **Vercel regions = bom1** (must match DB region; changing it re-adds ~200ms×roundtrips).
- **AI agents/tools:** owner sometimes drives their Chrome via the `browse` tool — sessions expire; ask owner to log in, never ask for passwords in chat.
- **Permissions caches:** client 60s (`usePermissions`), server memo 60s/lambda (`rbac.ts`), location 5min (module+sessionStorage). Role edits invalidate via `refreshPermissions()` broadcast.

## Useful verification recipes

```bash
npm run typecheck    # must pass before every commit
npm run build        # production build smoke test
npm run lint
```

- **Live counts/timings:** REST with service-role key from `.env.local`
  (`/rest/v1/<table>?select=...` + `Prefer: count=exact` HEAD). Anon-key
  probes must return 401 on sensitive tables (spot-check after any policy change).
- **Freeze audit:** source truth = `class_subscriptions.is_frozen` +
  `subscription_freezes.status='active'`; UI truth = member detail →
  Subscriptions badge. Database fields alone missed drift cases before.
- **Sync dry-run:** never insert without (1) Corhaus backup dump, (2) payload
  counts reviewed, (3) exceptions listed. Previous runs: 27 → 36 exception rows, all documented above.

## Repo map (quick)

- `src/app/admin/*` staff UI (31 pages) · `src/app/member/*` portal ·
  `src/app/auth/*` login/signup/reset · `src/app/trial`, `book-trial`,
  `referral`, `(legal)/*`, `developer/support` public
- `src/app/api/*` ~90 routes (admin/member/trial/whatsapp/push/referral/cron/webhooks)
- `src/lib/*` auth, rbac, location, reportMetrics, whatsapp/*, push/*, razorpay/*
- `supabase/migrations/001–066` · `supabase/functions/daily-plan-expiry`
- `worker/src/*` standalone WhatsApp worker (own deploy; `worker/node_modules` present locally)
- `agent-handoff/` this pack · `scratch/` local-only migration artifacts (gitignored)
