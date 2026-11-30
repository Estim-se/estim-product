-- Deactivated companies: deletion after 90 days, with warnings first (proposal, not applied).
--
-- Runs after account-retention.sql (it uses estim_account_without_company). Review this file before asking Lovable to
-- apply it as a migration. Nothing existing changes: one new table and five new functions only the server
-- (service_role) may run. The daily account-retention call also runs the company part, and the app does nothing with
-- companies until COMPANY_RETENTION=true (off by default, separate from ACCOUNT_RETENTION).
--
-- The countdown starts the first time the daily run sees a company deactivated, so companies that are already
-- deactivated when the flag is switched on get the full 90 days from that day. Activating the company again removes
-- the row and stops the countdown.
--
-- The app warns every member (day 76, 81 and 86, then every day on day 87, 88 and 89). On day 90 it removes the
-- company's files from Storage (price-files, company-documents, company-logos, tender-documents, mail-attachments,
-- all under <company_id>/), records that, and then calls estim_company_retention_delete, which deletes all the
-- company's rows in one transaction. Each member's account is then deleted too, unless the person has an open
-- invitation to another company or is a platform admin: they keep the account and only lose the membership.
--
-- A company is not deleted, and the run reports why, while:
--   - it has Samtal data (any samtal_* row): Samtal keeps its own deletion rules and must erase the company first;
--   - its mailbox is still connected (an email_connections row that is not 'revoked'): the provider must revoke
--     access first, so estim never keeps reading a customer's mailbox for a company that no longer exists.
--
-- What remains afterwards is one company_retention row (company id and dates, no name or other personal data) as a
-- record that the company was deleted.
--
-- Tests: PGlite tests for these functions land in src/test/ together with the app change, once the migration is
-- applied, and test the applied migration itself.

-- 1. New table ----------------------------------------------------------------------------------------------------
-- No foreign key: the row outlives the company as a record of the deletion.
CREATE TABLE public.company_retention (
  company_id uuid PRIMARY KEY,
  deactivated_since timestamptz NOT NULL DEFAULT now(),
  last_warning_day integer CHECK (last_warning_day BETWEEN 0 AND 365),
  last_warned_at timestamptz,
  files_removed_at timestamptz,
  deleted_at timestamptz,
  -- Former members whose accounts still have to be deleted after the company was.
  pending_user_ids uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.company_retention ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.company_retention FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.company_retention TO service_role;
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON public.company_retention FOR EACH ROW EXECUTE FUNCTION public.estim_touch();

-- 2. Why a company cannot be deleted right now --------------------------------------------------------------------
-- 'ok', or the first reason: gone, active, not_due, unwarned, samtal, email. Shared by the check and the deletion.
CREATE FUNCTION public.estim_company_retention_blocker(cid uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.company_retention; t text; found boolean;
BEGIN
  SELECT * INTO r FROM public.company_retention WHERE company_id = cid;
  IF r.company_id IS NULL OR r.deleted_at IS NOT NULL OR NOT EXISTS (SELECT 1 FROM public.companies WHERE id = cid) THEN RETURN 'gone'; END IF;
  IF (SELECT active FROM public.companies WHERE id = cid) THEN RETURN 'active'; END IF;
  IF r.deactivated_since > now() - interval '90 days' THEN RETURN 'not_due'; END IF;
  IF r.last_warned_at IS NULL OR r.last_warned_at > now() - interval '20 hours' THEN RETURN 'unwarned'; END IF;
  FOR t IN SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables b
             ON b.table_schema = c.table_schema AND b.table_name = c.table_name AND b.table_type = 'BASE TABLE'
            WHERE c.table_schema = 'public' AND c.column_name = 'company_id' AND c.table_name LIKE 'samtal\_%' LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I WHERE company_id = $1)', t) INTO found USING cid;
    IF found THEN RETURN 'samtal'; END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.email_connections WHERE company_id = cid AND status <> 'revoked') THEN RETURN 'email'; END IF;
  RETURN 'ok';
