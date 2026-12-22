-- Migration 063: Notification Settings, Dispatch Log, and Role-based Push Subscriptions
BEGIN;

-- 1. Track exact staff role on push subscriptions (e.g. Owner, Manager, Trainer, Receptionist)
ALTER TABLE public.push_subscriptions
  ADD COLUMN IF NOT EXISTS staff_role TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_push_sub_staff_role
  ON public.push_subscriptions(staff_role);

-- 2. Studio-wide notification preferences (toggled by Owner/Manager in Admin Settings)
CREATE TABLE IF NOT EXISTS public.notification_settings (
  id TEXT PRIMARY KEY DEFAULT 'default',
  admin_inbox_message BOOLEAN NOT NULL DEFAULT true,
  admin_new_lead BOOLEAN NOT NULL DEFAULT true,
  admin_member_expiry BOOLEAN NOT NULL DEFAULT true,
  admin_expiry_days INTEGER NOT NULL DEFAULT 7 CHECK (admin_expiry_days >= 1 AND admin_expiry_days <= 30),
  admin_no_classes_tomorrow BOOLEAN NOT NULL DEFAULT true,
  admin_payment_received BOOLEAN NOT NULL DEFAULT true,
  member_booking_confirmed BOOLEAN NOT NULL DEFAULT true,
  member_payment_confirmed BOOLEAN NOT NULL DEFAULT true,
  member_session_reminder BOOLEAN NOT NULL DEFAULT true,
  member_studio_holiday BOOLEAN NOT NULL DEFAULT true,
  updated_by TEXT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.notification_settings (id)
VALUES ('default')
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.notification_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notification_settings FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.notification_settings TO service_role;

-- 3. Deduplication log for scheduled daily notifications (expiry updates, tomorrow schedule checks)
CREATE TABLE IF NOT EXISTS public.notification_dispatch_log (
  dispatch_key TEXT PRIMARY KEY,
  notification_type TEXT NOT NULL,
  location_id UUID NULL,
  dispatch_date DATE NOT NULL,
  metadata JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notif_dispatch_date
  ON public.notification_dispatch_log(dispatch_date);

ALTER TABLE public.notification_dispatch_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notification_dispatch_log FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.notification_dispatch_log TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
