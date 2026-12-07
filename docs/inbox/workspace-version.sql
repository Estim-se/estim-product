-- Inbox: cheap workspace version check before the full workspace read. PREPARED, NOT APPLIED.
-- Run in the Supabase SQL Editor (or ask Lovable for a migration with exactly this SQL) after this file is reviewed.
--
-- Why: every inbox poll calls loadWorkspace, which runs about 15 PostgREST requests and returns the whole company
-- inbox. With this function the browser first asks for one short text value and runs the full read only when the
-- value has changed (and at least every few minutes as a safety net). That cuts egress and API log volume on
-- polls where nothing changed, which is most of them.
--
-- What it covers: the same company-scoped data loadWorkspace returns. Per table it combines the row count with the
-- latest updated_at/created_at, so inserts, updates (estim_touch keeps updated_at current on the inbox tables) and
-- deletes all change the value. Company document deliveries and channels have no touch trigger, so they also count
-- sent rows and use created_at; the client's periodic full read covers anything else. It also includes the
-- caller's session validity, role and display name, so a revoked session or role change triggers a full read,
-- which reports it as it does today.
--
-- Security: SECURITY INVOKER, so every count runs under the caller's own RLS; the explicit company filter only lets
-- the existing company_id indexes be used. It returns a hash, never row data. Callable by authenticated users only.
-- No table, column, policy or trigger changes; it only adds this function.
CREATE OR REPLACE FUNCTION public.estim_workspace_version()
RETURNS text
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH me AS (SELECT public.my_company() AS cid)
  SELECT CASE
    WHEN NOT coalesce(public.estim_session_valid(), false) THEN 'session-invalid'
    WHEN (SELECT cid FROM me) IS NULL THEN 'no-company'
    ELSE md5(concat_ws('|',
      coalesce((SELECT concat_ws(',', active, updated_at) FROM companies WHERE id = (SELECT cid FROM me)), '-'),
      coalesce((SELECT role::text FROM company_members WHERE user_id = auth.uid()), '-'),
      coalesce((SELECT display_name FROM profiles WHERE id = auth.uid()), '-'),
      (SELECT concat_ws(',', count(*), max(updated_at)) FROM threads WHERE company_id = (SELECT cid FROM me)),
      (SELECT concat_ws(',', count(*), max(updated_at)) FROM messages WHERE company_id = (SELECT cid FROM me)),
      (SELECT concat_ws(',', count(*), max(updated_at)) FROM quotes WHERE company_id = (SELECT cid FROM me)),
      (SELECT concat_ws(',', count(*), max(updated_at)) FROM drafts WHERE company_id = (SELECT cid FROM me)),
      (SELECT concat_ws(',', count(*), max(updated_at)) FROM customers WHERE company_id = (SELECT cid FROM me)),
      (SELECT concat_ws(',', count(*), max(updated_at)) FROM moments WHERE company_id = (SELECT cid FROM me)),
      (SELECT concat_ws(',', count(*), max(updated_at)) FROM audit_log WHERE company_id = (SELECT cid FROM me)),
      (SELECT concat_ws(',', count(*), max(updated_at), max(created_at)) FROM channels WHERE company_id = (SELECT cid FROM me)),
      (SELECT concat_ws(',', count(*), count(*) FILTER (WHERE state = 'sent'), max(updated_at), max(created_at))
         FROM company_document_deliveries WHERE company_id = (SELECT cid FROM me)),
      (SELECT concat_ws(',', count(*), max(updated_at)) FROM company_documents WHERE company_id = (SELECT cid FROM me))
    ))
  END
$$;

REVOKE ALL ON FUNCTION public.estim_workspace_version() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_workspace_version() TO authenticated;

-- Check after applying (signed-in session in the app, or as a test user): the value changes after a new message,
-- a draft edit or a deleted customer, and stays the same between polls when nothing happened.
--   SELECT public.estim_workspace_version();
