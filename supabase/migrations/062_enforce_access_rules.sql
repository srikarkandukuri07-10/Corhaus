-- Migration 062: make the database enforce the same access rules as the app.
-- Run AFTER 061 and AFTER the new login code is deployed. From this point a
-- session only works if its account has finished first login.
BEGIN;

-- ─── 1. One trusted identity ────────────────────────────────────────────────
-- The email comes from auth.users. profiles.email/role are never trusted:
-- users could edit them. NULL until first login is finished.
CREATE OR REPLACE FUNCTION public.current_login_email()
RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT lower(trim(u.email))
  FROM auth.users u
  JOIN public.login_claims c ON c.user_id = u.id AND c.email = lower(trim(u.email))
  WHERE u.id = auth.uid() AND u.email_confirmed_at IS NOT NULL;
$$;

CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(public.current_login_email() IN (
    'srikarkandukuri07@gmail.com', 'vkalladi@gmail.com', 'kandukurisrikar10@gmail.com'
  ), FALSE);
$$;

-- The caller's staff role, or NULL if they are not active staff.
CREATE OR REPLACE FUNCTION public.current_staff_role()
RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.role FROM public.staff_members s
  WHERE lower(trim(s.email)) = public.current_login_email()
    AND s.employment_status <> 'Inactive'
  LIMIT 1;
$$;

-- The caller's member id, or NULL if they may not use the portal.
CREATE OR REPLACE FUNCTION public.current_member_id()
RETURNS UUID
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT m.id FROM public.approved_members m
  WHERE lower(trim(m.email)) = public.current_login_email()
    AND public.member_has_access(m.id)
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_staff()
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT public.is_super_admin() OR public.current_staff_role() IS NOT NULL; $$;

-- Older rules and functions call is_admin() to mean "works at the studio".
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$ BEGIN RETURN public.is_staff(); END; $$;

CREATE OR REPLACE FUNCTION public.is_owner_or_manager()
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  RETURN public.is_super_admin()
    OR COALESCE(public.current_staff_role() IN ('Owner', 'Manager'), FALSE);
END;
$$;

