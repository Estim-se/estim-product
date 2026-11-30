-- Accounts without a company: deletion after a set number of days, with warnings first (proposal, not applied).
--
-- Review this file before asking Lovable to apply it as a migration. Nothing existing changes: two new tables, five
-- new functions only the server (service_role) may run, and one daily schedule. The app route it calls answers
-- "disabled" and does nothing until the app flag ACCOUNT_RETENTION=true (off by default), so applying this changes no
-- behaviour by itself.
--
-- How many days: retention_settings holds one row with the days for accounts and for deactivated companies (both 90
-- to begin with, allowed 30 to 3650). Platform admins change them in the admin panel; the app checks that the caller
-- is a platform admin and writes with the server key. A change applies to running countdowns too.
--
-- What counts as "without a company": an account with no company_members row, that is not a platform admin and has
-- no open invitation (not accepted, not revoked, not expired). Members of a deactivated company still have their
-- membership and are handled with the company (company-retention.sql). The countdown starts the first time the daily
-- run sees the account like this, so accounts that are already without a company when the flag is switched on get
-- the full period from that day. Joining a company, becoming a platform admin or receiving an invitation removes
-- the row, which stops the countdown; if the account is later without a company again, a new countdown starts.
--
-- Warnings: the app mails 14, 9 and 4 days before, then 3, 2 and 1 day before (day 76, 81, 86, 87, 88 and 89 with
-- 90 days). The account is deleted through Supabase Auth's own API, which cascades to profiles, company_members and
-- platform_admins as today. The database is the last check: estim_account_retention_claim answers true only when the
-- account is still without a company, the set number of days has passed, the first warning went out at least 14
-- days earlier and the latest at least 20 hours earlier. Lowering the days therefore never deletes anyone without
-- 14 days' notice.
--
-- Before applying, add two Vault secrets (Project Settings -> Vault), never in this file or the repository:
--   account_retention_secret   a random value of at least 32 characters
--   estim_app_url              the app's address without a trailing slash, for example https://app.estim.se
--
-- Tests: PGlite tests for these functions land in src/test/ together with the app change, once the migration is
-- applied, and test the applied migration itself.

-- 1. Settings -----------------------------------------------------------------------------------------------------
-- Exactly one row (id is always true). Only the server reads or writes it.
CREATE TABLE public.retention_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  account_days integer NOT NULL DEFAULT 90 CHECK (account_days BETWEEN 30 AND 3650),
  company_days integer NOT NULL DEFAULT 90 CHECK (company_days BETWEEN 30 AND 3650),
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.retention_settings (id) VALUES (true);
ALTER TABLE public.retention_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.retention_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON public.retention_settings TO service_role;
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public.retention_settings FOR EACH ROW EXECUTE FUNCTION public.estim_touch();

