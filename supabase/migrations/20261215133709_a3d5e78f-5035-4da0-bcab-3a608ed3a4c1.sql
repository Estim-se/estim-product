-- Admin Support Mode, phase 3 (flag SUPPORT_ADMIN, off by default; needs docs/access/support-access-events.sql):
-- the only way a platform admin changes a customer company's ordinary data from the customer view. Each change is one
-- explicitly authorized function, run by the server (service role) after the support gate in src/lib/support/:
--
--   estim_support_save_company     name, signature, e-mail on quotes, hourly rate, travel fee (what every member may
--                                  change; the settings switches are not offered: the ones in use are owner-only)
--   estim_support_save_moment      add or change one price-list item (arbetsmoment); items are switched off, not deleted
--   estim_support_add_document     register an uploaded file in the document library (<company>/support/...)
--   estim_support_update_document  name, type, description of one document
-- Removing a document is not offered: deleting stays with the company's owner (decision 2026-12-15).
--
-- Every function, in one transaction with its change:
--   1. checks the actor is a platform admin now, the company exists and is active, and the actor's latest access
--      record for that company (support_access_events) is an 'open' or 'refresh' from the last 20 minutes and not an
--      'exit', so a write is only possible inside an audited, open support session;
--   2. refuses unknown fields, bad values and stale edits: every changed field carries the value the admin saw
--      ("from"), and the change is refused when the stored value differs, so a customer's own edit is never
--      overwritten unseen;
--   3. keeps the owner-only rules (docs/channels/owner-only-ai-settings.md): companies.settings (the document
--      switches [3] and [7]), whatsapp_auto_reply, every automatic-reply setting and the quote profile cannot be
--      changed here at all;
--   4. appends one row to support_change_events (actor, company, operation, target, changed field names; no values)
--      and one row to audit_log with user_id = the admin, so the change shows in the customer's "Händelser" under the
--      admin's real name (the existing trigger estim_audit_name fills actor_name from the admin's profile); the event
--      reads "Supportläge: …" and after holds only the operation, target and field names (decision 2026-12-15).
--
-- support_change_events is internal like support_access_events: RLS on, no policy, no grant to anon or authenticated,
-- the service role only reads; rows are written only by these functions and nobody changes or deletes them. Deleting
-- a company removes its rows (as support_access_events).
-- Nothing here sends, queues an AI job or touches channels, quotes, drafts or the AI. New objects only; existing
-- tables, functions, triggers, grants and policies are not changed. One transaction; safe to run again.
-- Undo: docs/access/support-admin-changes-rollback.sql.

BEGIN;

CREATE TABLE IF NOT EXISTS public.support_change_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  actor uuid NOT NULL,
  operation text NOT NULL CHECK (operation ~ '^[a-z_]{1,40}$'),
  target_id uuid,
  fields text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.support_change_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.support_change_events TO service_role;
ALTER TABLE public.support_change_events ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS support_change_events_company ON public.support_change_events (company_id, created_at DESC);

