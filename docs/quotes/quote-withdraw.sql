-- Withdraw a sent quote (proposal; not applied). Builds on docs/quotes/quote-delivery.sql.
--
-- What changes:
--   1. sent_quotes.decision also accepts 'withdrawn' (the check constraint sent_quotes_decision_check is replaced).
--   2. New RPC estim_withdraw_sent_quote(uuid) for signed-in members of the quote's own company.
--   3. estim_quote_portal_lookup and estim_quote_portal_decide name 'withdrawn' explicitly as a final state.
-- Nothing else is touched: no other table, no trigger, and estim_record_sent_quote and
-- estim_quote_portal_mark_opened keep their applied text (both already leave a decided quote alone).
--
-- Before applying, compare the two functions this file replaces with what is applied today:
--   SELECT p.proname, md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
--   WHERE p.pronamespace = 'public'::regnamespace
--     AND p.proname IN ('estim_quote_portal_lookup', 'estim_quote_portal_decide');
-- Expected (the bodies in docs/quotes/quote-delivery.sql, which docs/quotes/quote-withdraw-rollback.sql restores):
--   estim_quote_portal_lookup   c5d55d03f29080a6dce28a583fdab022
--   estim_quote_portal_decide   9a9d0f10a8d4438ad1d9562503918e4a
-- If either differs, stop: this file and its rollback would overwrite a newer version.
--
-- Review this file before asking Lovable to apply it as a migration. One transaction; safe to run again.
BEGIN;

-- 1. 'withdrawn' is a decision of its own: final like 'declined', but made by the company, not the customer.
-- The existing rule (decision = 'pending') = (decided_at IS NULL) already requires decided_at for it.
ALTER TABLE public.sent_quotes DROP CONSTRAINT IF EXISTS sent_quotes_decision_check;
ALTER TABLE public.sent_quotes ADD CONSTRAINT sent_quotes_decision_check
  CHECK (decision IN ('pending', 'accepted', 'proceeded', 'declined', 'withdrawn'));

-- 2. Withdraw one sent quote. Signed-in members only, and only inside their own company: a quote of another company
-- answers exactly like one that does not exist. Only a pending quote that is neither superseded nor expired can be
-- withdrawn. The conversation gets a system message; its status, read flag and order are left as they are, and
-- nothing is sent to the customer (the message has no channel and is never delivered).
--
-- Locks: the conversation first, as estim_record_sent_quote does, then the quote row without waiting. The portal
-- functions lock the quote row first, so waiting here could deadlock with a customer answering at that moment;
-- instead the call answers 'busy' and can simply be repeated.
CREATE OR REPLACE FUNCTION public.estim_withdraw_sent_quote(p_sent_quote_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid uuid := auth.uid();
  cid uuid := public.my_company();
  seen public.sent_quotes;
  sq public.sent_quotes;
  actor text;
  sys_text text;
  mid uuid;
BEGIN
  IF uid IS NULL OR cid IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.companies WHERE id = cid AND active) THEN
    RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO seen FROM public.sent_quotes WHERE id = p_sent_quote_id AND company_id = cid;
  IF seen.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;

  PERFORM 1 FROM public.threads WHERE id = seen.thread_id AND company_id = cid FOR UPDATE;
  SELECT * INTO sq FROM public.sent_quotes
  WHERE id = seen.id AND company_id = cid AND thread_id = seen.thread_id
  FOR UPDATE SKIP LOCKED;
  IF sq.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'busy');
  END IF;

  IF sq.decision <> 'pending' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'already_decided', 'decision', sq.decision);
  END IF;
  IF sq.superseded_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'superseded');
  END IF;
  IF sq.expires_at <= now() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'expired');
  END IF;

  UPDATE public.sent_quotes
  SET decision = 'withdrawn', decided_at = now(), updated_at = now()
  WHERE id = sq.id;

  SELECT nullif(btrim(display_name), '') INTO actor FROM public.profiles WHERE id = uid;
  actor := COALESCE(actor, 'En användare');
  sys_text := CASE
    WHEN sq.prisform = 'ungefar' THEN format('%s drog in prisuppskattning #%s', actor, sq.quote_nr)
    ELSE format('%s drog in Offert #%s', actor, sq.quote_nr)
  END;

  INSERT INTO public.messages (company_id, thread_id, "from", text, delivery_status)
  VALUES (sq.company_id, sq.thread_id, 'sys', sys_text, 'sent')
  RETURNING id INTO mid;

  INSERT INTO public.audit_log (company_id, user_id, event, "after")
  VALUES (sq.company_id, uid, 'Offert indragen', jsonb_build_object(
    'thread_id', sq.thread_id,
    'sent_quote_id', sq.id,
    'quote_nr', sq.quote_nr,
    'quote_version', sq.quote_version,
    'decision', 'withdrawn',
    'by', 'member',
    'message_id', mid
  ));

  RETURN jsonb_build_object(
    'ok', true,
    'id', sq.id,
    'thread_id', sq.thread_id,
    'decision', 'withdrawn',
    'quote_nr', sq.quote_nr,
    'quote_version', sq.quote_version,
    'prisform', sq.prisform,
    'message_id', mid
  );
END $$;
REVOKE ALL ON FUNCTION public.estim_withdraw_sent_quote(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_withdraw_sent_quote(uuid) TO authenticated;

-- 3. Portal lookup. Same as docs/quotes/quote-delivery.sql; one line is added: the status of a withdrawn quote is
-- 'withdrawn' whatever else is true of it, so the page never offers buttons for it.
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
    WHEN sq.decision = 'withdrawn' THEN 'withdrawn'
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

-- 4. Portal decision. Same as docs/quotes/quote-delivery.sql; three lines are added: a withdrawn quote refuses every
-- decision with its own reason, before any other check.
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

  IF sq.decision = 'withdrawn' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'withdrawn');
  END IF;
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

COMMIT;
