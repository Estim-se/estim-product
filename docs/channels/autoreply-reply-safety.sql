-- Shared automatic-reply policy: the job's confidence and the safety of the reply are judged separately.
-- Runs after docs/channels/autoreply-price-guard.sql. Applies to WhatsApp and e-mail alike; SMS has no automatic
-- replies and gets none here.
--
-- Today "låg" confidence keeps every draft for a person. The confidence describes the job and its price (an item
-- missing from the price list, or a high-risk moment such as el_behorighet), not the reply. After this file a draft
-- on a "låg" job may be sent automatically only when all of these hold:
--   - write-reply verified the reply, in code, as a plain clarification question ('fraga') or a simple
--     acknowledgement ('kvittens') (supabase/functions/_shared/reply-safety.ts). The check does not trust a type the
--     model declares, and a question mark, a short text or a missing price is never enough;
--   - the verification belongs to this exact draft: it is stored with a checksum of the draft's text, attachments
--     and documents, so an edit, a new AI draft or an added attachment voids it;
--   - the draft carries no price (amount or attached Offert), is not edited and is not marked for review.
-- Everything else is as before: no or unknown confidence -> "confidence"; "låg" without a verified reply ->
-- "confidence"; a price needs light prices and "hög". "hög" and "medel" drafts are decided exactly as today.
-- Company and conversation settings, quiet hours, the 24-hour window and the sender check are not touched.
--
-- Before applying, confirm that the four functions are the ones docs/channels/autoreply-price-guard.sql created.
-- If a checksum differs, stop: something changed the function outside the repository.
--   SELECT p.proname, md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid IN (
--     'public.estim_autoreply_block_reason(jsonb,text,jsonb,boolean)'::regprocedure,
--     'public.estim_prepare_auto_send(uuid)'::regprocedure,
--     'public._estim_channel_autoreply_build_snapshot(uuid,uuid,uuid,uuid)'::regprocedure,
--     'public.estim_channel_autoreply_prepare_send(uuid,uuid,uuid)'::regprocedure);
--   estim_autoreply_block_reason              cff91ab8415d98a09d6c4d5f788996fa
--   estim_prepare_auto_send                   59b7c5621ca0ba9d4d90e21661a27416
--   _estim_channel_autoreply_build_snapshot   7ab1baa2873f34556fb05bd6e43f8b75
--   estim_channel_autoreply_prepare_send      2c861d7d4fc90a8ba02630b1a361511b
-- (read from production on 10 Dec 2026; docs/channels/tests/autoreply-reply-safety-sql.test.ts checks that the
-- price-guard file gives the same four values).
--
-- Safe to apply before or after write-reply is deployed: until write-reply records a verification no row exists and
-- every decision is the same as today; an older write-reply only logs that the function is missing.
-- Only a new table is added. Undo with docs/channels/autoreply-reply-safety-rollback.sql (run it before the
-- price-guard rollback). One transaction; safe to run again.
BEGIN;