-- 1. The session check every function runs first ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._estim_support_session(p_actor uuid, p_company uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_action text;
  v_at timestamptz;
BEGIN
  IF p_actor IS NULL OR NOT EXISTS (SELECT 1 FROM public.platform_admins WHERE user_id = p_actor) THEN
    RAISE EXCEPTION 'support_admin:not_admin' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.companies WHERE id = p_company AND active FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'support_admin:inactive' USING ERRCODE = '42501';
  END IF;
  SELECT action, created_at INTO v_action, v_at FROM public.support_access_events
    WHERE company_id = p_company AND actor = p_actor AND action IN ('open', 'refresh', 'exit')
    ORDER BY created_at DESC, id DESC LIMIT 1;
  IF v_action IS NULL OR v_action = 'exit' OR v_at < now() - interval '20 minutes' THEN
    RAISE EXCEPTION 'support_admin:no_session' USING ERRCODE = '42501';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public._estim_support_session(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._estim_support_record(p_actor uuid, p_company uuid, p_operation text, p_target uuid, p_fields text[])
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.support_change_events (company_id, actor, operation, target_id, fields)
  VALUES (p_company, p_actor, p_operation, p_target, COALESCE(p_fields, '{}'));
  INSERT INTO public.audit_log (company_id, user_id, event, before, after)
  VALUES (p_company, p_actor,
    'Supportläge: ' || CASE p_operation
      WHEN 'company' THEN 'företagsuppgifter ändrade'
      WHEN 'moment_add' THEN 'moment tillagt'
      WHEN 'moment_update' THEN 'moment ändrat'
      WHEN 'document_add' THEN 'dokument tillagt'
      WHEN 'document_update' THEN 'dokument ändrat'
      ELSE 'ändring' END,
    NULL,
    jsonb_build_object('support', true, 'operation', p_operation, 'target_id', p_target, 'fields', to_jsonb(COALESCE(p_fields, '{}'))));
$$;
REVOKE ALL ON FUNCTION public._estim_support_record(uuid, uuid, text, uuid, text[]) FROM PUBLIC, anon, authenticated, service_role;

-- A changed field is {"from": <the value the admin saw>, "to": <the new value>}; a new item's field is {"to": ...}.
CREATE OR REPLACE FUNCTION public._estim_support_change(p_changes jsonb, p_allowed text[], p_new boolean) RETURNS text[]
LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE
  v_key text;
  v_value jsonb;
  v_fields text[] := '{}';
BEGIN
  IF p_changes IS NULL OR jsonb_typeof(p_changes) <> 'object' OR p_changes = '{}'::jsonb THEN
    RAISE EXCEPTION 'support_admin:invalid' USING ERRCODE = '22023';
  END IF;
  FOR v_key, v_value IN SELECT key, value FROM jsonb_each(p_changes) LOOP
    IF NOT v_key = ANY (p_allowed) OR jsonb_typeof(v_value) <> 'object' OR NOT v_value ? 'to'
       OR (NOT p_new AND NOT v_value ? 'from') THEN
      RAISE EXCEPTION 'support_admin:invalid' USING ERRCODE = '22023';
    END IF;
    v_fields := v_fields || v_key;
  END LOOP;
  RETURN v_fields;
END $$;
REVOKE ALL ON FUNCTION public._estim_support_change(jsonb, text[], boolean) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._estim_support_text(p_value jsonb, p_min int, p_max int) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE v text;
BEGIN
  IF p_value IS NULL OR jsonb_typeof(p_value) <> 'string' THEN RAISE EXCEPTION 'support_admin:invalid' USING ERRCODE = '22023'; END IF;
  v := btrim(p_value #>> '{}');
  IF length(v) < p_min OR length(v) > p_max THEN RAISE EXCEPTION 'support_admin:invalid' USING ERRCODE = '22023'; END IF;
  RETURN v;
END $$;
REVOKE ALL ON FUNCTION public._estim_support_text(jsonb, int, int) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._estim_support_number(p_value jsonb, p_max numeric) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE v numeric;
BEGIN
  IF p_value IS NULL OR jsonb_typeof(p_value) <> 'number' THEN RAISE EXCEPTION 'support_admin:invalid' USING ERRCODE = '22023'; END IF;
  v := (p_value #>> '{}')::numeric;
  IF v < 0 OR v > p_max THEN RAISE EXCEPTION 'support_admin:invalid' USING ERRCODE = '22023'; END IF;
  RETURN v;
END $$;
REVOKE ALL ON FUNCTION public._estim_support_number(jsonb, numeric) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._estim_support_bool(p_value jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
BEGIN
  IF p_value IS NULL OR jsonb_typeof(p_value) <> 'boolean' THEN RAISE EXCEPTION 'support_admin:invalid' USING ERRCODE = '22023'; END IF;
  RETURN (p_value #>> '{}')::boolean;
END $$;
REVOKE ALL ON FUNCTION public._estim_support_bool(jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- 2. Company details ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.estim_support_save_company(p_actor uuid, p_company uuid, p_changes jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  c public.companies%ROWTYPE;
  v_fields text[];
  v_name text;
  v_signature text;
  v_email text;
  v_rate numeric;
  v_fee numeric;
  v_to jsonb;
BEGIN
  PERFORM public._estim_support_session(p_actor, p_company);
  v_fields := public._estim_support_change(p_changes,
    ARRAY['name', 'signature', 'reply_to_email', 'hourly_rate_ex_vat', 'travel_fee'], false);
  SELECT * INTO c FROM public.companies WHERE id = p_company FOR UPDATE;

  IF (p_changes ? 'name' AND p_changes->'name'->'from' IS DISTINCT FROM to_jsonb(c.name))
     OR (p_changes ? 'signature' AND p_changes->'signature'->'from' IS DISTINCT FROM to_jsonb(c.signature))
     OR (p_changes ? 'reply_to_email' AND p_changes->'reply_to_email'->'from' IS DISTINCT FROM COALESCE(to_jsonb(c.reply_to_email), 'null'::jsonb))
     OR (p_changes ? 'hourly_rate_ex_vat' AND p_changes->'hourly_rate_ex_vat'->'from' IS DISTINCT FROM to_jsonb(c.hourly_rate_ex_vat))
     OR (p_changes ? 'travel_fee' AND p_changes->'travel_fee'->'from' IS DISTINCT FROM to_jsonb(c.travel_fee)) THEN
    RAISE EXCEPTION 'support_admin:stale' USING ERRCODE = '40001';
  END IF;

  v_name := CASE WHEN p_changes ? 'name' THEN public._estim_support_text(p_changes->'name'->'to', 1, 200) ELSE c.name END;
  v_signature := CASE WHEN p_changes ? 'signature' THEN public._estim_support_text(p_changes->'signature'->'to', 0, 2000) ELSE c.signature END;
  IF p_changes ? 'reply_to_email' THEN
    v_to := p_changes->'reply_to_email'->'to';
    IF v_to = 'null'::jsonb OR (jsonb_typeof(v_to) = 'string' AND btrim(v_to #>> '{}') = '') THEN
      v_email := NULL;
    ELSE
      v_email := public._estim_support_text(v_to, 3, 254);
      IF v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN RAISE EXCEPTION 'support_admin:invalid' USING ERRCODE = '22023'; END IF;
    END IF;
  ELSE
    v_email := c.reply_to_email;
  END IF;
  v_rate := CASE WHEN p_changes ? 'hourly_rate_ex_vat' THEN public._estim_support_number(p_changes->'hourly_rate_ex_vat'->'to', 100000) ELSE c.hourly_rate_ex_vat END;
  v_fee := CASE WHEN p_changes ? 'travel_fee' THEN public._estim_support_number(p_changes->'travel_fee'->'to', 100000) ELSE c.travel_fee END;

  UPDATE public.companies
     SET name = v_name, signature = v_signature, reply_to_email = v_email,
         hourly_rate_ex_vat = v_rate, travel_fee = v_fee
   WHERE id = p_company;
  PERFORM public._estim_support_record(p_actor, p_company, 'company', NULL, v_fields);
END $$;

-- 3. Price-list items --------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.estim_support_save_moment(p_actor uuid, p_company uuid, p_moment uuid, p_changes jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  m public.moments%ROWTYPE;
  v_fields text[];
  v_id uuid;
  v_key text;
  v_current jsonb;
BEGIN
  PERFORM public._estim_support_session(p_actor, p_company);
  v_fields := public._estim_support_change(p_changes,
    ARRAY['name', 'unit', 'hours_per_unit', 'material_per_unit_ex_vat', 'role', 'rot_eligible', 'active'], p_moment IS NULL);

  IF p_moment IS NULL THEN
    IF NOT (p_changes ? 'name' AND p_changes ? 'unit' AND p_changes ? 'hours_per_unit' AND p_changes ? 'material_per_unit_ex_vat') THEN
      RAISE EXCEPTION 'support_admin:invalid' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.moments (company_id, name, unit, hours_per_unit, material_per_unit_ex_vat, role, rot_eligible, active)
    VALUES (
      p_company,
      public._estim_support_text(p_changes->'name'->'to', 1, 200),
      public._estim_support_text(p_changes->'unit'->'to', 1, 20),
      public._estim_support_number(p_changes->'hours_per_unit'->'to', 10000),
      public._estim_support_number(p_changes->'material_per_unit_ex_vat'->'to', 10000000),
      CASE WHEN p_changes ? 'role' THEN public._estim_support_text(p_changes->'role'->'to', 1, 60) ELSE 'elektriker' END,
      CASE WHEN p_changes ? 'rot_eligible' THEN public._estim_support_bool(p_changes->'rot_eligible'->'to') ELSE true END,
      CASE WHEN p_changes ? 'active' THEN public._estim_support_bool(p_changes->'active'->'to') ELSE true END
    ) RETURNING id INTO v_id;
    PERFORM public._estim_support_record(p_actor, p_company, 'moment_add', v_id, v_fields);
    RETURN v_id;
  END IF;

  SELECT * INTO m FROM public.moments WHERE id = p_moment AND company_id = p_company FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'support_admin:not_found' USING ERRCODE = 'P0002'; END IF;
  v_current := to_jsonb(m);
  FOREACH v_key IN ARRAY v_fields LOOP
    IF p_changes->v_key->'from' IS DISTINCT FROM v_current->v_key THEN
      RAISE EXCEPTION 'support_admin:stale' USING ERRCODE = '40001';
    END IF;
  END LOOP;
  UPDATE public.moments SET
    name = CASE WHEN p_changes ? 'name' THEN public._estim_support_text(p_changes->'name'->'to', 1, 200) ELSE name END,
    unit = CASE WHEN p_changes ? 'unit' THEN public._estim_support_text(p_changes->'unit'->'to', 1, 20) ELSE unit END,
    hours_per_unit = CASE WHEN p_changes ? 'hours_per_unit' THEN public._estim_support_number(p_changes->'hours_per_unit'->'to', 10000) ELSE hours_per_unit END,
    material_per_unit_ex_vat = CASE WHEN p_changes ? 'material_per_unit_ex_vat' THEN public._estim_support_number(p_changes->'material_per_unit_ex_vat'->'to', 10000000) ELSE material_per_unit_ex_vat END,
    role = CASE WHEN p_changes ? 'role' THEN public._estim_support_text(p_changes->'role'->'to', 1, 60) ELSE role END,
    rot_eligible = CASE WHEN p_changes ? 'rot_eligible' THEN public._estim_support_bool(p_changes->'rot_eligible'->'to') ELSE rot_eligible END,
    active = CASE WHEN p_changes ? 'active' THEN public._estim_support_bool(p_changes->'active'->'to') ELSE active END
  WHERE id = p_moment AND company_id = p_company;
  PERFORM public._estim_support_record(p_actor, p_company, 'moment_update', p_moment, v_fields);
  RETURN p_moment;
END $$;

-- 4. Document library --------------------------------------------------------------------------------------------
-- The server uploads the file first (private bucket company-documents, <company>/support/<upload id>-<name>, checked
-- for size and real type), then registers it here; it removes the file again when this refuses.
CREATE OR REPLACE FUNCTION public.estim_support_add_document(
  p_actor uuid, p_company uuid, p_name text, p_doc_type text, p_description text, p_file_path text, p_file_name text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid;
BEGIN
  PERFORM public._estim_support_session(p_actor, p_company);
  IF p_file_path IS NULL OR p_file_path !~ ('^' || p_company::text || '/support/[0-9a-f-]{36}-[A-Za-z0-9_.-]{1,80}$')
     OR p_doc_type IS NULL OR p_doc_type NOT IN ('forsakring', 'fskatt', 'certifikat', 'ovrigt')
     OR length(btrim(COALESCE(p_name, ''))) NOT BETWEEN 1 AND 120 OR length(COALESCE(p_description, '')) > 500
     OR length(COALESCE(p_file_name, '')) > 200 THEN
    RAISE EXCEPTION 'support_admin:invalid' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.company_documents WHERE company_id = p_company AND file_path = p_file_path) THEN
    RAISE EXCEPTION 'support_admin:invalid' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.company_documents (company_id, name, doc_type, description, file_path, file_name, uploaded_at)
  VALUES (p_company, btrim(p_name), p_doc_type, COALESCE(p_description, ''), p_file_path, COALESCE(p_file_name, ''), now())
  RETURNING id INTO v_id;
  PERFORM public._estim_support_record(p_actor, p_company, 'document_add', v_id, ARRAY['name', 'doc_type', 'description', 'file']);
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.estim_support_update_document(p_actor uuid, p_company uuid, p_document uuid, p_changes jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  d public.company_documents%ROWTYPE;
  v_fields text[];
  v_key text;
  v_current jsonb;
  v_type text;
BEGIN
  PERFORM public._estim_support_session(p_actor, p_company);
  v_fields := public._estim_support_change(p_changes, ARRAY['name', 'doc_type', 'description'], false);
  SELECT * INTO d FROM public.company_documents WHERE id = p_document AND company_id = p_company FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'support_admin:not_found' USING ERRCODE = 'P0002'; END IF;
  v_current := to_jsonb(d);
  FOREACH v_key IN ARRAY v_fields LOOP
    IF p_changes->v_key->'from' IS DISTINCT FROM v_current->v_key THEN
      RAISE EXCEPTION 'support_admin:stale' USING ERRCODE = '40001';
    END IF;
  END LOOP;
  IF p_changes ? 'doc_type' THEN
    v_type := public._estim_support_text(p_changes->'doc_type'->'to', 1, 20);
    IF v_type NOT IN ('forsakring', 'fskatt', 'certifikat', 'ovrigt') THEN RAISE EXCEPTION 'support_admin:invalid' USING ERRCODE = '22023'; END IF;
  END IF;
  UPDATE public.company_documents SET
    name = CASE WHEN p_changes ? 'name' THEN public._estim_support_text(p_changes->'name'->'to', 1, 120) ELSE name END,
    doc_type = COALESCE(v_type, doc_type),
    description = CASE WHEN p_changes ? 'description' THEN public._estim_support_text(p_changes->'description'->'to', 0, 500) ELSE description END
  WHERE id = p_document AND company_id = p_company;
  PERFORM public._estim_support_record(p_actor, p_company, 'document_update', p_document, v_fields);
END $$;

REVOKE ALL ON FUNCTION public.estim_support_save_company(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.estim_support_save_moment(uuid, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.estim_support_add_document(uuid, uuid, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.estim_support_update_document(uuid, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_support_save_company(uuid, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.estim_support_save_moment(uuid, uuid, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.estim_support_add_document(uuid, uuid, text, text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.estim_support_update_document(uuid, uuid, uuid, jsonb) TO service_role;

DROP FUNCTION IF EXISTS public.estim_support_remove_document(uuid, uuid, uuid);

COMMIT;
