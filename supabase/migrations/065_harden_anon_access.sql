-- 065: Harden anon-role access on sensitive tables (defense in depth)
-- =====================================================================
-- Live probe (2026-12-30): the public anon key (embedded in every page's
-- JS) could SELECT on 26 tables and got HTTP 200 — RLS filtered every row
-- to zero, so no data leaked, but anon holds GRANTs on tables that should
-- never be anon-accessible. One future permissive policy would turn that
-- into a full dump. This migration:
--   1. Revokes ALL privileges from anon and PUBLIC on those tables
--      (public pages already receive zero rows today, so no behavior change)
--   2. Drops anon-only RLS policies on them
--   3. Drops two known over-permissive authenticated policies that
--      predate 062 and were never cleaned up:
--        - pt_assignments/pt_sessions "Admin can manage ..." FOR ALL
--          USING (true) TO authenticated (027) — 062's scoped Staff/member
--          policies remain in place
--        - member_discounts "Allow authenticated users access ..."
--          FOR ALL USING (true) (032) — replaced with billing-gated policies
--
-- APPLY: run in Supabase SQL editor (or `supabase db push`).

DO $$
DECLARE
  t TEXT;
  pol RECORD;
  sensitive_tables TEXT[] := ARRAY[
    'admin_notifications', 'approved_members', 'attendance', 'attendance_config',
    'billing_plan_items', 'bookings', 'business_profile', 'class_types', 'classes',
    'customers', 'expense_categories', 'expenses', 'invoice_items', 'invoices',
    'member_discounts', 'member_purchased_plans', 'membership_credit_tiers', 'profiles',
    'pt_assignments', 'pt_sessions', 'referral_codes', 'referral_requests',
    'studio_holidays', 'support_messages', 'support_tickets', 'trial_members'
  ];
  -- NOTE: forgot_login_requests is deliberately excluded from the
  -- authenticated GRANT below: 062 locked it to service_role only.
BEGIN
  FOREACH t IN ARRAY sensitive_tables LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('REVOKE ALL ON public.%I FROM anon, PUBLIC', t);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', t);
      EXECUTE format('GRANT ALL ON public.%I TO service_role', t);

      -- Drop policies granted only to anon (never to authenticated/service_role)
      FOR pol IN
        SELECT policyname FROM pg_policies
        WHERE schemaname = 'public' AND tablename = t
          AND roles @> ARRAY['anon']::name[]
          AND NOT roles @> ARRAY['authenticated']::name[]
          AND NOT roles @> ARRAY['service_role']::name[]
      LOOP
        EXECUTE format('DROP POLICY %I ON public.%I', pol.policyname, t);
      END LOOP;
    END IF;
  END LOOP;
END $$;

-- forgot_login_requests: keep service_role-only (per 062), just ensure
-- anon/PUBLIC have nothing.
REVOKE ALL ON public.forgot_login_requests FROM anon, PUBLIC;

-- 027 leftovers: FOR ALL TO authenticated USING (true). 062 already created
-- scoped replacements ("Staff view/create/update", "Members can view own ...").
DROP POLICY IF EXISTS "Admin can manage pt_assignments" ON public.pt_assignments;
DROP POLICY IF EXISTS "Admin can manage pt_sessions" ON public.pt_sessions;

-- 032 leftover: any authenticated account could read/write ALL member discounts.
DROP POLICY IF EXISTS "Allow authenticated users access on member_discounts" ON public.member_discounts;
CREATE POLICY "Staff view member discounts" ON public.member_discounts
  FOR SELECT TO authenticated
  USING (public.has_database_permission('billing.view'));
CREATE POLICY "Staff manage member discounts" ON public.member_discounts
  FOR INSERT TO authenticated
  WITH CHECK (public.has_database_permission('billing.apply_discounts'));
CREATE POLICY "Staff update member discounts" ON public.member_discounts
  FOR UPDATE TO authenticated
  USING (public.has_database_permission('billing.apply_discounts'))
  WITH CHECK (public.has_database_permission('billing.apply_discounts'));
CREATE POLICY "Staff delete member discounts" ON public.member_discounts
  FOR DELETE TO authenticated
  USING (public.has_database_permission('billing.apply_discounts'));

NOTIFY pgrst, 'reload schema';
