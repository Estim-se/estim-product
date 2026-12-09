-- Quote delivery, PDF snapshots, company quote profile and public /offert/$token portal
-- (proposal for M1; behind QUOTE_DELIVERY in M2 and QUOTE_PORTAL in M3, both off by default).
--
-- New objects only: a private storage bucket (quote-pdfs), two new tables (company_quote_settings, sent_quotes),
-- a message-move trigger and service-role RPCs. Existing tables, estim_prepare_send and existing quote/inbox flows
-- are untouched.
--
-- Migration-safe variant of quote-delivery.sql: same objects and same SQL, but for each new table the order is
-- CREATE TABLE, REVOKE/GRANT (service_role included), ENABLE ROW LEVEL SECURITY, CREATE POLICY.
-- Apply this file instead of quote-delivery.sql, not both.
--
-- Review this file before asking Lovable to apply it as a migration. One transaction; safe to run again.
BEGIN;

-- 1. Private bucket for immutable server-generated quote PDFs: <company_id>/<thread_id>/<id>.pdf. 10 MB max, PDF only.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('quote-pdfs', 'quote-pdfs', false, 10485760, ARRAY['application/pdf'])
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS quote_pdfs_read ON storage.objects;
CREATE POLICY quote_pdfs_read ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'quote-pdfs' AND (storage.foldername(name))[1] = public.my_company()::text);

