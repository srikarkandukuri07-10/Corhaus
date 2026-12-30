-- 064: Auto-resume freezes when freeze_end has passed (inside the daily job)
-- =====================================================================
-- Until now, freeze_status only flipped back to 'active' when an admin or
-- the member manually resumed (api/admin/freeze/resume, api/member/freeze).
-- After freeze_end passed, booking/dashboard checks that key off
-- freeze_status='frozen' kept members blocked indefinitely.
--
-- This extends the existing daily check_plan_expiry() (called by the
-- daily-plan-expiry edge function at midnight IST) with a resume step:
--   1. membership_freezes whose freeze_end is before today (IST) -> resumed
--   2. their plans: freeze_status='frozen' -> 'active', status -> 'active'
--   3. their members: freeze_status='frozen' -> 'active',
--      membership_status -> 'active' (only if no other freeze is still on)
-- Then the original plan-expiry logic runs unchanged.
--
-- APPLY: run in Supabase SQL editor (or `supabase db push`). The edge
-- function schedule itself lives in the Supabase dashboard
-- (daily-plan-expiry, cron 30 18 * * *) and is unchanged.

CREATE OR REPLACE FUNCTION public.check_plan_expiry()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  affected_member RECORD;
  active_count INTEGER;
  expired_count INTEGER := 0;
  deactivated_count INTEGER := 0;
  resumed_count INTEGER := 0;
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  -- Step 0a: Resume freeze records whose end date has passed (IST).
  -- freeze_end is inclusive, so a freeze ending 2026-12-30 resumes
  -- in the run at 2027-01-01 00:00 IST (freeze_end < IST today).
  UPDATE public.membership_freezes f
  SET status = 'resumed', resumed_at = NOW()
  WHERE f.status = 'active'
    AND f.freeze_end < v_today;

  GET DIAGNOSTICS resumed_count = ROW_COUNT;

  IF resumed_count > 0 THEN
    -- Step 0b: Reactivate plans whose freeze has been resumed and
    -- which have no other still-running freeze.
    UPDATE public.member_purchased_plans p
    SET freeze_status = 'active', status = 'active'
    WHERE p.freeze_status = 'frozen'
      AND EXISTS (
        SELECT 1 FROM public.membership_freezes f
        WHERE f.plan_id = p.id
          AND f.status = 'resumed'
          AND f.freeze_end < v_today
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.membership_freezes f
        WHERE f.plan_id = p.id
          AND f.status = 'active'
          AND f.freeze_end >= v_today
      );

    -- Step 0c: Reactivate members whose freeze has been resumed and
    -- who have no other still-running freeze.
    UPDATE public.approved_members m
    SET freeze_status = 'active', membership_status = 'active'
    WHERE m.freeze_status = 'frozen'
      AND EXISTS (
        SELECT 1 FROM public.membership_freezes f
        WHERE f.member_id = m.id
          AND f.status = 'resumed'
          AND f.freeze_end < v_today
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.membership_freezes f
        WHERE f.member_id = m.id
          AND f.status = 'active'
          AND f.freeze_end >= v_today
      );
  END IF;

  -- Step 1: Mark plans whose valid_until has passed (original logic)
  UPDATE public.member_purchased_plans
  SET status = 'expired'
  WHERE status = 'active'
    AND valid_until IS NOT NULL
    AND valid_until < CURRENT_DATE;

  GET DIAGNOSTICS expired_count = ROW_COUNT;

  -- Step 2: For each member with freshly expired plans,
  --         check if they still have at least one active plan.
  --         If not, revoke dashboard access. (original logic)
  FOR affected_member IN
    SELECT DISTINCT approved_member_id
    FROM public.member_purchased_plans
    WHERE status = 'expired'
      AND valid_until >= (CURRENT_DATE - INTERVAL '1 day')
      AND valid_until < CURRENT_DATE
  LOOP
    SELECT COUNT(*) INTO active_count
    FROM public.member_purchased_plans
    WHERE approved_member_id = affected_member.approved_member_id
      AND status = 'active';

    IF active_count = 0 THEN
      UPDATE public.approved_members
      SET membership_status = 'inactive'
      WHERE id = affected_member.approved_member_id
        AND membership_status = 'active';

      IF FOUND THEN
        deactivated_count := deactivated_count + 1;
      END IF;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'freezes_resumed', resumed_count,
    'plans_expired', expired_count,
    'members_deactivated', deactivated_count,
    'checked_at', NOW()
  );
END;
$$;

-- Preserve the 062 lockdown: only the service role (edge function) may run it.
REVOKE ALL ON FUNCTION public.check_plan_expiry() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_plan_expiry() TO service_role;

NOTIFY pgrst, 'reload schema';