-- 1. The verification of one draft (new table; server only) ---------------------------------------------------
CREATE TABLE IF NOT EXISTS public.draft_reply_safety (
  draft_id uuid PRIMARY KEY REFERENCES public.drafts(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  thread_id uuid NOT NULL REFERENCES public.threads(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('fraga', 'kvittens')),
  content_md5 text NOT NULL,
  policy_version integer NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT now()
);
-- No policies: a signed-in user can neither read nor write it, so a verification cannot be forged from a browser.
REVOKE ALL ON public.draft_reply_safety FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.draft_reply_safety TO service_role;
ALTER TABLE public.draft_reply_safety ENABLE ROW LEVEL SECURITY;

-- 2. What a verification is bound to -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.estim_reply_safety_digest(p_text text, p_attachments jsonb, p_document_ids jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT md5(COALESCE(p_text, '') || chr(10) || COALESCE(p_attachments, '[]'::jsonb)::text
             || chr(10) || COALESCE(p_document_ids, '[]'::jsonb)::text)
$$;
REVOKE ALL ON FUNCTION public.estim_reply_safety_digest(text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_reply_safety_digest(text, jsonb, jsonb) TO service_role;

-- 3. write-reply records the result for the draft it just saved ----------------------------------------------------
-- Company and thread come from the running AI job, never from the caller. The text must be the saved text, and the
-- draft must be clean (not edited, no review mark, no warnings, nothing attached); otherwise any earlier
-- verification of the draft is removed and nothing is recorded.
CREATE OR REPLACE FUNCTION public.estim_record_reply_safety(
  p_job_id uuid, p_text text, p_kind text, p_policy_version integer
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE j public.ai_jobs; d public.drafts;
BEGIN
  SELECT * INTO j FROM public.ai_jobs WHERE id = p_job_id AND state = 'running';
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO d FROM public.drafts WHERE thread_id = j.thread_id AND company_id = j.company_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF p_kind IS NULL OR p_kind NOT IN ('fraga', 'kvittens') OR p_policy_version IS NULL
     OR d.text IS DISTINCT FROM p_text OR d.edited OR d.needs_review
     OR COALESCE(d.warnings, '[]'::jsonb) <> '[]'::jsonb
     OR COALESCE(d.attachments, '[]'::jsonb) <> '[]'::jsonb
     OR COALESCE(d.document_ids, '[]'::jsonb) <> '[]'::jsonb THEN
    DELETE FROM public.draft_reply_safety WHERE draft_id = d.id;
    RETURN false;
  END IF;

  INSERT INTO public.draft_reply_safety(draft_id, company_id, thread_id, kind, content_md5, policy_version)
  VALUES (d.id, d.company_id, d.thread_id, p_kind,
          public.estim_reply_safety_digest(d.text, d.attachments, d.document_ids), p_policy_version)
  ON CONFLICT (draft_id) DO UPDATE
    SET company_id = EXCLUDED.company_id, thread_id = EXCLUDED.thread_id, kind = EXCLUDED.kind,
        content_md5 = EXCLUDED.content_md5, policy_version = EXCLUDED.policy_version, verified_at = now();
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.estim_record_reply_safety(uuid, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_record_reply_safety(uuid, text, text, integer) TO service_role;

-- 4. The verified kind of a draft as it is now, or NULL ------------------------------------------------------------
-- NULL when there is no verification, when it belongs to another company or thread, or when the draft has changed
-- in any way since it was verified.
CREATE OR REPLACE FUNCTION public.estim_reply_safety_kind(p_draft public.drafts)
RETURNS text LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT s.kind FROM public.draft_reply_safety s
  WHERE s.draft_id = (p_draft).id AND s.company_id = (p_draft).company_id AND s.thread_id = (p_draft).thread_id
    AND NOT COALESCE((p_draft).edited, true) AND NOT COALESCE((p_draft).needs_review, true)
    AND s.content_md5 = public.estim_reply_safety_digest((p_draft).text, (p_draft).attachments, (p_draft).document_ids)
$$;
REVOKE ALL ON FUNCTION public.estim_reply_safety_kind(public.drafts) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_reply_safety_kind(public.drafts) TO service_role;

-- 5. The rule: one new argument and one new branch ("låg") ---------------------------------------------------------
-- Same as docs/channels/autoreply-price-guard.sql except that "låg" is let through to the new branch.
CREATE OR REPLACE FUNCTION public.estim_autoreply_block_reason(
  p_interpretation jsonb, p_draft_text text, p_draft_attachments jsonb, p_light_prices boolean DEFAULT false,
  p_safe_kind text DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE
  v_confidence text := nullif(lower(trim(COALESCE(p_interpretation->>'confidence', ''))), '');
  v_price boolean := false;
  v_attachment jsonb;
BEGIN
  IF v_confidence IS NULL OR v_confidence NOT IN ('hög', 'medel', 'låg') THEN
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

  -- Low job confidence: only a reply verified as a plain question or acknowledgement, and never one with a price.
  IF v_confidence = 'låg' AND (v_price OR p_safe_kind IS NULL OR p_safe_kind NOT IN ('fraga', 'kvittens')) THEN
    RETURN 'confidence';
  END IF;

  IF v_price AND (v_confidence <> 'hög' OR NOT COALESCE(p_light_prices, false)) THEN
    RETURN 'price';
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.estim_autoreply_block_reason(jsonb, text, jsonb, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_autoreply_block_reason(jsonb, text, jsonb, boolean, text) TO service_role;

-- 6. The three functions that reserve an automatic send pass the verified kind -------------------------------------
-- Each is the same as in docs/channels/autoreply-price-guard.sql with one argument added to the rule call.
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
    AND public.estim_autoreply_block_reason(t.interpretation, d.text, d.attachments, v_light_prices, public.estim_reply_safety_kind(d)) IS NULL;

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
       COALESCE((SELECT light_prices FROM public.company_autoreply_price
                 WHERE company_id = j.company_id AND channel = v_channel), false),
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
IF public.estim_autoreply_block_reason(t.interpretation,d.text,d.attachments,COALESCE((SELECT light_prices FROM public.company_autoreply_price WHERE company_id=t.company_id AND channel='whatsapp'),false),public.estim_reply_safety_kind(d)) IS NOT NULL THEN RETURN NULL; END IF;
INSERT INTO public.messages(company_id,thread_id,"from",channel,text,attachments,in_reply_to,delivery_status) VALUES(j.company_id,t.id,'ai','wa',d.text,d.attachments,incoming.provider_message_id,'sending') RETURNING id INTO mid;
RETURN mid; END $$;
REVOKE ALL ON FUNCTION public.estim_prepare_auto_send(uuid) FROM PUBLIC,anon,authenticated; GRANT EXECUTE ON FUNCTION public.estim_prepare_auto_send(uuid) TO service_role;

-- 7. The four-argument rule is no longer called -------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.estim_autoreply_block_reason(jsonb, text, jsonb, boolean);

COMMIT;
