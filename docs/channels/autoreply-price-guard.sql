-- Channel auto-reply price guard: an automatic reply never carries a price unless the owner has allowed light prices,
-- and never goes out while the interpretation is uncertain.
-- Runs after docs/channels/channel-autoreply-runtime.sql and docs/channels/channel-autoreply-timing.sql.
--
-- Before applying, confirm that these three functions are the ones the database has now. If a checksum differs, stop:
-- something changed the function outside the repository, and applying would overwrite it. Line endings are left out
-- of the checksum: the functions in production were applied with CRLF line endings, so md5(p.prosrc) there differs
-- from the repository while the text is the same (checked against production on 9 Dec 2026).
--   SELECT p.proname, md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid IN (
--     'public.estim_prepare_auto_send(uuid)'::regprocedure,
--     'public._estim_channel_autoreply_build_snapshot(uuid,uuid,uuid,uuid)'::regprocedure,
--     'public.estim_channel_autoreply_prepare_send(uuid,uuid,uuid)'::regprocedure);
--   estim_prepare_auto_send                   50bdcd06bdf5d7dee6299f84e370d528
--   _estim_channel_autoreply_build_snapshot   be10f755d044de21984e9ec328c12d50
--   estim_channel_autoreply_prepare_send      d25d81fed75f0fc096a397750ae4680a
--
-- The rule lives in one function, estim_autoreply_block_reason. The confidence is set by interpret-request from fixed
-- rules and stored in threads.interpretation.
--   No confidence, or "låg"                        -> "confidence": the draft stays for a person.
--   A price in the draft, light prices off         -> "price": the draft stays for a person.
--   A price in the draft, light prices on, "medel" -> "price".
--   Otherwise                                      -> null: the reply may be sent automatically.
-- A price is an amount in the text (digits followed by kr, kronor or :-, the same detection as write-reply in
-- supabase/functions/_shared/amounts.ts) or an attached quote ("Offert #..."). Light prices are saved per company and
-- channel; no row means off. A light price is only accepted at "hög": every item is in the price list, no quantity is
-- assumed and there is no high-risk moment.
--
-- The rule is called inside the function that locks the thread, so the decision and the reservation are one step:
--   1. estim_prepare_auto_send, the older WhatsApp auto-send (used when the module is off or its worker is stale).
--   2. _estim_channel_autoreply_build_snapshot, whose draftSafe the enqueue hook and the worker read.
--   3. estim_channel_autoreply_prepare_send, the module's reservation. A job can wait for days and the draft may have
--      been rewritten since, so the rule is checked again there.
-- A blocked draft stays an ordinary draft and no warning is added, so "Skicka" works without editing it. The company
-- gets the usual notice that a draft is ready.
-- Manual sending (estim_prepare_send), write-reply and the prompts are not changed: the AI still writes the price in the
-- draft for the craftsman to read. No edge function is redeployed.
--
-- On from the moment it is applied. Every company starts with light prices off, and nothing changes for a company that
-- has not turned automatic replies on. Undo with docs/channels/autoreply-price-guard-rollback.sql.
-- One transaction; safe to run again.
BEGIN;

-- 1. Light prices per company and channel (new table; no row means off) --------------------------------------
CREATE TABLE IF NOT EXISTS public.company_autoreply_price (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('whatsapp','email')),
  light_prices boolean NOT NULL DEFAULT false,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, channel)
);
REVOKE ALL ON public.company_autoreply_price FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.company_autoreply_price TO authenticated;
GRANT ALL ON public.company_autoreply_price TO service_role;
ALTER TABLE public.company_autoreply_price ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS company_read ON public.company_autoreply_price;
CREATE POLICY company_read ON public.company_autoreply_price
  FOR SELECT TO authenticated USING (company_id = public.my_company());

