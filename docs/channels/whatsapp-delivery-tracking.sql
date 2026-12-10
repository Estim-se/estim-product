-- PROPOSAL, NOT APPLIED. WhatsApp delivery tracking: parts, claims and Meta statuses (phases D2 and F of #309).
-- Explained in docs/channels/whatsapp-delivery-tracking.md. Reviewed in a docs pull request, applied only by Lovable,
-- and only after phase B (docs/channels/whatsapp-uncertain-delivery.sql, PR #310) is operational: this file relies on
-- the 'uncertain' delivery status and on estim_prepare_send refusing to send while a message is uncertain.
--
-- Adds two tables, service-role functions and one trigger on messages. No existing function or column changes.
-- Messages without parts (flag WHATSAPP_DELIVERY_TRACKING off, email, SMS) are never touched by anything below.

DO $$ BEGIN RAISE EXCEPTION 'docs/channels/whatsapp-delivery-tracking.sql is a proposal: do not apply as-is'; END $$;

-- 1. One row per outgoing part: text, quote PDF, library document or manual attachment.
CREATE TABLE public.whatsapp_message_parts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  seq smallint NOT NULL CHECK (seq BETWEEN 0 AND 20),
  kind text NOT NULL CHECK (kind IN ('text', 'quote_pdf', 'library_document', 'manual_attachment')),
  ref_id uuid,
  part_key text NOT NULL UNIQUE CHECK (part_key ~ '^[A-Za-z0-9:_-]{1,200}$'),
  phone_number_id text NOT NULL,
  -- What happened to our request to Meta.
  dispatch text NOT NULL DEFAULT 'planned' CHECK (dispatch IN ('planned', 'dispatching', 'accepted', 'refused', 'uncertain')),
  -- What Meta's status webhooks reported afterwards.
  progress text CHECK (progress IN ('sent', 'delivered', 'read', 'failed')),
  wamid text CHECK (wamid IS NULL OR length(wamid) BETWEEN 1 AND 512),
  error_code integer,
  dispatched_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (message_id, seq),
  CHECK ((kind IN ('text', 'quote_pdf')) = (ref_id IS NULL)),
  CHECK (dispatch <> 'accepted' OR wamid IS NOT NULL)
);
CREATE UNIQUE INDEX whatsapp_message_parts_wamid ON public.whatsapp_message_parts (company_id, wamid) WHERE wamid IS NOT NULL;
CREATE TRIGGER whatsapp_message_parts_touch BEFORE UPDATE ON public.whatsapp_message_parts
  FOR EACH ROW EXECUTE FUNCTION public.estim_touch();

-- 2. Every Meta status once. Early statuses wait here (part_key NULL) until their part is known.
CREATE TABLE public.whatsapp_status_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  wamid text NOT NULL CHECK (length(wamid) BETWEEN 1 AND 512),
  status text NOT NULL CHECK (status IN ('sent', 'delivered', 'read', 'failed')),
  error_code integer,
  status_at timestamptz,
  part_key text REFERENCES public.whatsapp_message_parts(part_key) ON DELETE SET NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, wamid, status)
);

-- Members read their own company's rows (Inbox, phase C). Only the service role writes, through the functions below.
ALTER TABLE public.whatsapp_message_parts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_status_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY whatsapp_message_parts_read ON public.whatsapp_message_parts FOR SELECT TO authenticated USING (company_id = public.my_company());
CREATE POLICY whatsapp_status_events_read ON public.whatsapp_status_events FOR SELECT TO authenticated USING (company_id = public.my_company());
REVOKE ALL ON public.whatsapp_message_parts, public.whatsapp_status_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.whatsapp_message_parts, public.whatsapp_status_events TO authenticated;
GRANT ALL ON public.whatsapp_message_parts, public.whatsapp_status_events TO service_role;

