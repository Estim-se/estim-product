-- Undo for docs/access/company-delete-idle-samtal.sql.
-- Restores estim_company_retention_blocker, estim_company_retention_delete and estim_admin_delete_company exactly as
-- company-retention.sql and manual-company-delete.sql applied them:
--   estim_company_retention_blocker   fb146f61b000615eee32437d239c44be
--   estim_company_retention_delete    7aa98977754b09ec601f0011e3a64cb8
--   estim_admin_delete_company        9296982a28ae62dd23486f271c22a76a
-- Companies already deleted stay deleted; nothing else is touched. The file checks that the three functions are the
-- versions company-delete-idle-samtal.sql applied and stops otherwise:
--   estim_company_retention_blocker   25b889f112631f928ad0209b2075421f
--   estim_company_retention_delete    8de9a0a5f1e077b21699e8b65de35a1a
--   estim_admin_delete_company        e32e36108f7eb844734a8ea43b32b03d
-- One transaction.
BEGIN;

DO $guard$
DECLARE bad text;
BEGIN
  SELECT string_agg(e.name, ', ') INTO bad
  FROM (VALUES
    ('estim_company_retention_blocker', '25b889f112631f928ad0209b2075421f'),
    ('estim_company_retention_delete', '8de9a0a5f1e077b21699e8b65de35a1a'),
    ('estim_admin_delete_company', 'e32e36108f7eb844734a8ea43b32b03d')
  ) AS e(name, body_md5)
  WHERE NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = e.name
                      AND md5(replace(p.prosrc, chr(13), '')) = e.body_md5);
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'company-delete-idle-samtal-rollback: % differ from the expected version, nothing changed', bad; END IF;
END $guard$;

CREATE OR REPLACE FUNCTION public.estim_company_retention_blocker(cid uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.company_retention; t text; found boolean; n_days integer; notice integer; enabled boolean;
BEGIN
  SELECT s.company_days, public.estim_retention_notice(s.company_warning_days), s.company_deletion_enabled INTO n_days, notice, enabled
    FROM public.retention_settings s WHERE s.id;
  SELECT * INTO r FROM public.company_retention WHERE company_id = cid;
  IF r.company_id IS NULL OR r.deleted_at IS NOT NULL OR NOT EXISTS (SELECT 1 FROM public.companies WHERE id = cid) THEN RETURN 'gone'; END IF;
  IF (SELECT active FROM public.companies WHERE id = cid) THEN RETURN 'active'; END IF;
  IF NOT coalesce(enabled, false) THEN RETURN 'paused'; END IF;
  IF n_days IS NULL OR r.deactivated_since > now() - make_interval(days => n_days) THEN RETURN 'not_due'; END IF;
  IF r.first_warned_at IS NULL OR r.first_warned_at > now() - make_interval(days => notice)
     OR r.last_warned_at IS NULL OR r.last_warned_at > now() - interval '20 hours' THEN RETURN 'unwarned'; END IF;
  FOR t IN SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables b
             ON b.table_schema = c.table_schema AND b.table_name = c.table_name AND b.table_type = 'BASE TABLE'
            WHERE c.table_schema = 'public' AND c.column_name = 'company_id' AND c.table_name LIKE 'samtal\_%' LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I WHERE company_id = $1)', t) INTO found USING cid;
    IF found THEN RETURN 'samtal'; END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.email_connections WHERE company_id = cid AND status <> 'revoked') THEN RETURN 'email'; END IF;
  RETURN 'ok';
END $$;

CREATE OR REPLACE FUNCTION public.estim_company_retention_delete(cid uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.company_retention; why text; members uuid[]; t text;
BEGIN
  SELECT * INTO r FROM public.company_retention WHERE company_id = cid FOR UPDATE SKIP LOCKED;
  IF r.company_id IS NULL THEN RETURN 'busy'; END IF;
  why := public.estim_company_retention_blocker(cid);
  IF why <> 'ok' THEN RETURN why; END IF;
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
  -- Any other table with a company_id column, except Samtal's (blocked above) and the retention records. A table
  -- added later that cannot be deleted this way makes the whole call fail, so nothing is half deleted.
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

COMMIT;
