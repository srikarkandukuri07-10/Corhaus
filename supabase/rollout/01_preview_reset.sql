-- STEP 1: READ ONLY. Shows what the login reset would affect. Changes nothing.

-- A. Totals
SELECT
  (SELECT count(*) FROM auth.users)                  AS login_accounts_to_reset,
  (SELECT count(*) FROM auth.sessions)               AS sessions_to_sign_out,
  (SELECT count(*) FROM public.login_claims)         AS finished_first_logins_to_clear,
  (SELECT count(*) FROM public.push_subscriptions)   AS push_devices_to_clear,
  (SELECT count(*) FROM public.bookings)             AS bookings_kept,
  (SELECT count(*) FROM public.attendance)           AS attendance_kept;

-- B. Everyone who can reach the staff portal. CHECK EVERY ROW: anyone listed
--    as active can complete a first login. Deactivate people who should not.
SELECT full_name, email, phone_number, role, employment_status
FROM public.staff_members
ORDER BY (employment_status <> 'Inactive') DESC, role, full_name;

-- C. Test staff added by migration 036. These must be inactive or removed
--    before step 2, which refuses to run while any are active.
SELECT full_name, email, phone_number, role, employment_status
FROM public.staff_members
WHERE employment_status <> 'Inactive'
  AND (public.normalize_phone(phone_number) IN ('9876500001', '9876500002', '9876500003', '9876500004')
       OR (lower(email), full_name) IN (
         ('owner@corhaus.com', 'Vikram Oberoi'), ('manager@corhaus.com', 'Ananya Verma'),
         ('reception@corhaus.com', 'Priya Sharma'), ('trainer@corhaus.com', 'Karan Kapoor')));

-- D. Numbers shared by more than one member with access. They will be asked
--    to contact the studio.
SELECT public.normalize_phone(phone_number) AS phone, count(*) AS members,
       string_agg(full_name, ', ') AS names
FROM public.approved_members
WHERE public.member_has_access(id) AND length(public.normalize_phone(phone_number)) = 10
GROUP BY 1 HAVING count(*) > 1;

-- E. Accounts to look into: saved as admin or developer without matching
--    active staff or a known owner/developer, or not matching anyone.
SELECT u.email, u.created_at, u.last_sign_in_at, pr.role AS saved_role
FROM auth.users u
LEFT JOIN public.profiles pr ON pr.id = u.id
WHERE lower(u.email) NOT IN (
    'srikarkandukuri07@gmail.com', 'vkalladi@gmail.com', 'kandukurisrikar10@gmail.com')
  AND NOT EXISTS (
    SELECT 1 FROM public.staff_members s
    WHERE lower(trim(s.email)) = lower(u.email) AND s.employment_status <> 'Inactive')
  AND (pr.role IN ('admin', 'developer') OR NOT EXISTS (
    SELECT 1 FROM public.approved_members m WHERE lower(trim(m.email)) = lower(u.email)))
ORDER BY u.last_sign_in_at DESC NULLS LAST;