END $$;
REVOKE ALL ON FUNCTION public.estim_company_retention_blocker(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_company_retention_blocker(uuid) TO service_role;

-- 3. Daily sync ---------------------------------------------------------------------------------------------------
-- Stops the countdown for companies that are active again, starts it for newly deactivated ones, and returns the
-- deactivated companies from `from_day` days on, with every member's address for the warning mail. Deleted companies
-- with former members still to delete are returned too (deleted = true).
CREATE FUNCTION public.estim_company_retention_sync(from_day integer, max_rows integer)
RETURNS TABLE (company_id uuid, company_name text, deactivated_since timestamptz, last_warning_day integer,
               last_warned_at timestamptz, files_removed boolean, deleted boolean, recipients text[], pending_user_ids uuid[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  DELETE FROM public.company_retention r
   WHERE r.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = r.company_id AND NOT c.active);
  INSERT INTO public.company_retention (company_id)
    SELECT c.id FROM public.companies c WHERE NOT c.active ON CONFLICT DO NOTHING;
  RETURN QUERY
    SELECT r.company_id, c.name::text, r.deactivated_since, r.last_warning_day, r.last_warned_at,
           r.files_removed_at IS NOT NULL, r.deleted_at IS NOT NULL,
           coalesce((SELECT array_agg(lower(u.email) ORDER BY m.role, u.email) FROM public.company_members m
                      JOIN auth.users u ON u.id = m.user_id WHERE m.company_id = r.company_id AND u.email IS NOT NULL), '{}'),
           r.pending_user_ids
      FROM public.company_retention r LEFT JOIN public.companies c ON c.id = r.company_id
     WHERE (r.deleted_at IS NULL AND r.deactivated_since <= now() - make_interval(days => greatest(from_day, 1)))
        OR (r.deleted_at IS NOT NULL AND cardinality(r.pending_user_ids) > 0)
     ORDER BY r.deactivated_since
     LIMIT least(greatest(max_rows, 1), 100);
END $$;
REVOKE ALL ON FUNCTION public.estim_company_retention_sync(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_company_retention_sync(integer, integer) TO service_role;

-- 4. A warning was sent, and the files are removed ----------------------------------------------------------------
CREATE FUNCTION public.estim_company_retention_warned(cid uuid, day integer) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH done AS (
    UPDATE public.company_retention SET last_warning_day = day, last_warned_at = now()
     WHERE company_id = cid AND deleted_at IS NULL AND day BETWEEN 0 AND 365 RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM done)
$$;
REVOKE ALL ON FUNCTION public.estim_company_retention_warned(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_company_retention_warned(uuid, integer) TO service_role;

-- Called after the app removed every file under <company_id>/; only while nothing blocks the deletion.
CREATE FUNCTION public.estim_company_retention_files_removed(cid uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.estim_company_retention_blocker(cid) <> 'ok' THEN RETURN false; END IF;
  UPDATE public.company_retention SET files_removed_at = now() WHERE company_id = cid;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.estim_company_retention_files_removed(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_company_retention_files_removed(uuid) TO service_role;

-- 5. Delete the company -------------------------------------------------------------------------------------------
-- Everything in one transaction: a failure leaves the company as it was. Answers the blocker if one remains, else
-- 'deleted'. The former members whose accounts should go are saved in pending_user_ids for the app.
CREATE FUNCTION public.estim_company_retention_delete(cid uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.company_retention; why text; members uuid[]; t text;
BEGIN
  SELECT * INTO r FROM public.company_retention WHERE company_id = cid FOR UPDATE SKIP LOCKED;
  IF r.company_id IS NULL THEN RETURN 'busy'; END IF;
  why := public.estim_company_retention_blocker(cid);
  IF why <> 'ok' THEN RETURN why; END IF;
  IF r.files_removed_at IS NULL THEN RETURN 'files'; END IF;
  PERFORM 1 FROM public.companies WHERE id = cid FOR UPDATE;

  -- Rows that point at each other go first; the rest follow the company or the sweep below.
  DELETE FROM public.ai_jobs WHERE company_id = cid;
  DELETE FROM public.company_document_deliveries WHERE company_id = cid;
  DELETE FROM public.drafts WHERE company_id = cid;
  DELETE FROM public.quotes WHERE company_id = cid;
  DELETE FROM public.messages WHERE company_id = cid;
  DELETE FROM public.threads WHERE company_id = cid;
  DELETE FROM public.customers WHERE company_id = cid;
  DELETE FROM public.tenders WHERE company_id = cid;
  DELETE FROM public.company_invitations WHERE company_id = cid;
  UPDATE public.profiles SET company_id = NULL WHERE company_id = cid;
  WITH gone AS (DELETE FROM public.company_members WHERE company_id = cid RETURNING user_id)
    SELECT coalesce(array_agg(user_id), '{}') INTO members FROM gone;
  -- Any other table with a company_id column, except Samtal's (blocked above) and the retention records.
  FOR t IN SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables b
             ON b.table_schema = c.table_schema AND b.table_name = c.table_name AND b.table_type = 'BASE TABLE'
            WHERE c.table_schema = 'public' AND c.column_name = 'company_id' AND c.table_name NOT LIKE 'samtal\_%'
              AND c.table_name NOT IN ('companies', 'company_retention') LOOP
    EXECUTE format('DELETE FROM public.%I WHERE company_id = $1', t) USING cid;
  END LOOP;
  DELETE FROM public.companies WHERE id = cid;

  UPDATE public.company_retention
     SET deleted_at = now(),
         pending_user_ids = ARRAY(SELECT u FROM unnest(members) u WHERE public.estim_account_without_company(u))
   WHERE company_id = cid;
  RETURN 'deleted';
END $$;
REVOKE ALL ON FUNCTION public.estim_company_retention_delete(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_company_retention_delete(uuid) TO service_role;

-- 6. A former member's account ------------------------------------------------------------------------------------
-- Takes the account off the company's list and answers whether the app should delete it now: false when the person
-- has joined or been invited to another company, or become a platform admin, since the company was deleted. If the
-- app's deletion then fails, the account is left without a company and the account rule picks it up with warnings.
CREATE FUNCTION public.estim_company_retention_release(cid uuid, uid uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.company_retention SET pending_user_ids = array_remove(pending_user_ids, uid)
   WHERE company_id = cid AND deleted_at IS NOT NULL AND uid = ANY (pending_user_ids);
  IF NOT FOUND THEN RETURN false; END IF;
  RETURN public.estim_account_without_company(uid);
END $$;
REVOKE ALL ON FUNCTION public.estim_company_retention_release(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_company_retention_release(uuid, uuid) TO service_role;
