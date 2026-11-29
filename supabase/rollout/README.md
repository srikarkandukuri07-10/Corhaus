# Login go-live guide

Run each SQL file in the Supabase SQL editor, in this order. Nothing in this
folder runs automatically. Pick a quiet time: from step 4 until people finish
first login again, nobody can use the portals.

## Before you start
1. **Back up the database** in Supabase. The reset can't be undone.
2. **Supabase → Authentication:**
   - Turn **Confirm email** on.
   - Keep new sign-ups **on**, or first-time Google logins won't work.
   - Add `https://YOUR-DOMAIN/auth/callback` and
     `https://YOUR-DOMAIN/auth/reset-password` to the redirect URLs.
   - Set up SMTP for reset emails. Studio reset codes work without it.
3. **Vercel:** set new push keys (`npx web-push generate-vapid-keys`). If the
   Razorpay webhook secret that used to be in `.env.example` is in use, replace
   it in both Razorpay and Vercel. Check `ADMIN_EMAILS`, `ADMIN_EMAIL` and
   `DEVELOPER_EMAILS`: these addresses get full owner or developer access.
   If you change them, update the list in `is_super_admin()` (migration 062) too.

## Go live
4. Run `migrations/061_login_foundation.sql`, then deploy the new code.
5. Run `migrations/062_enforce_access_rules.sql`.
6. Run `01_preview_reset.sql` one query at a time. Check every active staff
   member, deactivate the test staff, and correct any wrong emails.
7. Run `02_reset_all_logins.sql`. It stops without changing anything if the
   test staff are still active.
8. **Owners and developers log in immediately**, then all other staff. Until
   someone finishes first login, anyone who knows their details can do it first.
9. Check: member first login (use the test member), staff Google login, a
   studio reset code and a reset email.

## After the members are updated from MyGymDesk
10. Run part A of `03_require_active_plan.sql`. It lists who will lose access.
11. Once that list is right, run part B. **Don't run migration 061 again after
    this.** It would put back the older rule, which ignores plans.

## If something goes wrong
- **Before step 5:** roll back to the previous Vercel deployment. This also
  brings back the old security holes, so use it only as a short-term measure.
- **After step 5:** don't roll back the code. The database now needs the new
  login, so fix the problem and deploy again.