-- 2. Optional per-company quote profile (Inställningar -> Företag). Absent row falls back to companies + company_branding.
CREATE TABLE IF NOT EXISTS public.company_quote_settings (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  org_nr text CHECK (org_nr IS NULL OR length(btrim(org_nr)) BETWEEN 1 AND 30),
  phone text CHECK (phone IS NULL OR length(btrim(phone)) BETWEEN 1 AND 40),
  address text CHECK (address IS NULL OR length(btrim(address)) BETWEEN 1 AND 300),
  validity_days integer NOT NULL DEFAULT 30 CHECK (validity_days BETWEEN 1 AND 365),
  terms_text text CHECK (terms_text IS NULL OR length(btrim(terms_text)) <= 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.company_quote_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.company_quote_settings TO authenticated;
GRANT ALL ON public.company_quote_settings TO service_role;
ALTER TABLE public.company_quote_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS company_quote_settings_read ON public.company_quote_settings;
CREATE POLICY company_quote_settings_read ON public.company_quote_settings FOR SELECT TO authenticated
  USING (company_id = public.my_company());

DROP POLICY IF EXISTS company_quote_settings_insert ON public.company_quote_settings;
CREATE POLICY company_quote_settings_insert ON public.company_quote_settings FOR INSERT TO authenticated
  WITH CHECK (
    company_id = public.my_company()
    AND EXISTS (
      SELECT 1 FROM public.company_members m
      WHERE m.user_id = auth.uid() AND m.company_id = company_quote_settings.company_id AND m.role = 'ägare'
    )
  );

DROP POLICY IF EXISTS company_quote_settings_update ON public.company_quote_settings;
CREATE POLICY company_quote_settings_update ON public.company_quote_settings FOR UPDATE TO authenticated
  USING (
    company_id = public.my_company()
    AND EXISTS (
      SELECT 1 FROM public.company_members m
      WHERE m.user_id = auth.uid() AND m.company_id = company_quote_settings.company_id AND m.role = 'ägare'
    )
  )
  WITH CHECK (
    company_id = public.my_company()
    AND EXISTS (
      SELECT 1 FROM public.company_members m
      WHERE m.user_id = auth.uid() AND m.company_id = company_quote_settings.company_id AND m.role = 'ägare'
    )
  );

-- 3. Immutable snapshots of quotes actually sent to customers, plus hashed portal token and customer decision state.
CREATE TABLE IF NOT EXISTS public.sent_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  thread_id uuid NOT NULL,
  message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  quote_id uuid REFERENCES public.quotes(id) ON DELETE SET NULL,
  quote_nr text NOT NULL CHECK (length(btrim(quote_nr)) BETWEEN 1 AND 40),
  quote_version integer NOT NULL CHECK (quote_version >= 1),
  prisform text NOT NULL CHECK (prisform IN ('fast', 'ungefar')),
  snapshot jsonb NOT NULL,
  pdf_path text NOT NULL CHECK (pdf_path LIKE company_id::text || '/%' AND pdf_path NOT LIKE '%..%'),
  pdf_sha256 text NOT NULL CHECK (pdf_sha256 ~ '^[0-9a-f]{64}$'),
  accepted_pdf_path text CHECK (accepted_pdf_path IS NULL OR (accepted_pdf_path LIKE company_id::text || '/%' AND accepted_pdf_path NOT LIKE '%..%')),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  superseded_at timestamptz,
  superseded_by uuid REFERENCES public.sent_quotes(id) ON DELETE SET NULL,
  opened_at timestamptz,
  decision text NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending', 'accepted', 'proceeded', 'declined')),
  decided_at timestamptz,
  decided_name text CHECK (decided_name IS NULL OR length(btrim(decided_name)) BETWEEN 1 AND 120),
  decided_choice jsonb,
  decided_reason text CHECK (decided_reason IS NULL OR length(btrim(decided_reason)) <= 1000),
  decided_ip_hash text CHECK (decided_ip_hash IS NULL OR decided_ip_hash ~ '^[0-9a-f]{64}$'),
  confirmation_message_id uuid REFERENCES public.messages(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (message_id),
  FOREIGN KEY (company_id, thread_id) REFERENCES public.threads(company_id, id) ON DELETE CASCADE,
  CHECK ((decision = 'pending') = (decided_at IS NULL)),
  CHECK (decision <> 'accepted' OR prisform = 'fast'),
  CHECK (decision <> 'proceeded' OR prisform = 'ungefar')
);
CREATE INDEX IF NOT EXISTS sent_quotes_thread_idx ON public.sent_quotes (company_id, thread_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sent_quotes_message_idx ON public.sent_quotes (message_id);

REVOKE ALL ON public.sent_quotes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.sent_quotes TO authenticated;
GRANT ALL ON public.sent_quotes TO service_role;
ALTER TABLE public.sent_quotes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sent_quotes_company_read ON public.sent_quotes;
CREATE POLICY sent_quotes_company_read ON public.sent_quotes FOR SELECT TO authenticated
  USING (company_id = public.my_company());

-- 4. Keep sent_quotes aligned if a message moves to another thread of the same company (email merge/split).
CREATE OR REPLACE FUNCTION public.estim_follow_moved_sent_quote()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.sent_quotes SET thread_id = NEW.thread_id, updated_at = now()
  WHERE message_id = NEW.id AND company_id = NEW.company_id;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.estim_follow_moved_sent_quote() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS follow_moved_sent_quote ON public.messages;
CREATE TRIGGER follow_moved_sent_quote AFTER UPDATE OF thread_id ON public.messages
  FOR EACH ROW WHEN (OLD.thread_id IS DISTINCT FROM NEW.thread_id)
  EXECUTE FUNCTION public.estim_follow_moved_sent_quote();

-- 5. Record a sent quote snapshot for a human-approved outgoing message (service_role only).
-- Refuses automatic AI messages ("from" <> 'vv' or approved_by IS NULL) and supersedes earlier open links on the thread.
CREATE OR REPLACE FUNCTION public.estim_record_sent_quote(
  p_company_id uuid,
  p_thread_id uuid,
  p_message_id uuid,
  p_quote_id uuid,
  p_quote_nr text,
  p_quote_version integer,
  p_prisform text,
  p_snapshot jsonb,
  p_pdf_path text,
  p_pdf_sha256 text,
  p_token_hash text,
  p_expires_at timestamptz
) RETURNS public.sent_quotes
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  m record;
  r public.sent_quotes;
BEGIN
  PERFORM 1 FROM public.threads WHERE id = p_thread_id AND company_id = p_company_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501';
  END IF;
  SELECT id, "from", channel, approved_by INTO m
  FROM public.messages
  WHERE id = p_message_id AND company_id = p_company_id AND thread_id = p_thread_id;
  IF NOT FOUND OR m."from" IS DISTINCT FROM 'vv' OR m.approved_by IS NULL OR m.channel NOT IN ('email', 'wa') THEN
    RAISE EXCEPTION 'manual_approval_required' USING ERRCODE = '42501';
  END IF;
  IF p_snapshot IS NULL OR jsonb_typeof(p_snapshot) <> 'object' OR p_expires_at <= now() THEN
    RAISE EXCEPTION 'invalid_quote_snapshot' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'quote-pdfs' AND name = p_pdf_path) THEN
    RAISE EXCEPTION 'file_missing' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.sent_quotes (
    company_id, thread_id, message_id, quote_id, quote_nr, quote_version, prisform,
    snapshot, pdf_path, pdf_sha256, token_hash, expires_at
  ) VALUES (
    p_company_id, p_thread_id, p_message_id, p_quote_id, btrim(p_quote_nr), p_quote_version, p_prisform,
    p_snapshot, p_pdf_path, p_pdf_sha256, p_token_hash, p_expires_at
  )
  RETURNING * INTO r;

  UPDATE public.sent_quotes
  SET superseded_at = now(), superseded_by = r.id, updated_at = now()
  WHERE company_id = p_company_id
    AND thread_id = p_thread_id
    AND id <> r.id
    AND superseded_at IS NULL
    AND decision = 'pending';

  RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.estim_record_sent_quote(uuid, uuid, uuid, uuid, text, integer, text, jsonb, text, text, text, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_record_sent_quote(uuid, uuid, uuid, uuid, text, integer, text, jsonb, text, text, text, timestamptz)
  TO service_role;

-- 6. Read-only portal lookup by SHA-256 token hash (service_role only). Never leaks other companies or unsent drafts.
CREATE OR REPLACE FUNCTION public.estim_quote_portal_lookup(p_token_hash text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  sq public.sent_quotes;
  company_active boolean;
  effective_status text;
  history jsonb;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('status', 'invalid');
  END IF;
  SELECT * INTO sq FROM public.sent_quotes WHERE token_hash = p_token_hash;
  IF sq.id IS NULL THEN
    RETURN jsonb_build_object('status', 'invalid');
  END IF;
  SELECT active INTO company_active FROM public.companies WHERE id = sq.company_id;
  IF COALESCE(company_active, false) IS NOT TRUE THEN
    RETURN jsonb_build_object('status', 'invalid');
  END IF;

  effective_status := CASE
    WHEN sq.decision <> 'pending' THEN sq.decision
    WHEN sq.superseded_at IS NOT NULL THEN 'superseded'
    WHEN sq.expires_at <= now() THEN 'expired'
    ELSE 'open'
  END;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', h.id,
    'quote_nr', h.quote_nr,
    'quote_version', h.quote_version,
    'prisform', h.prisform,
    'created_at', h.created_at,
    'decision', h.decision,
    'decided_at', h.decided_at,
    'snapshot', h.snapshot
  ) ORDER BY h.quote_version DESC, h.created_at DESC), '[]'::jsonb)
  INTO history
  FROM public.sent_quotes h
  WHERE h.company_id = sq.company_id
    AND h.thread_id = sq.thread_id
    AND h.id <> sq.id
    AND (h.created_at < sq.created_at OR (h.created_at = sq.created_at AND h.quote_version < sq.quote_version));

  RETURN jsonb_build_object(
    'status', effective_status,
    'id', sq.id,
    'company_id', sq.company_id,
    'thread_id', sq.thread_id,
    'quote_nr', sq.quote_nr,
    'quote_version', sq.quote_version,
    'prisform', sq.prisform,
    'snapshot', sq.snapshot,
    'pdf_path', sq.pdf_path,
    'accepted_pdf_path', sq.accepted_pdf_path,
    'expires_at', sq.expires_at,
    'superseded_at', sq.superseded_at,
    'opened_at', sq.opened_at,
    'decision', sq.decision,
    'decided_at', sq.decided_at,
    'decided_name', sq.decided_name,
    'decided_choice', sq.decided_choice,
    'decided_reason', sq.decided_reason,
    'created_at', sq.created_at,
    'history', history
  );
END $$;
REVOKE ALL ON FUNCTION public.estim_quote_portal_lookup(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_quote_portal_lookup(text) TO service_role;

-- 7. Record first portal view and move a 'skickad' thread to 'oppnad' (service_role only).
CREATE OR REPLACE FUNCTION public.estim_quote_portal_mark_opened(p_token_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  sq public.sent_quotes;
  first_open boolean;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN RETURN false; END IF;
  SELECT * INTO sq FROM public.sent_quotes WHERE token_hash = p_token_hash FOR UPDATE;
  IF sq.id IS NULL THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = sq.company_id AND active) THEN RETURN false; END IF;

  first_open := sq.opened_at IS NULL;
  IF first_open THEN
    UPDATE public.sent_quotes SET opened_at = now(), updated_at = now() WHERE id = sq.id;
  END IF;

  IF first_open AND sq.superseded_at IS NULL AND sq.decision = 'pending' AND sq.expires_at > now() THEN
    UPDATE public.threads SET status = 'oppnad', updated_at = now()
    WHERE id = sq.thread_id AND company_id = sq.company_id AND status = 'skickad';
    INSERT INTO public.audit_log (company_id, event, "after")
    VALUES (sq.company_id, 'Offert öppnad', jsonb_build_object(
      'thread_id', sq.thread_id, 'sent_quote_id', sq.id, 'quote_nr', sq.quote_nr, 'quote_version', sq.quote_version
    ));
  END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.estim_quote_portal_mark_opened(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_quote_portal_mark_opened(text) TO service_role;

-- 8. Record customer decision (accepted / proceeded / declined) atomically with inbox message, thread status and audit.
-- Only 'accepted' on prisform='fast' marks the thread 'vunnen'; 'proceeded' on prisform='ungefar' never marks 'vunnen'.
CREATE OR REPLACE FUNCTION public.estim_quote_portal_decide(
  p_token_hash text,
  p_decision text,
  p_name text DEFAULT NULL,
  p_choice jsonb DEFAULT NULL,
  p_reason text DEFAULT NULL,
  p_ip_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  sq public.sent_quotes;
  clean_name text := nullif(btrim(COALESCE(p_name, '')), '');
  clean_reason text := nullif(btrim(COALESCE(p_reason, '')), '');
  sys_text text;
  audit_event text;
  mid uuid;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid');
  END IF;
  SELECT * INTO sq FROM public.sent_quotes WHERE token_hash = p_token_hash FOR UPDATE;
  IF sq.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = sq.company_id AND active) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid');
  END IF;
  PERFORM 1 FROM public.threads WHERE id = sq.thread_id AND company_id = sq.company_id FOR UPDATE;

  IF sq.decision <> 'pending' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'already_decided', 'decision', sq.decision);
  END IF;
  IF sq.superseded_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'superseded');
  END IF;
  IF sq.expires_at <= now() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'expired');
  END IF;
  IF p_decision NOT IN ('accepted', 'proceeded', 'declined') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_decision');
  END IF;
  IF p_decision = 'accepted' AND sq.prisform <> 'fast' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'estimate_not_bindable');
  END IF;
  IF p_decision = 'proceeded' AND sq.prisform <> 'ungefar' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_decision');
  END IF;
  IF p_decision IN ('accepted', 'proceeded') AND clean_name IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'name_required');
  END IF;
  IF clean_name IS NOT NULL AND length(clean_name) > 120 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_input');
  END IF;
  IF clean_reason IS NOT NULL AND length(clean_reason) > 1000 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_input');
  END IF;
  IF p_ip_hash IS NOT NULL AND p_ip_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_input');
  END IF;
  IF p_choice IS NOT NULL AND (
    jsonb_typeof(p_choice) <> 'object'
    OR (p_choice ? 'owners' AND (jsonb_typeof(p_choice->'owners') <> 'number' OR (p_choice->>'owners') NOT IN ('1', '2')))
    OR (p_choice ? 'addOn' AND jsonb_typeof(p_choice->'addOn') <> 'boolean')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_choice');
  END IF;

  UPDATE public.sent_quotes
  SET decision = p_decision,
      decided_at = now(),
      decided_name = clean_name,
      decided_choice = p_choice,
      decided_reason = clean_reason,
      decided_ip_hash = p_ip_hash,
      opened_at = COALESCE(opened_at, now()),
      updated_at = now()
  WHERE id = sq.id;

  IF p_decision = 'accepted' THEN
    sys_text := format('%s godkände Offert #%s', clean_name, sq.quote_nr);
    audit_event := 'Jobb markerat som vunnet';
    UPDATE public.threads
    SET status = 'vunnen', read = false, last_message_at = greatest(last_message_at, now()), updated_at = now()
    WHERE id = sq.thread_id AND company_id = sq.company_id;
  ELSIF p_decision = 'proceeded' THEN
    sys_text := format('%s vill gå vidare med prisuppskattning #%s', clean_name, sq.quote_nr);
    IF clean_reason IS NOT NULL THEN sys_text := sys_text || ' — ' || clean_reason; END IF;
    audit_event := 'Prisuppskattning godkänd för nästa steg';
    UPDATE public.threads
    SET read = false, last_message_at = greatest(last_message_at, now()), updated_at = now()
    WHERE id = sq.thread_id AND company_id = sq.company_id;
  ELSE
    sys_text := CASE
      WHEN sq.prisform = 'ungefar' THEN format('Kunden avböjde prisuppskattning #%s', sq.quote_nr)
      ELSE format('Kunden avböjde Offert #%s', sq.quote_nr)
    END;
    IF clean_reason IS NOT NULL THEN sys_text := sys_text || ' — ' || clean_reason; END IF;
    audit_event := 'Offert avböjd';
    UPDATE public.threads
    SET read = false, last_message_at = greatest(last_message_at, now()), updated_at = now()
    WHERE id = sq.thread_id AND company_id = sq.company_id;
  END IF;

  INSERT INTO public.messages (company_id, thread_id, "from", text, delivery_status)
  VALUES (sq.company_id, sq.thread_id, 'sys', sys_text, 'sent')
  RETURNING id INTO mid;

  INSERT INTO public.audit_log (company_id, event, "after")
  VALUES (sq.company_id, audit_event, jsonb_build_object(
    'thread_id', sq.thread_id,
    'sent_quote_id', sq.id,
    'quote_nr', sq.quote_nr,
    'quote_version', sq.quote_version,
    'decision', p_decision,
    'by', 'customer',
    'message_id', mid
  ));

  RETURN jsonb_build_object(
    'ok', true,
    'id', sq.id,
    'company_id', sq.company_id,
    'thread_id', sq.thread_id,
    'decision', p_decision,
    'quote_nr', sq.quote_nr,
    'quote_version', sq.quote_version,
    'prisform', sq.prisform,
    'message_id', mid
  );
END $$;
REVOKE ALL ON FUNCTION public.estim_quote_portal_decide(text, text, text, jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_quote_portal_decide(text, text, text, jsonb, text, text) TO service_role;

-- 9. Daily retention helper: returns orphan objects in quote-pdfs older than p_orphan_hours for Storage API removal.
CREATE OR REPLACE FUNCTION public.estim_quote_pdf_cleanup(p_orphan_hours integer DEFAULT 24, p_limit integer DEFAULT 500)
RETURNS TABLE (path text) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_orphan_hours < 1 OR p_limit NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'invalid_arguments' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT o.name FROM storage.objects o
    WHERE o.bucket_id = 'quote-pdfs'
      AND o.created_at < now() - make_interval(hours => p_orphan_hours)
      AND NOT EXISTS (
        SELECT 1 FROM public.sent_quotes sq
        WHERE sq.pdf_path = o.name OR sq.accepted_pdf_path = o.name
      )
    ORDER BY o.created_at
    LIMIT p_limit;
END $$;
REVOKE ALL ON FUNCTION public.estim_quote_pdf_cleanup(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_quote_pdf_cleanup(integer, integer) TO service_role;

COMMIT;