-- 2. Owner-only save for the settings page (onboarding writes with service_role) ------------------------------
CREATE OR REPLACE FUNCTION public.estim_save_channel_autoreply_price(p_channel text, p_light_prices boolean)
RETURNS public.company_autoreply_price
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE cid uuid := public.my_company(); r public.company_autoreply_price;
BEGIN
  IF cid IS NULL OR NOT EXISTS (SELECT 1 FROM public.company_members
      WHERE company_id = cid AND user_id = auth.uid() AND role = 'ägare') THEN
    RAISE EXCEPTION 'not_owner' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.company_autoreply_price(company_id, channel, light_prices, updated_by)
  VALUES (cid, p_channel, COALESCE(p_light_prices, false), auth.uid())
  ON CONFLICT (company_id, channel) DO UPDATE
    SET light_prices = EXCLUDED.light_prices, updated_by = EXCLUDED.updated_by, updated_at = now()
  RETURNING * INTO r;
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.estim_save_channel_autoreply_price(text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_save_channel_autoreply_price(text, boolean) TO authenticated;

-- 3. The rule ----------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.estim_autoreply_block_reason(
  p_interpretation jsonb, p_draft_text text, p_draft_attachments jsonb, p_light_prices boolean DEFAULT false
) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE
  v_confidence text := nullif(lower(trim(COALESCE(p_interpretation->>'confidence', ''))), '');
  v_price boolean := false;
  v_attachment jsonb;
BEGIN
  IF v_confidence IS NULL OR v_confidence NOT IN ('hög', 'medel') THEN
    RETURN 'confidence';
  END IF;

  IF p_draft_attachments IS NOT NULL AND jsonb_typeof(p_draft_attachments) = 'array' THEN
    FOR v_attachment IN SELECT value FROM jsonb_array_elements(p_draft_attachments) LOOP
      IF jsonb_typeof(v_attachment) = 'string' AND (v_attachment #>> '{}') LIKE 'Offert%' THEN
        v_price := true;
      END IF;
    END LOOP;
  END IF;

  -- "2 378 kr", "1 200:-", "650 kronor". The spaces may be normal, no-break or narrow no-break, as in write-reply.
  IF NOT v_price AND COALESCE(p_draft_text, '') ~*
       '[0-9](?:[[:space:]\u00a0\u202f][0-9]{3})*(?:,[0-9]+)?[[:space:]\u00a0\u202f]*(?:kr\M|kronor|:-)' THEN
    v_price := true;
  END IF;

  IF v_price AND (v_confidence <> 'hög' OR NOT COALESCE(p_light_prices, false)) THEN
    RETURN 'price';
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.estim_autoreply_block_reason(jsonb, text, jsonb, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_autoreply_block_reason(jsonb, text, jsonb, boolean) TO service_role;

-- 4. Snapshot for the worker: draftSafe is false when the rule blocks the draft --------------------------------
-- Same as docs/channels/channel-autoreply-timing.sql. Three lines are added: the variable, the light-price read
-- and the last condition of v_draft_safe.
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
    AND public.estim_autoreply_block_reason(t.interpretation, d.text, d.attachments, v_light_prices) IS NULL;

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

-- 5. The module's reservation: the rule is checked again inside it --------------------------------------------------
-- Same as docs/channels/channel-autoreply-runtime.sql. One block is added, right before the reply is created.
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
       COALESCE((SELECT light_prices FROM public.company_autoreply_price
                 WHERE company_id = j.company_id AND channel = v_channel), false)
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

-- 6. The older WhatsApp auto-send: the rule is checked before the reply is created --------------------------------
-- Same as the applied function, unchanged except for the marked line.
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
IF public.estim_autoreply_block_reason(t.interpretation,d.text,d.attachments,COALESCE((SELECT light_prices FROM public.company_autoreply_price WHERE company_id=t.company_id AND channel='whatsapp'),false)) IS NOT NULL THEN RETURN NULL; END IF;
INSERT INTO public.messages(company_id,thread_id,"from",channel,text,attachments,in_reply_to,delivery_status) VALUES(j.company_id,t.id,'ai','wa',d.text,d.attachments,incoming.provider_message_id,'sending') RETURNING id INTO mid;
RETURN mid; END $$;
REVOKE ALL ON FUNCTION public.estim_prepare_auto_send(uuid) FROM PUBLIC,anon,authenticated; GRANT EXECUTE ON FUNCTION public.estim_prepare_auto_send(uuid) TO service_role;

COMMIT;