-- 3. Progress from all stored statuses of one wamid. Order-independent, so duplicates and late arrivals give the same
--    result: the furthest of sent/delivered/read wins, and a late 'sent' never replaces 'failed'.
CREATE OR REPLACE FUNCTION public._estim_wa_progress(p_company uuid, p_wamid text) RETURNS text
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT CASE WHEN bool_or(status = 'read') THEN 'read' WHEN bool_or(status = 'delivered') THEN 'delivered'
              WHEN bool_or(status = 'failed') THEN 'failed' WHEN bool_or(status = 'sent') THEN 'sent' END
  FROM public.whatsapp_status_events WHERE company_id = p_company AND wamid = p_wamid
$$;

-- 4. Settle a message from its parts. Only 'uncertain', and 'not_sent' with parts, are touched; 'sent' never is.
CREATE OR REPLACE FUNCTION public._estim_wa_settle_message(p_message_id uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE m public.messages; total int; reached int; open_parts int; result text; partial text;
BEGIN
  SELECT * INTO m FROM public.messages WHERE id = p_message_id FOR UPDATE;
  IF NOT FOUND OR m.channel IS DISTINCT FROM 'wa' OR m.delivery_status NOT IN ('uncertain', 'not_sent') THEN RETURN 'unchanged'; END IF;
  SELECT count(*),
         count(*) FILTER (WHERE dispatch = 'accepted' AND progress IS DISTINCT FROM 'failed'),
         count(*) FILTER (WHERE dispatch IN ('dispatching', 'uncertain'))
    INTO total, reached, open_parts
    FROM public.whatsapp_message_parts WHERE message_id = m.id;
  IF total = 0 THEN RETURN 'no_parts'; END IF;
  partial := format('Delvis levererad: %s av %s delar kom fram. Kontrollera i WhatsApp innan du skickar igen.', reached, total);

  IF m.delivery_status = 'not_sent' THEN
    -- estim gave up, but a part reached the customer or may have: never allow an unchecked resend.
    IF reached = 0 AND open_parts = 0 THEN RETURN 'unchanged'; END IF;
    UPDATE public.messages SET delivery_status = 'uncertain',
      delivery_error = CASE WHEN reached > 0 THEN partial ELSE 'WhatsApp-leveransen är osäker: svaret kan ha nått kunden. Kontrollera i WhatsApp innan du skickar igen.' END
      WHERE id = m.id;
    result := 'uncertain';
  ELSIF reached = total THEN
    -- Same effect as a person choosing "Kom fram" (estim_resolve_delivery, phase B).
    UPDATE public.messages SET delivery_status = 'sent', delivery_error = NULL WHERE id = m.id;
    UPDATE public.threads SET status = 'skickad', read = true, last_message_at = now()
      WHERE id = m.thread_id AND company_id = m.company_id
        AND (m."from" <> 'ai' OR NOT EXISTS (SELECT 1 FROM public.messages n WHERE n.thread_id = m.thread_id AND n."from" = 'kund' AND n.created_at > m.created_at));
    DELETE FROM public.drafts WHERE thread_id = m.thread_id AND company_id = m.company_id AND text = m.text AND attachments = m.attachments;
    result := 'sent';
  ELSIF reached = 0 AND open_parts = 0 THEN
    -- Every part refused, failed or never dispatched: nothing reached the customer, a new send is allowed.
    UPDATE public.messages SET delivery_status = 'not_sent', delivery_error = 'WhatsApp-svaret kom inte fram. Du kan skicka igen.' WHERE id = m.id;
    result := 'not_sent';
  ELSE
    -- Partly delivered or still open: stays uncertain for a person.
    IF reached > 0 AND m.delivery_error IS DISTINCT FROM partial THEN
      UPDATE public.messages SET delivery_error = partial WHERE id = m.id;
    END IF;
    RETURN 'uncertain';
  END IF;
  INSERT INTO public.audit_log(company_id, event, "after")
    VALUES (m.company_id, 'Leverans avgjord av WhatsApp',
            jsonb_build_object('thread_id', m.thread_id, 'message_id', m.id, 'result', result, 'parts', total, 'reached', reached));
  RETURN result;
END $$;

-- 5. When estim leaves 'sending' for 'uncertain' or 'not_sent', settle from what is already known (early statuses,
--    parts accepted before a later part failed). No-op for messages without parts.
CREATE OR REPLACE FUNCTION public._estim_wa_settle_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN PERFORM public._estim_wa_settle_message(NEW.id); RETURN NULL; END $$;
CREATE TRIGGER messages_whatsapp_settle AFTER UPDATE OF delivery_status ON public.messages FOR EACH ROW
  WHEN (NEW.channel = 'wa' AND OLD.delivery_status = 'sending' AND NEW.delivery_status IN ('uncertain', 'not_sent'))
  EXECUTE FUNCTION public._estim_wa_settle_trigger();

-- 6. Plan the parts of a message before its first request (deliverDocumentReply, D2).
--    p_parts: [{"kind":"text"}, {"kind":"quote_pdf"}, {"kind":"library_document","ref_id":"<delivery row>"}, ...]
CREATE OR REPLACE FUNCTION public.estim_wa_plan_parts(p_message_id uuid, p_parts jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE m public.messages; sender text; n int; i int; k text; r uuid; ok boolean; planned jsonb := '[]'::jsonb; existing jsonb;
BEGIN
  IF jsonb_typeof(p_parts) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid parts'; END IF;
  n := jsonb_array_length(p_parts);
  IF n < 1 OR n > 21 THEN RAISE EXCEPTION 'Invalid parts'; END IF;
  SELECT * INTO m FROM public.messages WHERE id = p_message_id FOR UPDATE;
  IF NOT FOUND OR m.channel IS DISTINCT FROM 'wa' OR m."from" NOT IN ('vv', 'ai') OR m.delivery_status <> 'sending' THEN RAISE EXCEPTION 'Not allowed'; END IF;
  SELECT phone_number_id INTO sender FROM public.channels WHERE company_id = m.company_id AND type = 'wa';
  IF sender IS NULL THEN RAISE EXCEPTION 'No WhatsApp channel'; END IF;
  FOR i IN 0 .. n - 1 LOOP
    k := p_parts -> i ->> 'kind';
    r := nullif(p_parts -> i ->> 'ref_id', '')::uuid;
    -- deliverDocumentReply sends: the text alone, one document alone (text as caption), or the text first and then documents.
    IF (n > 1 AND (i = 0) <> (k = 'text')) THEN RAISE EXCEPTION 'Invalid parts'; END IF;
    IF k IN ('text', 'quote_pdf') THEN
      IF r IS NOT NULL THEN RAISE EXCEPTION 'Invalid parts'; END IF;
    ELSIF k = 'library_document' THEN
      IF r IS NULL OR NOT EXISTS (SELECT 1 FROM public.company_document_deliveries WHERE id = r AND message_id = m.id AND company_id = m.company_id) THEN
        RAISE EXCEPTION 'Unknown document';
      END IF;
    ELSIF k = 'manual_attachment' THEN
      IF r IS NULL OR to_regclass('public.message_attachments') IS NULL THEN RAISE EXCEPTION 'Unknown attachment'; END IF;
      EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.message_attachments WHERE id = $1 AND message_id = $2 AND company_id = $3)'
        INTO ok USING r, m.id, m.company_id;
      IF NOT ok THEN RAISE EXCEPTION 'Unknown attachment'; END IF;
    ELSE
      RAISE EXCEPTION 'Invalid parts';
    END IF;
    planned := planned || jsonb_build_array(jsonb_build_object('seq', i, 'kind', k, 'ref_id', r, 'key',
      m.id::text || CASE k WHEN 'text' THEN ':t' WHEN 'quote_pdf' THEN ':q' WHEN 'library_document' THEN ':d:' || r::text ELSE ':a:' || r::text END));
  END LOOP;
  IF (SELECT count(DISTINCT x ->> 'key') FROM jsonb_array_elements(planned) x) <> n THEN RAISE EXCEPTION 'Invalid parts'; END IF;
  SELECT jsonb_agg(jsonb_build_object('seq', seq, 'kind', kind, 'ref_id', ref_id, 'key', part_key) ORDER BY seq)
    INTO existing FROM public.whatsapp_message_parts WHERE message_id = m.id;
  IF existing IS NOT NULL THEN
    IF existing = planned THEN RETURN existing; END IF;
    RAISE EXCEPTION 'Parts already planned';
  END IF;
  INSERT INTO public.whatsapp_message_parts (company_id, message_id, seq, kind, ref_id, part_key, phone_number_id)
    SELECT m.company_id, m.id, (x ->> 'seq')::smallint, x ->> 'kind', nullif(x ->> 'ref_id', '')::uuid, x ->> 'key', sender
    FROM jsonb_array_elements(planned) x;
  RETURN planned;
END $$;

-- 7. Claim a part right before n8n calls Meta. Exactly one caller ever gets 'claimed'; nothing else changes state.
CREATE OR REPLACE FUNCTION public.estim_wa_claim_part(p_key text, p_phone_number_id text, p_to text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE mid uuid; m public.messages; part public.whatsapp_message_parts; phone text;
BEGIN
  SELECT message_id INTO mid FROM public.whatsapp_message_parts WHERE part_key = p_key;
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'unknown'); END IF;
  SELECT * INTO m FROM public.messages WHERE id = mid FOR UPDATE;           -- message first, then part: same order everywhere
  SELECT * INTO part FROM public.whatsapp_message_parts WHERE part_key = p_key FOR UPDATE;
  IF part.phone_number_id IS DISTINCT FROM p_phone_number_id
     OR NOT EXISTS (SELECT 1 FROM public.channels WHERE company_id = part.company_id AND type = 'wa' AND phone_number_id = p_phone_number_id) THEN
    RETURN jsonb_build_object('result', 'mismatch');
  END IF;
  SELECT regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') INTO phone
    FROM public.threads t JOIN public.customers c ON c.id = t.customer_id AND c.company_id = t.company_id
    WHERE t.id = m.thread_id AND t.company_id = m.company_id;
  IF coalesce(phone, '') = '' OR phone IS DISTINCT FROM p_to THEN RETURN jsonb_build_object('result', 'mismatch'); END IF;
  IF part.dispatch = 'accepted' THEN RETURN jsonb_build_object('result', 'accepted', 'wamid', part.wamid); END IF;
  IF part.dispatch <> 'planned' THEN RETURN jsonb_build_object('result', part.dispatch); END IF;
  IF m.delivery_status <> 'sending' THEN RETURN jsonb_build_object('result', 'closed'); END IF;
  UPDATE public.whatsapp_message_parts SET dispatch = 'dispatching', dispatched_at = now() WHERE id = part.id;
  RETURN jsonb_build_object('result', 'claimed');
END $$;

-- 8. Record n8n's classification of Meta's answer. Idempotent; never overrides a different earlier result,
--    except that late proof (a wamid) turns 'uncertain' into 'accepted'.
CREATE OR REPLACE FUNCTION public.estim_wa_complete_part(p_key text, p_outcome text, p_wamid text, p_error_code integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE mid uuid; part public.whatsapp_message_parts; w text := nullif(trim(p_wamid), '');
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('accepted', 'refused', 'uncertain') OR ((p_outcome = 'accepted') <> (w IS NOT NULL)) THEN
    RETURN jsonb_build_object('result', 'invalid');
  END IF;
  SELECT message_id INTO mid FROM public.whatsapp_message_parts WHERE part_key = p_key;
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'unknown'); END IF;
  PERFORM 1 FROM public.messages WHERE id = mid FOR UPDATE;
  SELECT * INTO part FROM public.whatsapp_message_parts WHERE part_key = p_key FOR UPDATE;
  IF part.dispatch = p_outcome AND part.wamid IS NOT DISTINCT FROM coalesce(w, part.wamid) THEN
    RETURN jsonb_build_object('result', 'duplicate');
  END IF;
  IF NOT (part.dispatch = 'dispatching' OR (part.dispatch = 'uncertain' AND p_outcome = 'accepted')) THEN
    RETURN jsonb_build_object('result', 'conflict');
  END IF;
  IF w IS NOT NULL AND EXISTS (SELECT 1 FROM public.whatsapp_message_parts WHERE company_id = part.company_id AND wamid = w AND id <> part.id) THEN
    RETURN jsonb_build_object('result', 'conflict');
  END IF;
  UPDATE public.whatsapp_message_parts SET dispatch = p_outcome, wamid = coalesce(w, wamid), error_code = p_error_code, completed_at = now()
    WHERE id = part.id;
  IF w IS NOT NULL THEN
    UPDATE public.whatsapp_status_events SET part_key = part.part_key WHERE company_id = part.company_id AND wamid = w AND part_key IS NULL;
    UPDATE public.whatsapp_message_parts SET progress = public._estim_wa_progress(part.company_id, w) WHERE id = part.id;
  END IF;
  PERFORM public._estim_wa_settle_message(mid);
  RETURN jsonb_build_object('result', 'applied');
END $$;

-- 9. Apply one Meta status. The company comes only from the sender number; a key is trusted only inside that company
--    and only to attach a wamid to a part that has none.
CREATE OR REPLACE FUNCTION public.estim_wa_apply_status(p_phone_number_id text, p_wamid text, p_status text, p_status_at timestamptz,
                                                        p_key text, p_error_code integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE cid uuid; part_id uuid; mid uuid; part public.whatsapp_message_parts; inserted int;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('sent', 'delivered', 'read', 'failed') OR p_wamid IS NULL OR length(p_wamid) NOT BETWEEN 1 AND 512 THEN
    RETURN 'invalid';
  END IF;
  SELECT company_id INTO cid FROM public.channels WHERE type = 'wa' AND phone_number_id = p_phone_number_id;
  IF NOT FOUND THEN RETURN 'unknown_channel'; END IF;
  SELECT id, message_id INTO part_id, mid FROM public.whatsapp_message_parts WHERE company_id = cid AND wamid = p_wamid;
  IF part_id IS NULL AND p_key IS NOT NULL THEN
    SELECT id, message_id INTO part_id, mid FROM public.whatsapp_message_parts WHERE company_id = cid AND part_key = p_key AND wamid IS NULL;
  END IF;
  IF part_id IS NOT NULL THEN
    PERFORM 1 FROM public.messages WHERE id = mid FOR UPDATE;
    SELECT * INTO part FROM public.whatsapp_message_parts WHERE id = part_id FOR UPDATE;
    IF part.wamid IS NOT NULL AND part.wamid <> p_wamid THEN part_id := NULL; END IF;   -- lost a race to another wamid
  END IF;
  INSERT INTO public.whatsapp_status_events (company_id, wamid, status, error_code, status_at, part_key)
    VALUES (cid, p_wamid, p_status, p_error_code, p_status_at, CASE WHEN part_id IS NOT NULL THEN part.part_key END)
    ON CONFLICT (company_id, wamid, status) DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  IF part_id IS NULL THEN RETURN CASE WHEN inserted = 0 THEN 'duplicate' ELSE 'unmatched' END; END IF;
  -- Any status proves Meta accepted this request.
  UPDATE public.whatsapp_message_parts
     SET wamid = p_wamid, dispatch = 'accepted', completed_at = coalesce(completed_at, now()),
         progress = public._estim_wa_progress(cid, p_wamid),
         error_code = coalesce(error_code, (SELECT e.error_code FROM public.whatsapp_status_events e
                                             WHERE e.company_id = cid AND e.wamid = p_wamid AND e.status = 'failed'))
   WHERE id = part_id;
  UPDATE public.whatsapp_status_events SET part_key = part.part_key WHERE company_id = cid AND wamid = p_wamid AND part_key IS NULL;
  PERFORM public._estim_wa_settle_message(mid);
  RETURN CASE WHEN inserted = 0 THEN 'duplicate' ELSE 'applied' END;
END $$;

REVOKE ALL ON FUNCTION public._estim_wa_progress(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._estim_wa_settle_message(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._estim_wa_settle_trigger() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.estim_wa_plan_parts(uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.estim_wa_claim_part(text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.estim_wa_complete_part(text, text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.estim_wa_apply_status(text, text, text, timestamptz, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._estim_wa_progress(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public._estim_wa_settle_message(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.estim_wa_plan_parts(uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.estim_wa_claim_part(text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.estim_wa_complete_part(text, text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.estim_wa_apply_status(text, text, text, timestamptz, text, integer) TO service_role;
