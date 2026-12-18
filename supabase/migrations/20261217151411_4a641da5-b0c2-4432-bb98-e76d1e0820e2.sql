-- Price kinds for automatic replies (PROPOSED, not applied): the owner chooses which prices an automatic reply may
-- carry, and a final quote never goes out without a person.
-- Runs after docs/channels/autoreply-price-guard.sql and docs/channels/autoreply-reply-safety.sql.
--
-- Today "AI får skicka enkla priser själv" (company_autoreply_price.light_prices) lets every price through at "hög":
-- an amount in the text, an attached estimate and an attached final quote alike. With this file that switch is the
-- heading, and two choices under it decide (new table company_autoreply_price_kinds; no row means both off):
--   list_prices  an amount in the reply text and no attached quote ("vad kostar ett uttag?").
--   estimates    an attached quote whose newest version is an estimate (quotes.prisform = 'ungefar') and whose
--                label is that quote's own number ("Offert #1007").
--   Never        an attached quote that is final (prisform = 'fast'), a quote label that is not this
--                conversation's newest quote, or a conversation without a quote row.
-- Everything else is unchanged: the confidence rule, "hög" for every price, the reply-safety check, quiet hours, the
-- sender check and the 24-hour window. estim_autoreply_block_reason is not touched: the three functions that reserve
-- an automatic send only pass it estim_autoreply_price_allowed(...) where they passed light_prices.
--
-- WhatsApp: the older auto-send (estim_prepare_auto_send) and the module read the same rule, so each is edited in
-- that one expression. A draft without a price never reads the value, so every reply without a price is decided
-- exactly as today. A draft with a price needs the heading switch on as before; production has no WhatsApp row in
-- company_autoreply_price (read on 17 Dec 2026), so no WhatsApp reply changes when this is applied.
-- Companies that already have the heading switch on (three, e-mail, on 17 Dec 2026) get both choices on, so their
-- replies go out as before, except a final quote, which now waits for a person.
--
-- Who may change it: only an owner, the same check as estim_save_channel_autoreply_price. Members read their own
-- company's row; onboarding writes with service_role.
--
-- Before applying, confirm that the three functions are the ones docs/channels/autoreply-reply-safety.sql created.
-- If a checksum differs, stop: something changed the function outside the repository (for example
-- docs/channels/autoreply-draft-origin.sql, which edits the same three; this file must then be rebased on it).
--   SELECT p.proname, md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid IN (
--     'public.estim_prepare_auto_send(uuid)'::regprocedure,
--     'public._estim_channel_autoreply_build_snapshot(uuid,uuid,uuid,uuid)'::regprocedure,
--     'public.estim_channel_autoreply_prepare_send(uuid,uuid,uuid)'::regprocedure);
--   estim_prepare_auto_send                   4518717678bf4cc746f90182bc6525e8
--   _estim_channel_autoreply_build_snapshot   17c481a3bbda686458a0f6f20123bc67
--   estim_channel_autoreply_prepare_send      56f4d58159fe9339879d449a5b596e33
-- (read from production on 17 Dec 2026.)
--
-- No edge function is redeployed. Undo with docs/channels/autoreply-price-kinds-rollback.sql.
-- One transaction; safe to run again.
BEGIN;

-- 1. The two choices per company and channel (new table; no row means both off) --------------------------------
CREATE TABLE IF NOT EXISTS public.company_autoreply_price_kinds (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('whatsapp','email')),
  list_prices boolean NOT NULL DEFAULT false,
  estimates boolean NOT NULL DEFAULT false,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, channel)
);
REVOKE ALL ON public.company_autoreply_price_kinds FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.company_autoreply_price_kinds TO authenticated;
GRANT ALL ON public.company_autoreply_price_kinds TO service_role;
ALTER TABLE public.company_autoreply_price_kinds ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS company_read ON public.company_autoreply_price_kinds;
CREATE POLICY company_read ON public.company_autoreply_price_kinds
  FOR SELECT TO authenticated USING (company_id = public.my_company());

