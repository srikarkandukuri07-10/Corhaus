-- STEP 3: "No active plan = no access."
-- Run only AFTER members and plans have been updated from MyGymDesk.

-- A. READ ONLY. Run this first: these people will lose access.
SELECT m.full_name, m.phone_number, m.membership_status,
       max(p.valid_until) AS last_plan_ended, count(p.id) AS plans_saved
FROM public.approved_members m
LEFT JOIN public.member_purchased_plans p ON p.approved_member_id = m.id
WHERE lower(trim(m.membership_status)) IN ('active', 'frozen')
  AND NOT EXISTS (
    SELECT 1 FROM public.member_purchased_plans v
    WHERE v.approved_member_id = m.id
      AND lower(v.status) IN ('active', 'frozen')
      AND (v.valid_until IS NULL OR v.valid_until >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date))
GROUP BY m.id
ORDER BY m.full_name;

-- B. Turns the rule on, for both the app and the database. Select and run from
--    here only once the list above is correct.
CREATE OR REPLACE FUNCTION public.member_has_access(p_member_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.approved_members m
    JOIN public.member_purchased_plans p ON p.approved_member_id = m.id
    WHERE m.id = p_member_id
      AND lower(trim(m.membership_status)) IN ('active', 'frozen')
      AND lower(p.status) IN ('active', 'frozen')
      AND (p.valid_until IS NULL OR p.valid_until >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date)
  );
$$;
