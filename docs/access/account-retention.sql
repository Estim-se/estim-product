-- Accounts without a company: deletion after 90 days, with warnings first (proposal, not applied).
--
-- Review this file before asking Lovable to apply it as a migration. Nothing existing changes: one new table, four new
-- functions only the server (service_role) may run, and one daily schedule. The app route it calls answers
-- "disabled" and does nothing until the app flag ACCOUNT_RETENTION=true (off by default), so applying this changes no
-- behaviour by itself.
--
-- What counts as "without a company": an account with no company_members row, that is not a platform admin and has
-- no open invitation (not accepted, not revoked, not expired). Members of a deactivated company still have their
-- membership and are not counted. The countdown starts the first time the daily run sees the account like this, so
-- accounts that are already without a company when the flag is switched on get the full 90 days from that day.
-- Joining a company, becoming a platform admin or receiving an invitation removes the row, which stops the countdown;
-- if the account is later without a company again, a new countdown starts from zero.
--
-- The app decides which warning mail is due (day 76, 81 and 86, then every day on day 87, 88 and 89) and deletes the
-- account through Supabase Auth's own API, which cascades to profiles, company_members and platform_admins as today.
-- The database is the last check: estim_account_retention_claim answers true only when the account is still without
-- a company, has been for at least 90 days and was warned at least 20 hours earlier.
--
-- Before applying, add two Vault secrets (Project Settings -> Vault), never in this file or the repository:
--   account_retention_secret   a random value of at least 32 characters
--   estim_app_url              the app's address without a trailing slash, for example https://app.estim.se
--
-- Tests: PGlite tests for these functions land in src/test/ together with the app change, once the migration is
-- applied, and test the applied migration itself.

-- 1. New table ----------------------------------------------------------------------------------------------------
-- One row per account currently without a company. Only the server reads or writes it.
CREATE TABLE public.account_retention (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  without_company_since timestamptz NOT NULL DEFAULT now(),
  last_warning_day integer CHECK (last_warning_day BETWEEN 0 AND 365),
  last_warned_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.account_retention ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_retention FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.account_retention TO service_role;
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public.account_retention FOR EACH ROW EXECUTE FUNCTION public.estim_touch();

-- 2. Which accounts are without a company -------------------------------------------------------------------------
-- Shared by the sync and the final check so both use the same rule.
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

-- 3. Daily sync ---------------------------------------------------------------------------------------------------
-- Stops the countdown for accounts that have a company again, starts it for new ones, and returns the accounts that
-- have been without a company for at least `from_day` days (the first warning day), oldest first.
CREATE FUNCTION public.estim_account_retention_sync(from_day integer, max_rows integer)
RETURNS TABLE (user_id uuid, email text, without_company_since timestamptz, last_warning_day integer, last_warned_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  DELETE FROM public.account_retention r WHERE NOT public.estim_account_without_company(r.user_id);
  INSERT INTO public.account_retention (user_id)
    SELECT u.id FROM auth.users u
     WHERE NOT EXISTS (SELECT 1 FROM public.account_retention r WHERE r.user_id = u.id)
       AND public.estim_account_without_company(u.id)
  ON CONFLICT DO NOTHING;
  RETURN QUERY
    SELECT r.user_id, lower(u.email)::text, r.without_company_since, r.last_warning_day, r.last_warned_at
      FROM public.account_retention r JOIN auth.users u ON u.id = r.user_id
     WHERE r.without_company_since <= now() - make_interval(days => greatest(from_day, 1))
     ORDER BY r.without_company_since
     LIMIT least(greatest(max_rows, 1), 500);
END $$;
REVOKE ALL ON FUNCTION public.estim_account_retention_sync(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_account_retention_sync(integer, integer) TO service_role;

-- 4. A warning was sent -------------------------------------------------------------------------------------------
-- Called after the mail went out. Answers false if the row is gone (the account got a company meanwhile).
CREATE FUNCTION public.estim_account_retention_warned(uid uuid, day integer) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH done AS (
    UPDATE public.account_retention SET last_warning_day = day, last_warned_at = now()
     WHERE user_id = uid AND day BETWEEN 0 AND 365 RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM done)
$$;
REVOKE ALL ON FUNCTION public.estim_account_retention_warned(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_account_retention_warned(uuid, integer) TO service_role;

-- 5. Final check before deletion ----------------------------------------------------------------------------------
-- True only for an account that is still without a company, has been for at least 90 days and was warned at least
-- 20 hours ago. The app deletes the account only after true. The row is locked so two runs cannot both claim it.
CREATE FUNCTION public.estim_account_retention_claim(uid uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.account_retention;
BEGIN
  SELECT * INTO r FROM public.account_retention WHERE user_id = uid FOR UPDATE SKIP LOCKED;
  IF r.user_id IS NULL THEN RETURN false; END IF;
  IF NOT public.estim_account_without_company(uid) THEN
    DELETE FROM public.account_retention WHERE user_id = uid;
    RETURN false;
  END IF;
  RETURN r.without_company_since <= now() - interval '90 days'
     AND r.last_warned_at IS NOT NULL AND r.last_warned_at <= now() - interval '20 hours';
END $$;
REVOKE ALL ON FUNCTION public.estim_account_retention_claim(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_account_retention_claim(uuid) TO service_role;

-- 6. The daily call's secret --------------------------------------------------------------------------------------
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

-- 7. Daily schedule -----------------------------------------------------------------------------------------------
-- Every day at 06:15 UTC (07:15 or 08:15 Swedish time) pg_cron calls the app route through pg_net, the same way as
-- the Samtal deletion. Re-running replaces the job instead of adding a second one.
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
