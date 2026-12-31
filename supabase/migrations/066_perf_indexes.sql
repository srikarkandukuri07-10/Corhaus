-- 066: Performance indexes for branch-scoped list/report queries
-- =====================================================================
-- Every admin list/report query filters by location_id and orders or
-- ranges on created_at / class_date / session_date. Without composite
-- indexes each one seq-scans. Tables are small today, but concurrent
-- staff/member load on a small compute instance saturates quickly.
--
-- APPLY: run in Supabase SQL editor (or `supabase db push`).
-- Tables are small (hundreds-low thousands of rows), so plain
-- CREATE INDEX (brief write lock) is fine; IF NOT EXISTS keeps it
-- idempotent.

CREATE INDEX IF NOT EXISTS idx_approved_members_loc_created
  ON public.approved_members (location_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_plans_loc_created
  ON public.member_purchased_plans (location_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_plans_loc_validuntil
  ON public.member_purchased_plans (location_id, valid_until);
CREATE INDEX IF NOT EXISTS idx_invoices_loc_created
  ON public.invoices (location_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice
  ON public.invoice_items (invoice_id);
CREATE INDEX IF NOT EXISTS idx_bookings_loc_class
  ON public.bookings (location_id, class_id);
CREATE INDEX IF NOT EXISTS idx_bookings_class
  ON public.bookings (class_id);
CREATE INDEX IF NOT EXISTS idx_attendance_loc_created
  ON public.attendance (location_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_classes_loc_date
  ON public.classes (location_id, class_date);
CREATE INDEX IF NOT EXISTS idx_leads_loc_created
  ON public.leads (location_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_trials_loc_created
  ON public.trial_members (location_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pt_sessions_loc_date
  ON public.pt_sessions (location_id, session_date DESC);
CREATE INDEX IF NOT EXISTS idx_expenses_loc_date
  ON public.expenses (location_id, expense_date DESC);
CREATE INDEX IF NOT EXISTS idx_customers_loc_member
  ON public.customers (location_id, approved_member_id);

NOTIFY pgrst, 'reload schema';
