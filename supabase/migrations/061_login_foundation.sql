-- Migration 061: login foundation.
-- Additive only, so it is safe to run BEFORE deploying the new login code.
-- Everything here is reachable by the server (service_role) only.
BEGIN;

-- ─── 1. Who has finished first login ────────────────────────────────────────
-- A row means "this login account has been set up". The primary key makes the
-- claim atomic: of two simultaneous first logins, exactly one can win.
-- Kept in its own table because user_metadata can be edited by the user.
CREATE TABLE IF NOT EXISTS public.login_claims (
  user_id    UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  -- If the account's email changes, the claim stops counting. Otherwise
  -- someone could finish first login and then switch to an owner's email.
  email      TEXT NOT NULL,
  method     TEXT NOT NULL CHECK (method IN ('password', 'google')),
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 2. One-time reset codes issued by the studio ───────────────────────────
CREATE TABLE IF NOT EXISTS public.password_reset_codes (
  user_id    UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 3. Login limits shared by every server ─────────────────────────────────
CREATE TABLE IF NOT EXISTS public.auth_rate_limits (
  key          TEXT PRIMARY KEY,
  hits         INTEGER NOT NULL,
  window_start TIMESTAMPTZ NOT NULL
);

ALTER TABLE public.login_claims         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.password_reset_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_rate_limits     ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.login_claims, public.password_reset_codes, public.auth_rate_limits
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.login_claims, public.password_reset_codes, public.auth_rate_limits
  TO service_role;

-- Returns 0 when allowed, otherwise the seconds to wait.
CREATE OR REPLACE FUNCTION public.hit_auth_rate_limit(
  p_key TEXT, p_limit INTEGER, p_window_seconds INTEGER
)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_row public.auth_rate_limits;
BEGIN
  DELETE FROM public.auth_rate_limits WHERE window_start < NOW() - INTERVAL '1 day';

  INSERT INTO public.auth_rate_limits AS r (key, hits, window_start)
  VALUES (p_key, 1, NOW())
  ON CONFLICT (key) DO UPDATE SET
    hits = CASE WHEN r.window_start <= NOW() - make_interval(secs => p_window_seconds)
                THEN 1 ELSE r.hits + 1 END,
    window_start = CASE WHEN r.window_start <= NOW() - make_interval(secs => p_window_seconds)
                THEN NOW() ELSE r.window_start END
  RETURNING * INTO v_row;

  IF v_row.hits <= p_limit THEN RETURN 0; END IF;
  RETURN GREATEST(1, CEIL(EXTRACT(EPOCH FROM
    v_row.window_start + make_interval(secs => p_window_seconds) - NOW()))::INTEGER);
END;
$$;

-- ─── 4. Exact identity lookups ──────────────────────────────────────────────
-- Replaces .ilike("email", …), where "_" and "%" in an address act as
-- wildcards and can match somebody else. Phones are normalised on the fly
-- because approved_members.phone_normalized is not kept up to date.

-- Last 10 digits of a phone number. Same as migration 055, which was never
-- applied to the live database, so create it here too.
CREATE OR REPLACE FUNCTION public.normalize_phone(p_phone TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT right(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 10); $$;

-- Single definition of "may this member use the portal?", used by the app and
-- by row security. supabase/rollout/03 later replaces it with the plan rule.
CREATE OR REPLACE FUNCTION public.member_has_access(p_member_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.approved_members m
    WHERE m.id = p_member_id
      AND lower(trim(m.membership_status)) IN ('active', 'frozen')
  );
$$;

CREATE OR REPLACE FUNCTION public.login_lookup(p_email TEXT, p_phone TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH input AS (
    SELECT lower(trim(coalesce(p_email, ''))) AS email,
           public.normalize_phone(p_phone)    AS phone
  ),
  staff AS (
    SELECT s.id, s.full_name, s.phone_number, s.role, s.location_id,
           nullif(lower(trim(s.email)), '') AS email,
           s.employment_status <> 'Inactive' AS active,
           (i.email <> '' AND lower(trim(s.email)) = i.email) AS by_email,
           (length(i.phone) = 10 AND public.normalize_phone(s.phone_number) = i.phone) AS by_phone
    FROM public.staff_members s CROSS JOIN input i
  ),
  members AS (
    SELECT m.id, m.full_name, m.phone_number, m.membership_status,
           -- Read through JSON: no migration creates this column, so it may be absent.
           to_jsonb(m) ->> 'freeze_status' AS freeze_status,
           m.membership_level, m.location_id,
           nullif(lower(trim(m.email)), '') AS email,
           public.member_has_access(m.id) AS has_access,
           (i.email <> '' AND lower(trim(m.email)) = i.email) AS by_email,
           (length(i.phone) = 10 AND public.normalize_phone(m.phone_number) = i.phone) AS by_phone
    FROM public.approved_members m CROSS JOIN input i
    WHERE (i.email <> '' AND lower(trim(m.email)) = i.email)
       OR (length(i.phone) = 10 AND public.normalize_phone(m.phone_number) = i.phone)
  )
  SELECT jsonb_build_object(
    'staff',   coalesce((SELECT jsonb_agg(to_jsonb(s)) FROM staff s
                         WHERE coalesce(s.by_email, false) OR coalesce(s.by_phone, false)), '[]'::jsonb),
    'members', coalesce((SELECT jsonb_agg(to_jsonb(m)) FROM members m), '[]'::jsonb),
    'auth_user_id', (SELECT u.id FROM auth.users u, input i
                     WHERE i.email <> '' AND lower(trim(u.email)) = i.email LIMIT 1),
    'claimed', EXISTS (SELECT 1 FROM auth.users u JOIN public.login_claims c
                         ON c.user_id = u.id AND c.email = lower(trim(u.email)), input i
                       WHERE i.email <> '' AND lower(trim(u.email)) = i.email)
  );
$$;

-- Save an email on a record found by phone. Only fills an EMPTY email, and
-- refuses an address already used elsewhere, so nobody can be replaced.
CREATE OR REPLACE FUNCTION public.link_login_email(p_kind TEXT, p_id UUID, p_email TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_email TEXT := lower(trim(p_email));
BEGIN
  -- Serialise attempts for the same address across both tables.
  PERFORM pg_advisory_xact_lock(hashtext('login-email:' || v_email));

  IF EXISTS (SELECT 1 FROM public.staff_members WHERE lower(trim(email)) = v_email)
     OR EXISTS (SELECT 1 FROM public.approved_members WHERE lower(trim(email)) = v_email) THEN
    RETURN FALSE;
  END IF;

  IF p_kind = 'member' THEN
    UPDATE public.approved_members SET email = v_email
    WHERE id = p_id AND (email IS NULL OR trim(email) = '');
  ELSIF p_kind = 'staff' THEN
    UPDATE public.staff_members SET email = v_email
    WHERE id = p_id AND (email IS NULL OR trim(email) = '');
  ELSE
    RETURN FALSE;
  END IF;
  RETURN FOUND;
END;
$$;

-- Most members join with only a phone number, so email must be optional.
ALTER TABLE public.approved_members ALTER COLUMN email DROP NOT NULL;

-- Referral codes are stored by email. Skip members without one, and create
-- their code when an email is added (for example, at first login).
CREATE OR REPLACE FUNCTION public.auto_create_referral_code()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NULLIF(trim(NEW.email), '') IS NULL
     OR EXISTS (SELECT 1 FROM public.referral_codes WHERE member_email = lower(NEW.email)) THEN
    RETURN NEW;
  END IF;
  INSERT INTO public.referral_codes (member_email, code, location_id)
  VALUES (lower(NEW.email), public.generate_referral_code(), NEW.location_id);
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trigger_auto_create_referral_code ON public.approved_members;
CREATE TRIGGER trigger_auto_create_referral_code
  AFTER INSERT OR UPDATE OF email ON public.approved_members
  FOR EACH ROW EXECUTE FUNCTION public.auto_create_referral_code();

-- ─── 5. Reset codes and sessions ────────────────────────────────────────────
-- Checks and uses up a code in one locked step. Five wrong guesses kill it.
CREATE OR REPLACE FUNCTION public.use_password_reset_code(p_user_id UUID, p_code_hash TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_row public.password_reset_codes;
BEGIN
  SELECT * INTO v_row FROM public.password_reset_codes WHERE user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RETURN FALSE; END IF;

  IF v_row.expires_at <= NOW() OR v_row.attempts >= 5 THEN
    DELETE FROM public.password_reset_codes WHERE user_id = p_user_id;
    RETURN FALSE;
  END IF;

  IF v_row.code_hash = p_code_hash THEN
    DELETE FROM public.password_reset_codes WHERE user_id = p_user_id;
    RETURN TRUE;
  END IF;

  UPDATE public.password_reset_codes SET attempts = attempts + 1 WHERE user_id = p_user_id;
  RETURN FALSE;
END;
$$;

CREATE OR REPLACE FUNCTION public.revoke_login_sessions(p_user_id UUID)
RETURNS VOID
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  DELETE FROM auth.sessions WHERE user_id = p_user_id;
$$;

-- Records a first login. FALSE means it was already completed.
CREATE OR REPLACE FUNCTION public.claim_login(p_user_id UUID, p_method TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.login_claims AS c (user_id, email, method)
  SELECT u.id, lower(trim(u.email)), p_method FROM auth.users u WHERE u.id = p_user_id
  ON CONFLICT (user_id) DO UPDATE
    SET email = EXCLUDED.email, method = EXCLUDED.method, claimed_at = NOW()
    WHERE c.email <> EXCLUDED.email;
  RETURN FOUND;
END;
$$;

-- First login with Google. Also removes any password or session created on the
-- account beforehand, so nobody can prepare an account and wait for its owner.
CREATE OR REPLACE FUNCTION public.claim_google_login(p_user_id UUID, p_session_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NOT public.claim_login(p_user_id, 'google') THEN RETURN FALSE; END IF;

  UPDATE auth.users
  SET encrypted_password = extensions.crypt(
        gen_random_uuid()::text || gen_random_uuid()::text, extensions.gen_salt('bf'))
  WHERE id = p_user_id;
  DELETE FROM auth.sessions WHERE user_id = p_user_id AND id <> p_session_id;
  RETURN TRUE;
END;
$$;

-- ─── 6. Invoice numbers without write access to invoice settings ────────────
-- Billing staff used to overwrite ALL invoice settings just to add one to the
-- counter. This takes the next number atomically. NULL = no saved settings.
CREATE OR REPLACE FUNCTION public.take_next_invoice_number()
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_id       UUID;
  v_settings JSONB;
  v_number   INTEGER;
BEGIN
  SELECT id, message::jsonb INTO v_id, v_settings
  FROM public.admin_notifications
  WHERE type = 'invoice_settings'
  ORDER BY created_at DESC LIMIT 1
  FOR UPDATE;
  IF v_id IS NULL THEN RETURN NULL; END IF;

  v_number := GREATEST(1, COALESCE((v_settings ->> 'next_invoice_number')::INTEGER, 1));
  UPDATE public.admin_notifications
  SET message = jsonb_set(v_settings, '{next_invoice_number}', to_jsonb(v_number + 1))::text
  WHERE id = v_id;

  RETURN upper(COALESCE(NULLIF(v_settings ->> 'invoice_prefix', ''), 'INV'))
    || '-' || to_char(NOW() AT TIME ZONE 'Asia/Kolkata', 'YYYY')
    || '-' || lpad(v_number::text, GREATEST(5, length(v_number::text)), '0');
END;
$$;

-- ─── 7. Server-only functions ───────────────────────────────────────────────
-- Postgres lets everyone run new functions by default, so revoke explicitly.
DO $$
DECLARE
  f RECORD;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS signature
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN (
        'hit_auth_rate_limit', 'member_has_access', 'login_lookup', 'link_login_email',
        'use_password_reset_code', 'revoke_login_sessions', 'claim_login', 'claim_google_login', 'take_next_invoice_number'
      )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.signature);
  END LOOP;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
