-- STEP 2: RESETS EVERY LOGIN. Run 01_preview_reset.sql first and check it.
--
-- Needs migrations 061 and 062 and the new code to be live already.
-- Replaces every password, signs everyone out and makes the next login a first
-- login. Keeps all login accounts: deleting them would also delete their
-- bookings, attendance and support tickets.
--
-- It cannot be undone. Owners and developers must log in IMMEDIATELY after it.
-- It all happens in one transaction: if any part fails, nothing changes.
BEGIN;

DO $$
DECLARE
  v_names TEXT;
BEGIN
  IF to_regprocedure('public.current_login_email()') IS NULL THEN
    RAISE EXCEPTION 'Run migration 062 before resetting logins.';
  END IF;

  SELECT string_agg(full_name || ' <' || COALESCE(email, 'no email') || '>', ', ') INTO v_names
  FROM public.staff_members
  WHERE employment_status <> 'Inactive'
    AND (public.normalize_phone(phone_number) IN ('9876500001', '9876500002', '9876500003', '9876500004')
         OR (lower(email), full_name) IN (
           ('owner@corhaus.com', 'Vikram Oberoi'), ('manager@corhaus.com', 'Ananya Verma'),
           ('reception@corhaus.com', 'Priya Sharma'), ('trainer@corhaus.com', 'Karan Kapoor')));
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'Deactivate these test staff first, or anyone could claim them: %', v_names;
  END IF;
END $$;

-- Unknown random passwords, so no old password works.
UPDATE auth.users
SET encrypted_password = extensions.crypt(
      gen_random_uuid()::text || gen_random_uuid()::text, extensions.gen_salt('bf')),
    recovery_token = '',
    updated_at = NOW();

DELETE FROM auth.one_time_tokens;
DELETE FROM auth.sessions;
DELETE FROM public.password_reset_codes;
DELETE FROM public.login_claims;
DELETE FROM public.auth_rate_limits;

-- The old API let anyone register a device for staff payment alerts, and the
-- push keys are being replaced anyway. People turn notifications on again.
DELETE FROM public.push_subscriptions;

COMMIT;

SELECT (SELECT count(*) FROM public.login_claims) AS finished_first_logins,
       (SELECT count(*) FROM auth.sessions)       AS signed_in_sessions;
