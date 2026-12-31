# Handoff — read this first

You are taking over **Corhaus**, a production Pilates-studio management platform
(Next.js 16 + Supabase + Vercel), migrated from **MyGymDesk** in Dec 2026.
The owner is an intermediate developer who works with an AI coding agent at a
time; these docs are the complete context dump so you don't need the previous
agent's conversation.

**Read in order:**
1. `01-project-and-features.md` — what Corhaus is, every feature, routes, data model, auth/RBAC, integrations
2. `02-history-mygymdesk-to-corhaus.md` — everything that happened: the Dec 28–31 2026 migration, audits, incidents, fixes, deploys
3. `03-operations-pending-and-gotchas.md` — current live state, what's applied vs pending, known issues, invariants you must not break

## Ground rules (learned the hard way)

- **This is NOT the Next.js you know** (see repo `AGENTS.md`). Next 16.3.5 +
  React 19. Read `node_modules/next/dist/docs/` before writing code.
- **Verify before claiming.** Previous agent repeatedly re-probed live state
  (timings, counts, UI badges) before/after every change. Do the same: the
  repo's migration files do **not** perfectly mirror the live DB.
- **Migrations are applied manually** by the owner in the Supabase SQL editor
  (there is no automated migration deploy). A `.sql` file in the repo ≠ applied.
- **Never commit secrets or personal data.** `.env.local` holds real keys.
  `scratch/` is gitignored and holds migration snapshots/backups with member
  PII — it exists only on the owner's machine; don't rely on it being in git,
  and never commit it.
- **Small, surgical changes. Typecheck must pass** (`npm run typecheck`).
  Feature branches, conventional-commit style (`fix(scope): ...`). The owner
  likes fast turnarounds in plain language with the *why* explained.
- **Production is live with real members/staff.** Back up (REST dump) before
  bulk writes. Prefer read-only probes (GETs) over speculative writes.

## One-paragraph summary

Corhaus Pilates (Hyderabad, branches: Kompally main + Banjara Hills) runs its
whole studio on this app: members, trials, leads/CRM, class schedule &
bookings, personal training, attendance QR scanning, billing/invoices
(Razorpay), freezes, expenses, reports, WhatsApp messaging, push
notifications, support inbox, and a member self-service portal. In Dec 2026
all historical data was migrated from MyGymDesk (which the studio is leaving)
into Corhaus Supabase — see doc 02 for exactly what was copied, what was
skipped, and what diverged. Since then: a full field audit (clean), RBAC
alignment to MyGymDesk roles, a security sweep, a database saturation crash
(31 Dec) fixed by project restart + query/perf work, and two `.sql` hardening
migrations (065/066 applied by owner; 064 auto-unfreeze believed applied —
verify).
