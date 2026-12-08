-- Manual permanent deletion of a deactivated company by a platform admin (proposal, not applied).
--
-- Review this file before asking Lovable to apply it as a migration.
-- Builds on account-retention.sql and company-retention.sql (already applied):
--   - Only a platform admin (checked against platform_admins) may delete, and only an already deactivated company.
--   - Refuses with 'samtal' if any samtal_* table still holds rows for the company.
--   - Refuses with 'email' if an unrevoked email_connections row still exists (the app disconnects the mailbox via
--     nylas-connect first; this check stays as a hard database safety net).
--   - Deletes every company row atomically in one transaction (same sweep as estim_company_retention_delete), ends
--     sessions for removed non-admin members, and records the deletion in company_retention so Storage files and
--     eligible former member accounts are cleaned up immediately by the app (and retried by the daily job if needed).
--
-- Tests: PGlite tests for this function land in src/test/ once the migration is applied, and test the applied migration itself.

CREATE OR REPLACE FUNCTION public.estim_admin_delete_company(cid uuid, actor uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.company_retention; is_active boolean; members uuid[]; t text; has_samtal boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.platform_admins WHERE user_id = actor) THEN
    RAISE EXCEPTION 'Not allowed';
  END IF;

  SELECT active INTO is_active FROM public.companies WHERE id = cid;
  IF NOT FOUND THEN RETURN 'gone'; END IF;
  IF is_active THEN RETURN 'active'; END IF;

  -- Keep the same lock order as estim_company_retention_delete (company_retention -> companies) to prevent deadlocks.
  INSERT INTO public.company_retention (company_id) VALUES (cid) ON CONFLICT (company_id) DO NOTHING;
  SELECT * INTO r FROM public.company_retention WHERE company_id = cid FOR UPDATE SKIP LOCKED;
  IF r.company_id IS NULL THEN RETURN 'busy'; END IF;
  IF r.deleted_at IS NOT NULL THEN RETURN 'gone'; END IF;

  SELECT active INTO is_active FROM public.companies WHERE id = cid FOR UPDATE;
  IF NOT FOUND THEN RETURN 'gone'; END IF;
  IF is_active THEN
    DELETE FROM public.company_retention WHERE company_id = cid AND deleted_at IS NULL;
    RETURN 'active';
  END IF;

  FOR t IN SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables b
             ON b.table_schema = c.table_schema AND b.table_name = c.table_name AND b.table_type = 'BASE TABLE'
            WHERE c.table_schema = 'public' AND c.column_name = 'company_id' AND c.table_name LIKE 'samtal\_%' LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I WHERE company_id = $1)', t) INTO has_samtal USING cid;
    IF has_samtal THEN RETURN 'samtal'; END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM public.email_connections WHERE company_id = cid AND status <> 'revoked') THEN
    RETURN 'email';
  END IF;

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
  DELETE FROM auth.sessions
   WHERE user_id = ANY (members)
     AND NOT EXISTS (SELECT 1 FROM public.platform_admins p WHERE p.user_id = auth.sessions.user_id);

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
REVOKE ALL ON FUNCTION public.estim_admin_delete_company(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_admin_delete_company(uuid, uuid) TO service_role;