-- Companies with the heading switch on keep sending prices as before (a final quote excepted).
INSERT INTO public.company_autoreply_price_kinds(company_id, channel, list_prices, estimates)
SELECT company_id, channel, true, true FROM public.company_autoreply_price WHERE light_prices
ON CONFLICT (company_id, channel) DO NOTHING;

-- 2. Owner-only save for the settings page (onboarding writes with service_role) ------------------------------
CREATE OR REPLACE FUNCTION public.estim_save_channel_autoreply_price_kinds(
  p_channel text, p_list_prices boolean, p_estimates boolean
) RETURNS public.company_autoreply_price_kinds
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE cid uuid := public.my_company(); r public.company_autoreply_price_kinds;
BEGIN
  IF cid IS NULL OR NOT EXISTS (SELECT 1 FROM public.company_members
      WHERE company_id = cid AND user_id = auth.uid() AND role = 'ägare') THEN
    RAISE EXCEPTION 'not_owner' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.company_autoreply_price_kinds(company_id, channel, list_prices, estimates, updated_by)
  VALUES (cid, p_channel, COALESCE(p_list_prices, false), COALESCE(p_estimates, false), auth.uid())
  ON CONFLICT (company_id, channel) DO UPDATE
    SET list_prices = EXCLUDED.list_prices, estimates = EXCLUDED.estimates,
        updated_by = EXCLUDED.updated_by, updated_at = now()
  RETURNING * INTO r;
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.estim_save_channel_autoreply_price_kinds(text, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_save_channel_autoreply_price_kinds(text, boolean, boolean) TO authenticated;

-- 3. May this draft's price go out automatically? ---------------------------------------------------------------
-- The value the three functions pass to estim_autoreply_block_reason as p_light_prices. It is only read there when
-- the draft carries a price, and "hög" is still required.
CREATE OR REPLACE FUNCTION public.estim_autoreply_price_allowed(
  p_company_id uuid, p_channel text, p_thread_id uuid, p_draft_text text, p_draft_attachments jsonb
) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE
  k public.company_autoreply_price_kinds;
  v_attachment jsonb;
  v_quote boolean := false;
  v_own boolean := true;
  v_nr text;
  v_prisform text;
BEGIN
  IF NOT COALESCE((SELECT light_prices FROM public.company_autoreply_price
      WHERE company_id = p_company_id AND channel = p_channel), false) THEN
    RETURN false;
  END IF;
  SELECT * INTO k FROM public.company_autoreply_price_kinds WHERE company_id = p_company_id AND channel = p_channel;
  IF NOT FOUND THEN RETURN false; END IF;

  SELECT nr, prisform INTO v_nr, v_prisform FROM public.quotes
    WHERE company_id = p_company_id AND thread_id = p_thread_id ORDER BY version DESC LIMIT 1;

  IF p_draft_attachments IS NOT NULL AND jsonb_typeof(p_draft_attachments) = 'array' THEN
    FOR v_attachment IN SELECT value FROM jsonb_array_elements(p_draft_attachments) LOOP
      IF jsonb_typeof(v_attachment) = 'string' AND (v_attachment #>> '{}') LIKE 'Offert%' THEN
        v_quote := true;
        IF v_nr IS NULL OR (v_attachment #>> '{}') <> 'Offert #' || v_nr THEN v_own := false; END IF;
      END IF;
    END LOOP;
  END IF;

  IF v_quote THEN
    RETURN k.estimates AND v_own AND v_prisform = 'ungefar';
  END IF;
  RETURN k.list_prices;
END $$;
REVOKE ALL ON FUNCTION public.estim_autoreply_price_allowed(uuid, text, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_autoreply_price_allowed(uuid, text, uuid, text, jsonb) TO service_role;

-- 4. The three functions that reserve an automatic send ---------------------------------------------------------
-- Same as docs/channels/autoreply-reply-safety.sql. In each, only the light-price argument of
-- estim_autoreply_block_reason changes.
CREATE OR REPLACE FUNCTION public._estim_channel_autoreply_build_snapshot(
  p_job_id uuid, p_company_id uuid, p_thread_id uuid, p_trigger_message_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  t public.threads;
  c_active boolean;
  v_channel text;
  s public.company_channel_autoreply;
  v_override boolean;
  latest_in public.messages;
  trig_in public.messages;
  d public.drafts;
  v_replied boolean;
  v_draft_safe boolean;
  v_light_prices boolean;
  v_proof jsonb := NULL;
  p_row public.channel_autoreply_sender_proof;
BEGIN
  SELECT active INTO c_active FROM public.companies WHERE id = p_company_id;
  IF NOT COALESCE(c_active, false) THEN RETURN NULL; END IF;

  SELECT * INTO t FROM public.threads WHERE id = p_thread_id AND company_id = p_company_id;
  IF NOT FOUND OR t.channel NOT IN ('wa', 'email') THEN RETURN NULL; END IF;
  v_channel := CASE WHEN t.channel = 'wa' THEN 'whatsapp' ELSE 'email' END;

  SELECT * INTO trig_in FROM public.messages
    WHERE id = p_trigger_message_id AND company_id = p_company_id AND thread_id = p_thread_id AND "from" = 'kund';
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT * INTO latest_in FROM public.messages
    WHERE company_id = p_company_id AND thread_id = p_thread_id AND "from" = 'kund'
    ORDER BY created_at DESC, id DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT * INTO s FROM public.company_channel_autoreply
    WHERE company_id = p_company_id AND channel = v_channel;

  SELECT light_prices INTO v_light_prices FROM public.company_autoreply_price
    WHERE company_id = p_company_id AND channel = v_channel;

  SELECT enabled INTO v_override FROM public.channel_autoreply_thread_overrides
    WHERE thread_id = p_thread_id AND company_id = p_company_id;
  IF NOT FOUND AND v_channel = 'whatsapp' THEN
    -- Preserve explicit WhatsApp per-thread overrides stored before this module was applied.
    v_override := t.whatsapp_auto_override;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.messages
    WHERE company_id = p_company_id AND thread_id = p_thread_id AND "from" <> 'kund'
      AND (
        delivery_status = 'sending'
        OR (delivery_status = 'sent' AND created_at >= trig_in.created_at)
        OR (trig_in.provider_message_id IS NOT NULL AND in_reply_to = trig_in.provider_message_id
            AND ("from" = 'ai' OR delivery_status = 'sent'))
      )
  ) INTO v_replied;

  SELECT * INTO d FROM public.drafts WHERE thread_id = p_thread_id AND company_id = p_company_id;
  v_draft_safe := FOUND
    AND d.channel = t.channel
    AND length(trim(d.text)) > 0
    AND NOT d.edited
    AND NOT (d.needs_review AND jsonb_array_length(COALESCE(d.warnings, '[]'::jsonb)) > 0)
    AND t.pending_sender IS NULL
    -- Price guard (docs/channels/autoreply-price-guard.sql).
    AND public.estim_autoreply_block_reason(t.interpretation, d.text, d.attachments,
      -- Price kinds (docs/channels/autoreply-price-kinds.sql).
      public.estim_autoreply_price_allowed(p_company_id, v_channel, p_thread_id, d.text, d.attachments),
      public.estim_reply_safety_kind(d)) IS NULL;

  IF v_channel = 'email' THEN
    SELECT * INTO p_row FROM public.channel_autoreply_sender_proof
      WHERE message_id = p_trigger_message_id AND company_id = p_company_id;
    IF FOUND THEN
      v_proof := jsonb_build_object(
        'message_id', p_row.message_id,
        'checked', p_row.checked,
        'status', p_row.status,
        'checked_at', to_char(p_row.checked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'job', jsonb_build_object(
      'id', p_job_id,
      'companyId', p_company_id,
      'threadId', p_thread_id,
      'triggerMessageId', p_trigger_message_id
    ),
    'channel', v_channel,
    'setting', jsonb_build_object(
      'channel', v_channel,
      'mode', COALESCE(s.mode, 'off'),
      -- WhatsApp waits like email once wait_minutes is set (docs/channels/channel-autoreply-timing.sql); until then the
      -- older "minutes before the window closes" timing applies.
      'leadMinutes', CASE WHEN v_channel = 'whatsapp' AND s.wait_minutes IS NULL THEN COALESCE(s.lead_minutes, 120) ELSE NULL END,
      'waitMinutes', s.wait_minutes,
      'quietFrom', s.quiet_from,
      'quietTo', s.quiet_to
    ),
    'threadOverride', v_override,
    'latestCustomerMessageId', latest_in.id,
    'lastCustomerAt', to_char(
      COALESCE(CASE WHEN v_channel = 'whatsapp' THEN t.last_customer_wa_at END, trig_in.created_at) AT TIME ZONE 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
    ),
    'repliedSinceCustomer', v_replied,
    'draftSafe', v_draft_safe,
    'senderEvidence', v_proof
  );
END $$;
REVOKE ALL ON FUNCTION public._estim_channel_autoreply_build_snapshot(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._estim_channel_autoreply_build_snapshot(uuid, uuid, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_prepare_send(
  p_job_id uuid, p_lease uuid, p_trigger_message_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j public.channel_autoreply_jobs;
  l public.channel_autoreply_leases;
  t public.threads;
  incoming public.messages;
  latest_in uuid;
  d public.drafts;
  v_mid uuid;
  v_reservation uuid := gen_random_uuid();
  v_channel text;
  v_doc record;
  v_prev_mid uuid;
  v_requested boolean;
BEGIN
  SELECT * INTO j FROM public.channel_autoreply_jobs WHERE id = p_job_id AND status = 'sending' FOR UPDATE;
  IF NOT FOUND OR j.trigger_message_id IS DISTINCT FROM p_trigger_message_id THEN
    RETURN jsonb_build_object('action', 'cancelled');
  END IF;

  SELECT * INTO l FROM public.channel_autoreply_leases
    WHERE job_id = j.id AND lease_token = p_lease AND lease_expires_at > now()
      AND dispatch_attempted_at IS NULL AND reservation_token IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_lease' USING ERRCODE = '42501'; END IF;

  IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = j.company_id AND active) THEN
    RETURN jsonb_build_object('action', 'cancelled');
  END IF;

  -- Serialize against manual send (estim_prepare_send also locks threads FOR UPDATE).
  SELECT * INTO t FROM public.threads WHERE id = j.thread_id AND company_id = j.company_id FOR UPDATE;
  IF NOT FOUND OR t.channel NOT IN ('wa', 'email') THEN
    RETURN jsonb_build_object('action', 'cancelled');
  END IF;
  v_channel := CASE WHEN t.channel = 'wa' THEN 'whatsapp' ELSE 'email' END;

  SELECT * INTO incoming FROM public.messages
    WHERE id = p_trigger_message_id AND company_id = j.company_id AND thread_id = j.thread_id AND "from" = 'kund';
  IF NOT FOUND OR incoming.provider_message_id IS NULL THEN
    RETURN jsonb_build_object('action', 'cancelled');
  END IF;

  SELECT id INTO latest_in FROM public.messages
    WHERE company_id = j.company_id AND thread_id = j.thread_id AND "from" = 'kund'
    ORDER BY created_at DESC, id DESC LIMIT 1;
  IF latest_in IS DISTINCT FROM p_trigger_message_id THEN
    RETURN jsonb_build_object('action', 'cancelled');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.messages
    WHERE company_id = j.company_id AND thread_id = j.thread_id AND "from" <> 'kund'
      AND (
        delivery_status = 'sending'
        OR (delivery_status = 'sent' AND created_at >= incoming.created_at)
        OR (in_reply_to = incoming.provider_message_id AND ("from" = 'ai' OR delivery_status = 'sent'))
      )
  ) THEN
    RETURN jsonb_build_object('action', 'cancelled');
  END IF;

  -- WhatsApp 24-hour free-text window check.
  IF t.channel = 'wa' AND (t.last_customer_wa_at IS NULL OR t.last_customer_wa_at < now() - interval '24 hours') THEN
    RETURN jsonb_build_object('action', 'cancelled');
  END IF;

  -- Positive email sender verification proof check.
  IF t.channel = 'email' THEN
    IF t.pending_sender IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM public.channel_autoreply_sender_proof
      WHERE message_id = p_trigger_message_id AND company_id = j.company_id
        AND checked = true AND status = 'verified'
    ) THEN
      RETURN jsonb_build_object('action', 'draft');
    END IF;
  END IF;

  SELECT * INTO d FROM public.drafts WHERE thread_id = j.thread_id AND company_id = j.company_id FOR UPDATE;
  IF NOT FOUND OR d.channel <> t.channel OR length(trim(d.text)) = 0
     OR d.edited OR (d.needs_review AND jsonb_array_length(COALESCE(d.warnings, '[]'::jsonb)) > 0) THEN
    RETURN jsonb_build_object('action', 'draft');
  END IF;

  -- Price guard (docs/channels/autoreply-price-guard.sql), checked again here: a job can wait for days and the draft may have been rewritten.
  IF public.estim_autoreply_block_reason(
       t.interpretation, d.text, d.attachments,
       -- Price kinds (docs/channels/autoreply-price-kinds.sql).
       public.estim_autoreply_price_allowed(j.company_id, v_channel, t.id, d.text, d.attachments),
       public.estim_reply_safety_kind(d)
     ) IS NOT NULL THEN
    RETURN jsonb_build_object('action', 'draft');
  END IF;

  INSERT INTO public.messages(company_id, thread_id, "from", channel, text, attachments, document_ids, in_reply_to, delivery_status)
  VALUES (j.company_id, j.thread_id, 'ai', t.channel, d.text, d.attachments, COALESCE(d.document_ids, '[]'::jsonb), incoming.provider_message_id, 'sending')
  RETURNING id INTO v_mid;

  -- For email, reserve library documents atomically (the existing estim_reserve_documents trigger covers 'wa').
  IF t.channel = 'email'
     AND jsonb_typeof(d.document_ids) = 'array'
     AND jsonb_array_length(d.document_ids) > 0
     -- Email documents: settings[7] once chosen under Mejl, otherwise the WhatsApp choice settings[3].
     AND EXISTS (SELECT 1 FROM public.companies WHERE id = j.company_id AND COALESCE(settings->7, settings->3) = 'true'::jsonb AND active) THEN
    SELECT message_id INTO v_prev_mid FROM public.company_document_deliveries
      WHERE company_id = j.company_id AND thread_id = j.thread_id
      ORDER BY created_at DESC, id DESC LIMIT 1;
    FOR v_doc IN
      SELECT * FROM public.company_documents
      WHERE company_id = j.company_id AND d.document_ids ? id::text AND length(trim(description)) > 0
    LOOP
      v_requested := public.estim_document_requested(
        incoming.text, v_doc.name, v_doc.doc_type,
        EXISTS (SELECT 1 FROM public.company_document_deliveries
                WHERE company_id = j.company_id AND message_id = v_prev_mid AND document_id = v_doc.id)
      );
      IF v_requested OR NOT EXISTS (
        SELECT 1 FROM public.company_document_deliveries
        WHERE company_id = j.company_id AND thread_id = j.thread_id AND document_id = v_doc.id
      ) THEN
        INSERT INTO public.company_document_deliveries(
          company_id, thread_id, message_id, document_id, name, file_path, file_name, source_message_id
        ) VALUES (
          j.company_id, j.thread_id, v_mid, v_doc.id, v_doc.name, v_doc.file_path, v_doc.file_name, incoming.id
        ) ON CONFLICT DO NOTHING;
      END IF;
    END LOOP;
  END IF;

  UPDATE public.channel_autoreply_leases
    SET reservation_token = v_reservation, message_id = v_mid
    WHERE job_id = j.id AND lease_token = p_lease;

  RETURN jsonb_build_object(
    'action', 'reserved',
    'messageId', v_mid,
    'companyId', j.company_id,
    'threadId', j.thread_id,
    'triggerMessageId', j.trigger_message_id,
    'channel', v_channel,
    'reservation', v_reservation
  );
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_prepare_send(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_prepare_send(uuid, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_prepare_auto_send(jid uuid) RETURNS uuid LANGUAGE plpgsql SET search_path=public AS $$
DECLARE j public.ai_jobs; t public.threads; incoming public.messages; d public.drafts; mid uuid; enabled boolean; BEGIN
SELECT * INTO j FROM public.ai_jobs WHERE id=jid AND state='running'; IF NOT FOUND OR j.incoming_message_id IS NULL THEN RETURN NULL; END IF;
SELECT * INTO t FROM public.threads WHERE id=j.thread_id AND company_id=j.company_id FOR UPDATE;
IF NOT FOUND OR t.channel<>'wa' THEN RETURN NULL; END IF;
SELECT coalesce(t.whatsapp_auto_override,whatsapp_auto_reply) INTO enabled FROM public.companies WHERE id=j.company_id AND active;
IF NOT FOUND OR NOT enabled THEN RETURN NULL; END IF;
SELECT * INTO incoming FROM public.messages WHERE id=j.incoming_message_id AND company_id=j.company_id AND thread_id=j.thread_id AND "from"='kund' AND channel='wa';
IF NOT FOUND OR incoming.provider_message_id IS NULL THEN RETURN NULL; END IF;
IF EXISTS(SELECT 1 FROM public.messages WHERE thread_id=t.id AND "from"='kund' AND created_at>incoming.created_at) THEN RETURN NULL; END IF;
IF EXISTS(SELECT 1 FROM public.messages WHERE thread_id=t.id AND "from"<>'kund' AND (delivery_status='sending' OR (in_reply_to=incoming.provider_message_id AND ("from"='ai' OR delivery_status='sent')) OR (delivery_status='sent' AND created_at>=incoming.created_at))) THEN RETURN NULL; END IF;
SELECT * INTO d FROM public.drafts WHERE thread_id=t.id AND company_id=j.company_id FOR UPDATE;
IF NOT FOUND OR d.channel<>'wa' OR length(trim(d.text))=0 OR d.edited OR (d.needs_review AND jsonb_array_length(d.warnings)>0) THEN RETURN NULL; END IF;
-- Price guard (docs/channels/autoreply-price-guard.sql).
IF public.estim_autoreply_block_reason(t.interpretation,d.text,d.attachments,public.estim_autoreply_price_allowed(t.company_id,'whatsapp',t.id,d.text,d.attachments),public.estim_reply_safety_kind(d)) IS NOT NULL THEN RETURN NULL; END IF;
INSERT INTO public.messages(company_id,thread_id,"from",channel,text,attachments,in_reply_to,delivery_status) VALUES(j.company_id,t.id,'ai','wa',d.text,d.attachments,incoming.provider_message_id,'sending') RETURNING id INTO mid;
RETURN mid; END $$;
REVOKE ALL ON FUNCTION public.estim_prepare_auto_send(uuid) FROM PUBLIC,anon,authenticated; GRANT EXECUTE ON FUNCTION public.estim_prepare_auto_send(uuid) TO service_role;

COMMIT;