-- Same rule as src/lib/rbac.ts: Owners can do everything, everyone else
-- (Managers included) has exactly what their role was given.
CREATE OR REPLACE FUNCTION public.has_database_permission(p_action_key TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_role TEXT;
BEGIN
  IF public.is_super_admin() THEN RETURN TRUE; END IF;
  v_role := public.current_staff_role();
  IF v_role IS NULL THEN RETURN FALSE; END IF;
  IF v_role = 'Owner' THEN RETURN TRUE; END IF;
  RETURN EXISTS (
    SELECT 1
    FROM public.roles r
    JOIN public.role_permissions rp ON rp.role_id = r.id
    JOIN public.permissions p ON p.id = rp.permission_id
    WHERE lower(r.name) = lower(v_role) AND p.action_key = p_action_key
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.user_has_permission(p_action_key TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$ BEGIN RETURN public.has_database_permission(p_action_key); END; $$;

CREATE OR REPLACE FUNCTION public.is_active_member()
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$ BEGIN RETURN public.is_staff() OR public.current_member_id() IS NOT NULL; END; $$;

CREATE OR REPLACE FUNCTION public.user_location_ids()
RETURNS SETOF UUID
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  SELECT l.id
  FROM public.locations l
  WHERE l.status = 'active'
    AND (
      public.is_super_admin()
      OR public.current_staff_role() = 'Owner'
      OR EXISTS (
        SELECT 1 FROM public.staff_members s
        LEFT JOIN public.staff_locations sl ON sl.staff_id = s.id
        WHERE lower(trim(s.email)) = public.current_login_email()
          AND s.employment_status <> 'Inactive'
          AND (s.location_id = l.id OR sl.location_id = l.id)
      )
      OR EXISTS (
        SELECT 1 FROM public.approved_members m
        WHERE m.id = public.current_member_id() AND m.location_id = l.id
      )
    );
$$;

-- ─── 2. New accounts never receive a special role ───────────────────────────
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name, phone_number, role)
  VALUES (
    NEW.id, NEW.email,
    COALESCE(NEW.raw_user_meta_data ->> 'full_name', split_part(NEW.email, '@', 1)),
    '', 'member'
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'handle_new_user: %', SQLERRM;
  RETURN NEW;
END;
$$;

-- ─── 3. Profiles: users may only change display details ─────────────────────
REVOKE INSERT, UPDATE, DELETE ON public.profiles FROM PUBLIC, anon, authenticated;
GRANT UPDATE (full_name, phone_number, avatar_url) ON public.profiles TO authenticated;
DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
CREATE POLICY "Users can update own profile" ON public.profiles
  FOR UPDATE TO authenticated USING (auth.uid() = id) WITH CHECK (auth.uid() = id);

-- ─── 4. Members see only their own data ─────────────────────────────────────
DROP POLICY IF EXISTS "Users and admins can view approved members" ON public.approved_members;
CREATE POLICY "Users and admins can view approved members" ON public.approved_members
  FOR SELECT TO authenticated USING (
    id = (SELECT public.current_member_id())
    OR (public.has_database_permission('members.view') AND location_id IN (SELECT public.user_location_ids()))
  );

DROP POLICY IF EXISTS "Members can view own plans" ON public.member_purchased_plans;
CREATE POLICY "Members can view own plans" ON public.member_purchased_plans
  FOR SELECT TO authenticated USING (approved_member_id = (SELECT public.current_member_id()));

DROP POLICY IF EXISTS "Members can view own customer record" ON public.customers;
CREATE POLICY "Members can view own customer record" ON public.customers
  FOR SELECT TO authenticated USING (approved_member_id = (SELECT public.current_member_id()));

DROP POLICY IF EXISTS "Members can view own invoices" ON public.invoices;
CREATE POLICY "Members can view own invoices" ON public.invoices
  FOR SELECT TO authenticated USING (customer_id IN (
    SELECT c.id FROM public.customers c WHERE c.approved_member_id = (SELECT public.current_member_id())
  ));

DROP POLICY IF EXISTS "Members can view own invoice items" ON public.invoice_items;
CREATE POLICY "Members can view own invoice items" ON public.invoice_items
  FOR SELECT TO authenticated USING (invoice_id IN (
    SELECT i.id FROM public.invoices i JOIN public.customers c ON c.id = i.customer_id
    WHERE c.approved_member_id = (SELECT public.current_member_id())
  ));

DROP POLICY IF EXISTS "Members can view own PT assignments" ON public.pt_assignments;
CREATE POLICY "Members can view own PT assignments" ON public.pt_assignments
  FOR SELECT TO authenticated USING (member_id = (SELECT public.current_member_id()));

DROP POLICY IF EXISTS "Members can view own PT sessions" ON public.pt_sessions;
CREATE POLICY "Members can view own PT sessions" ON public.pt_sessions
  FOR SELECT TO authenticated USING (member_id = (SELECT public.current_member_id()));

DROP POLICY IF EXISTS "Members can view own referral codes" ON public.referral_codes;
CREATE POLICY "Members can view own referral codes" ON public.referral_codes
  FOR SELECT TO authenticated USING (
    lower(member_email) = (SELECT public.current_login_email()) AND public.is_active_member()
  );

DROP POLICY IF EXISTS "Members can view own referral requests" ON public.referral_requests;
CREATE POLICY "Members can view own referral requests" ON public.referral_requests
  FOR SELECT TO authenticated USING (
    public.is_active_member()
    AND (SELECT public.current_login_email()) IN (lower(referrer_email), lower(applicant_email))
  );

DO $$
BEGIN
  IF to_regclass('public.waitlists') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Members can view own waitlist entries" ON public.waitlists;
    DROP POLICY IF EXISTS "Members can join own waitlist" ON public.waitlists;
    CREATE POLICY "Members can view own waitlist entries" ON public.waitlists
      FOR SELECT TO authenticated USING (member_id = (SELECT public.current_member_id()));
  END IF;
END $$;

-- No migration creates these tables, so their current rules are unknown.
-- Replace them: read your own, or your branch's as staff. Changes use the API.
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['membership_freezes', 'freeze_requests'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      PERFORM public._drop_all_policies(t);
      EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
      EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
      EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
      EXECUTE format('CREATE POLICY "Members and staff can view" ON public.%I FOR SELECT TO authenticated USING (member_id = (SELECT public.current_member_id()) OR (public.has_database_permission(''members.view'') AND member_id IN (SELECT m.id FROM public.approved_members m WHERE m.location_id IN (SELECT public.user_location_ids()))))', t);
    END IF;
  END LOOP;
END $$;

-- Booking, cancelling and check-in go through the app's APIs. Direct writes
-- would skip the credit, capacity, freeze and cancellation-window checks.
DROP POLICY IF EXISTS "Members can insert own bookings" ON public.bookings;
DROP POLICY IF EXISTS "Members can update own bookings" ON public.bookings;
DROP POLICY IF EXISTS "Members can insert own pending attendance" ON public.attendance;

-- Migration 055 added this check, but it never reached the live database.
DROP POLICY IF EXISTS "Members can view own bookings" ON public.bookings;
CREATE POLICY "Members can view own bookings" ON public.bookings
  FOR SELECT TO authenticated USING (member_id = auth.uid() AND public.is_active_member());

DROP POLICY IF EXISTS "Members can view own attendance" ON public.attendance;
CREATE POLICY "Members can view own attendance" ON public.attendance
  FOR SELECT TO authenticated USING (member_id = auth.uid() AND public.is_active_member());

-- ─── 5. Staff: permission to VIEW no longer means permission to CHANGE ──────
-- Invoices and their items
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['invoices', 'invoice_items'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I',
      CASE t WHEN 'invoices' THEN 'Admin can manage invoices' ELSE 'Admin can manage invoice items' END, t);
    EXECUTE format('DROP POLICY IF EXISTS "Staff view" ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS "Staff create" ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS "Staff update" ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS "Staff delete" ON public.%I', t);
    EXECUTE format('CREATE POLICY "Staff view" ON public.%I FOR SELECT TO authenticated USING (public.has_database_permission(''billing.view'') AND location_id IN (SELECT public.user_location_ids()))', t);
    EXECUTE format('CREATE POLICY "Staff create" ON public.%I FOR INSERT TO authenticated WITH CHECK (public.has_database_permission(''billing.create'') AND location_id IN (SELECT public.user_location_ids()))', t);
    EXECUTE format('CREATE POLICY "Staff update" ON public.%I FOR UPDATE TO authenticated USING (public.has_database_permission(''billing.payments'') AND location_id IN (SELECT public.user_location_ids())) WITH CHECK (public.has_database_permission(''billing.payments'') AND location_id IN (SELECT public.user_location_ids()))', t);
    EXECUTE format('CREATE POLICY "Staff delete" ON public.%I FOR DELETE TO authenticated USING (public.has_database_permission(''billing.delete'') AND location_id IN (SELECT public.user_location_ids()))', t);
  END LOOP;
END $$;

-- Customers: created by billing, readable with the member list
DROP POLICY IF EXISTS "Admin can manage customers" ON public.customers;
DROP POLICY IF EXISTS "Staff view" ON public.customers;
DROP POLICY IF EXISTS "Staff create" ON public.customers;
DROP POLICY IF EXISTS "Staff update" ON public.customers;
CREATE POLICY "Staff view" ON public.customers FOR SELECT TO authenticated
  USING ((public.has_database_permission('members.view') OR public.has_database_permission('billing.view'))
         AND location_id IN (SELECT public.user_location_ids()));
CREATE POLICY "Staff create" ON public.customers FOR INSERT TO authenticated
  WITH CHECK (public.has_database_permission('billing.create') AND location_id IN (SELECT public.user_location_ids()));
CREATE POLICY "Staff update" ON public.customers FOR UPDATE TO authenticated
  USING ((public.has_database_permission('billing.create') OR public.has_database_permission('members.edit'))
         AND location_id IN (SELECT public.user_location_ids()))
  WITH CHECK (location_id IN (SELECT public.user_location_ids()));

-- Expenses are changed only through the API, which checks each action
DROP POLICY IF EXISTS "Admin can manage expenses" ON public.expenses;
DROP POLICY IF EXISTS "Staff view" ON public.expenses;
CREATE POLICY "Staff view" ON public.expenses FOR SELECT TO authenticated
  USING (public.has_database_permission('expenses.view') AND location_id IN (SELECT public.user_location_ids()));

-- Personal training
DROP POLICY IF EXISTS "Staff can manage PT assignments" ON public.pt_assignments;
DROP POLICY IF EXISTS "Staff can manage PT sessions" ON public.pt_sessions;
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['pt_assignments', 'pt_sessions'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "Staff view" ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS "Staff create" ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS "Staff update" ON public.%I', t);
    EXECUTE format('CREATE POLICY "Staff view" ON public.%I FOR SELECT TO authenticated USING (public.has_database_permission(''pt.view'') AND location_id IN (SELECT public.user_location_ids()))', t);
    EXECUTE format('CREATE POLICY "Staff create" ON public.%I FOR INSERT TO authenticated WITH CHECK (public.has_database_permission(''pt.log'') AND location_id IN (SELECT public.user_location_ids()))', t);
    EXECUTE format('CREATE POLICY "Staff update" ON public.%I FOR UPDATE TO authenticated USING ((public.has_database_permission(''pt.edit'') OR public.has_database_permission(''pt.log'') OR public.has_database_permission(''pt.cancel'')) AND location_id IN (SELECT public.user_location_ids())) WITH CHECK (location_id IN (SELECT public.user_location_ids()))', t);
  END LOOP;
END $$;

-- ─── 6. Tables and files that were open to everyone ─────────────────────────
DROP POLICY IF EXISTS "Allow public insert/update of push subscriptions" ON public.push_subscriptions;
REVOKE ALL ON public.push_subscriptions FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.push_subscriptions TO service_role;

DROP POLICY IF EXISTS "Allow manage studio_holidays" ON public.studio_holidays;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.studio_holidays FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.studio_holidays TO service_role;

DROP POLICY IF EXISTS "Service role can manage forgot requests" ON public.forgot_login_requests;
REVOKE ALL ON public.forgot_login_requests FROM PUBLIC, anon, authenticated;

-- Despite its name, this rule let anyone read, replace or delete support files.
-- The server uses service_role, which needs no rule at all.
DROP POLICY IF EXISTS "Service-only upload access to support" ON storage.objects;

-- ─── 7. Privileged functions ────────────────────────────────────────────────
-- Staff cancel bookings through this function. Add the permission and branch
-- checks around the existing body, which stays private.
DO $$
BEGIN
  IF to_regprocedure('public.cancel_member_class_booking_internal(uuid)') IS NULL
     AND to_regprocedure('public.cancel_member_class_booking(uuid)') IS NOT NULL THEN
    ALTER FUNCTION public.cancel_member_class_booking(UUID)
      RENAME TO cancel_member_class_booking_internal;
  END IF;
END $$;

-- The live database doesn't have this function, so cancelling a booking from
-- the Classes page already fails there. Don't add a wrapper around nothing;
-- that needs its own fix.
DO $$
BEGIN
  IF to_regprocedure('public.cancel_member_class_booking_internal(uuid)') IS NOT NULL THEN
    EXECUTE $create$
CREATE OR REPLACE FUNCTION public.cancel_member_class_booking(p_booking_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog
AS $fn$
BEGIN
  IF NOT public.has_database_permission('classes.bookings') OR NOT EXISTS (
    SELECT 1 FROM public.bookings b
    WHERE b.id = p_booking_id AND b.location_id IN (SELECT public.user_location_ids())
  ) THEN
    RAISE EXCEPTION 'You do not have permission to cancel this booking.';
  END IF;
  RETURN public.cancel_member_class_booking_internal(p_booking_id);
END;
$fn$;
    $create$;
  END IF;
END $$;

DO $$
DECLARE
  f RECORD;
BEGIN
  -- Server only. Several of these could be run by anyone, including
  -- _drop_all_policies, which removes a table's access rules.
  FOR f IN
    SELECT p.oid::regprocedure AS signature FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN (
        '_drop_all_policies', 'delete_member_completely', 'check_plan_expiry',
        'book_member_class_session', 'reschedule_member_class_booking',
        'cancel_member_class_booking_internal', 'member_has_access'
      )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.signature);
  END LOOP;

  -- Signed-in users only.
  FOR f IN
    SELECT p.oid::regprocedure AS signature FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN ('cancel_member_class_booking', 'generate_invoice_number')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f.signature);
  END LOOP;

  -- Used inside access rules, so callers must be able to run them.
  FOR f IN
    SELECT p.oid::regprocedure AS signature FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN (
        'current_login_email', 'is_super_admin', 'current_staff_role', 'current_member_id',
        'is_staff', 'is_admin', 'is_owner_or_manager', 'has_database_permission',
        'user_has_permission', 'is_active_member', 'user_location_ids'
      )
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, anon, service_role', f.signature);
  END LOOP;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