-- 2. Countdown table ----------------------------------------------------------------------------------------------
-- One row per account currently without a company. Only the server reads or writes it.
CREATE TABLE public.account_retention (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  without_company_since timestamptz NOT NULL DEFAULT now(),
  last_warning_day integer CHECK (last_warning_day BETWEEN 0 AND 3650),
  first_warned_at timestamptz,
  last_warned_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.account_retention ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_retention FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.account_retention TO service_role;
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public.account_retention FOR EACH ROW EXECUTE FUNCTION public.estim_touch();

-- 3. Which accounts are without a company -------------------------------------------------------------------------
-- Shared by the sync, the final check and company-retention.sql so all use the same rule.
CREATE FUNCTION public.estim_account_without_company(uid uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = uid)
     AND NOT EXISTS (SELECT 1 FROM public.company_members m WHERE m.user_id = uid)
     AND NOT EXISTS (SELECT 1 FROM public.platform_admins p WHERE p.user_id = uid)
     AND NOT EXISTS (
       SELECT 1 FROM public.company_invitations i, auth.users u
        WHERE u.id = uid AND i.email = lower(u.email)
          AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now())
$$;
REVOKE ALL ON FUNCTION public.estim_account_without_company(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_account_without_company(uuid) TO service_role;

-- 4. Daily sync ---------------------------------------------------------------------------------------------------
-- Stops the countdown for accounts that have a company again, starts it for new ones, and returns the accounts that
-- are within 14 days of deletion or past it, oldest first, with the current number of days.
CREATE FUNCTION public.estim_account_retention_sync(max_rows integer)
RETURNS TABLE (user_id uuid, email text, without_company_since timestamptz, delete_after_days integer,
               last_warning_day integer, first_warned_at timestamptz, last_warned_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n_days integer := (SELECT account_days FROM public.retention_settings WHERE id);
BEGIN
  DELETE FROM public.account_retention r WHERE NOT public.estim_account_without_company(r.user_id);
  INSERT INTO public.account_retention (user_id)
    SELECT u.id FROM auth.users u
     WHERE NOT EXISTS (SELECT 1 FROM public.account_retention r WHERE r.user_id = u.id)
       AND public.estim_account_without_company(u.id)
  ON CONFLICT DO NOTHING;
  IF n_days IS NULL THEN RETURN; END IF;
  RETURN QUERY
    SELECT r.user_id, lower(u.email)::text, r.without_company_since, n_days, r.last_warning_day, r.first_warned_at, r.last_warned_at
      FROM public.account_retention r JOIN auth.users u ON u.id = r.user_id
     WHERE r.without_company_since <= now() - make_interval(days => n_days - 14)
     ORDER BY r.without_company_since
     LIMIT least(greatest(max_rows, 1), 500);
END $$;
REVOKE ALL ON FUNCTION public.estim_account_retention_sync(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_account_retention_sync(integer) TO service_role;

-- 5. A warning was sent -------------------------------------------------------------------------------------------
-- Called after the mail went out. Answers false if the row is gone (the account got a company meanwhile).
CREATE FUNCTION public.estim_account_retention_warned(uid uuid, day integer) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH done AS (
    UPDATE public.account_retention
       SET last_warning_day = day, last_warned_at = now(), first_warned_at = coalesce(first_warned_at, now())
     WHERE user_id = uid AND day BETWEEN 0 AND 3650 RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM done)
$$;
REVOKE ALL ON FUNCTION public.estim_account_retention_warned(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_account_retention_warned(uuid, integer) TO service_role;

-- 6. Final check before deletion ----------------------------------------------------------------------------------
-- True only for an account that is still without a company, has been for the set number of days, got its first
-- warning at least 14 days ago and its latest at least 20 hours ago. The app deletes the account only after true.
-- The row is locked so two runs cannot both claim it.
CREATE FUNCTION public.estim_account_retention_claim(uid uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.account_retention; n_days integer := (SELECT account_days FROM public.retention_settings WHERE id);
BEGIN
  SELECT * INTO r FROM public.account_retention WHERE user_id = uid FOR UPDATE SKIP LOCKED;
  IF r.user_id IS NULL OR n_days IS NULL THEN RETURN false; END IF;
  IF NOT public.estim_account_without_company(uid) THEN
    DELETE FROM public.account_retention WHERE user_id = uid;
    RETURN false;
  END IF;
  RETURN r.without_company_since <= now() - make_interval(days => n_days)
     AND r.first_warned_at IS NOT NULL AND r.first_warned_at <= now() - interval '14 days'
     AND r.last_warned_at IS NOT NULL AND r.last_warned_at <= now() - interval '20 hours';
END $$;
REVOKE ALL ON FUNCTION public.estim_account_retention_claim(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_account_retention_claim(uuid) TO service_role;

-- 7. The daily call's secret --------------------------------------------------------------------------------------
-- The route passes the header it received and gets only true or false back; the secret never leaves the database.
CREATE FUNCTION public.estim_account_retention_secret_valid(p_secret text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((
    SELECT p_secret IS NOT NULL AND length(s.decrypted_secret) >= 32
       AND sha256(convert_to(s.decrypted_secret, 'UTF8')) = sha256(convert_to(p_secret, 'UTF8'))
      FROM vault.decrypted_secrets s WHERE s.name = 'account_retention_secret' LIMIT 1), false)
$$;
REVOKE ALL ON FUNCTION public.estim_account_retention_secret_valid(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_account_retention_secret_valid(text) TO service_role;

-- 8. Daily schedule -----------------------------------------------------------------------------------------------
-- Every day at 06:15 UTC (07:15 or 08:15 Swedish time) pg_cron calls the app route through pg_net, the same way as
-- the Samtal deletion. The route handles both accounts and companies. Re-running replaces the job.
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'account-retention';
SELECT cron.schedule('account-retention', '15 6 * * *', $cron$
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'estim_app_url') || '/api/public/account-retention',
    headers := jsonb_build_object('Content-Type', 'application/json',
               'x-estim-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'account_retention_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000)
$cron$);
