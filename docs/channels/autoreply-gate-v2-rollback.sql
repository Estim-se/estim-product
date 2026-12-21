-- Undo for docs/channels/autoreply-gate-v2.sql.
-- Puts the thirteen replaced functions back exactly as they were (the bodies whose checksums the proposal's header
-- lists), then removes the triggers, the new functions, the new tables and the three new sender-proof columns. The
-- draft-origin records go with it (that part came with this file). Stored outcomes, reply kinds, person-started marks,
-- notices and every recorded from_address and intake are lost; no draft, message, conversation, job or setting is
-- changed. After it, automatic replies are decided exactly as before the proposal, for e-mail as for WhatsApp.
-- Run it while no e-mail auto-reply is being sent. One transaction; safe to run again.
BEGIN;

-- 0. Enforced guard: stop unless every function is this proposal's version (or today's, when the rollback runs again).
DO $pre$
DECLARE
  r record;
  v_sum text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.estim_record_reply_safety(uuid,text,text,integer)', '2e89b49fee76136a7526c136d1458f22', 'ead7bfdf17e4cf47ccb9259bd281bbe7'),
    ('public._estim_channel_autoreply_build_snapshot(uuid,uuid,uuid,uuid)', '44b86bbdeb12be67e701c04285626ba9', '75bb489b0fa72acb99babf70bd9077ad'),
    ('public.estim_channel_autoreply_prepare_send(uuid,uuid,uuid)', '7247b8e654990e31a8fcc1046e8e4145', 'ecb082f9da662b4f64e9cc75a5699486'),
    ('public.estim_channel_autoreply_enqueue(uuid,uuid,timestamptz,timestamptz)', '99429efb3b5dca3229a727e450aec1e3', '88592b2bcd079474d3907f5d872389f2'),
    ('public.estim_channel_autoreply_due(integer)', '409407b38914a9cc49ed11d0448b34ab', 'bc9333a0a6c8b58ed0c8fcc4d30de04d'),
    ('public.estim_channel_autoreply_claim(uuid)', '4a8669bb740c87d332b6e94af64db292', '37825bd7b1f24039805081f65d5f0ea7'),
    ('public.estim_channel_autoreply_hold(uuid,uuid,timestamptz)', '0d06bafc54d1d5e722f46e872d3948f1', '4b7db5ffce9dbd44083037be3ae600d9'),
    ('public.estim_channel_autoreply_finish(uuid,uuid,text,text)', '33ec71f3b18a81318d0e29eec136ccd9', '259b7ab42448dd3d49e395eaa041c071'),
    ('public.estim_channel_autoreply_record_delivery(uuid,uuid,uuid,boolean,text,text)', '8e6def67de19e1ef74deb33f378b41cf', '42bff613aa2e5f5c0667e41355dcdfd7'),
    ('public.estim_channel_autoreply_verify_email_send(uuid)', 'b3d1ad2e8ff0698a5470cedab7e4fab0', 'ca39256322e878781e01bf2d83c34173'),
    ('public.estim_channel_autoreply_abort_send(uuid,uuid,uuid)', 'de7da2be08c15c7a91c3f87144988858', '1fc1bbd8b36e4a3351df5ea5f010e760'),
    ('public.estim_channel_autoreply_require_approval(uuid,uuid,text)', 'fdc573e0d31cf278b4e0862dc80896eb', '3244f9c7bc9cb08e392857b57ddb35f1'),
    ('public.estim_finish_send(uuid,boolean,text,text)', '8669249921b1bab2f08babcb639f948f', 'ba03a8b058f4099e60ee0cbbb3148f45')
  ) AS f(sig, today_md5, gate_md5) LOOP
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_sum FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig);
    IF v_sum IS NULL OR v_sum NOT IN (r.gate_md5, r.today_md5) THEN
      RAISE EXCEPTION '% differs from docs/channels/autoreply-gate-v2.sql (%); stop and compare before rolling back', r.sig, v_sum;
    END IF;
  END LOOP;
END $pre$;

-- 1. The replaced functions, as they were ------------------------------------------------------------------------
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

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_enqueue(
  p_ai_job_id uuid, p_trigger_message_id uuid, p_due_at timestamptz, p_expires_at timestamptz
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j public.ai_jobs;
  latest_in uuid;
  trig_at timestamptz;
BEGIN
  SELECT * INTO j FROM public.ai_jobs
    WHERE id = p_ai_job_id AND state IN ('running', 'done') AND incoming_message_id = p_trigger_message_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = j.company_id AND active) THEN RETURN false; END IF;

  PERFORM 1 FROM public.threads WHERE id = j.thread_id AND company_id = j.company_id FOR UPDATE;
  SELECT id, created_at INTO latest_in, trig_at FROM public.messages
    WHERE company_id = j.company_id AND thread_id = j.thread_id AND "from" = 'kund'
    ORDER BY created_at DESC, id DESC LIMIT 1;
  IF latest_in IS DISTINCT FROM p_trigger_message_id THEN RETURN false; END IF;

  IF EXISTS (
    SELECT 1 FROM public.messages
    WHERE company_id = j.company_id AND thread_id = j.thread_id AND "from" <> 'kund'
      AND (delivery_status = 'sending' OR (delivery_status = 'sent' AND created_at >= trig_at))
  ) THEN RETURN false; END IF;

  -- Supersede any older pending jobs on this thread.
  UPDATE public.channel_autoreply_jobs
    SET status = 'cancelled', last_error = 'superseded'
    WHERE thread_id = j.thread_id AND company_id = j.company_id
      AND trigger_message_id <> p_trigger_message_id AND status = 'pending';

  INSERT INTO public.channel_autoreply_jobs(company_id, thread_id, trigger_message_id, due_at, expires_at, status)
  VALUES (j.company_id, j.thread_id, p_trigger_message_id, p_due_at, p_expires_at, 'pending')
  ON CONFLICT (thread_id, trigger_message_id) DO NOTHING;

  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_enqueue(uuid, uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_enqueue(uuid, uuid, timestamptz, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_due(p_limit integer DEFAULT 3)
RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH bounded AS (
    SELECT LEAST(5, GREATEST(1, COALESCE(p_limit, 3))) AS lim
  ),
  candidates AS (
    SELECT j.id, j.company_id, j.thread_id, j.trigger_message_id, j.due_at
    FROM public.channel_autoreply_jobs j
    LEFT JOIN public.channel_autoreply_leases l ON l.job_id = j.id
    WHERE j.attempts < 5
      AND (
        (j.status = 'pending' AND j.due_at <= now())
        OR (j.status = 'sending' AND l.job_id IS NOT NULL AND l.lease_expires_at < now() AND l.dispatch_attempted_at IS NULL)
      )
    ORDER BY j.due_at ASC, j.created_at ASC
    LIMIT (SELECT lim FROM bounded)
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', id,
        'companyId', company_id,
        'threadId', thread_id,
        'triggerMessageId', trigger_message_id
      )
      ORDER BY due_at ASC
    ),
    '[]'::jsonb
  )
  FROM candidates;
$$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_due(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_due(integer) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_claim(p_job_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j public.channel_autoreply_jobs;
  l public.channel_autoreply_leases;
  v_lease uuid := gen_random_uuid();
BEGIN
  SELECT * INTO j FROM public.channel_autoreply_jobs WHERE id = p_job_id FOR UPDATE SKIP LOCKED;
  IF NOT FOUND OR j.attempts >= 5 THEN RETURN NULL; END IF;

  IF j.status = 'pending' THEN
    IF j.due_at > now() THEN RETURN NULL; END IF;
  ELSIF j.status = 'sending' THEN
    SELECT * INTO l FROM public.channel_autoreply_leases WHERE job_id = j.id FOR UPDATE;
    IF NOT FOUND OR l.lease_expires_at >= now() OR l.dispatch_attempted_at IS NOT NULL THEN
      RETURN NULL;
    END IF;
    -- Clean up any unattempted reservation from the expired pre-dispatch lease.
    IF l.message_id IS NOT NULL THEN
      UPDATE public.messages SET delivery_status = 'not_sent', delivery_error = 'Lease expired before dispatch'
        WHERE id = l.message_id AND delivery_status = 'sending';
      DELETE FROM public.company_document_deliveries
        WHERE message_id = l.message_id AND state = 'reserved';
    END IF;
  ELSE
    RETURN NULL;
  END IF;

  UPDATE public.channel_autoreply_jobs
    SET status = 'sending', attempts = attempts + 1
    WHERE id = j.id;

  INSERT INTO public.channel_autoreply_leases(job_id, lease_token, lease_expires_at, reservation_token, message_id, dispatch_attempted_at)
  VALUES (j.id, v_lease, now() + interval '2 minutes', NULL, NULL, NULL)
  ON CONFLICT (job_id) DO UPDATE
    SET lease_token = EXCLUDED.lease_token,
        lease_expires_at = EXCLUDED.lease_expires_at,
        reservation_token = NULL,
        message_id = NULL,
        dispatch_attempted_at = NULL;

  RETURN jsonb_build_object(
    'job', jsonb_build_object(
      'id', j.id,
      'companyId', j.company_id,
      'threadId', j.thread_id,
      'triggerMessageId', j.trigger_message_id
    ),
    'lease', v_lease
  );
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_claim(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_claim(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_hold(p_job_id uuid, p_lease uuid, p_due_at timestamptz)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM 1 FROM public.channel_autoreply_leases
    WHERE job_id = p_job_id AND lease_token = p_lease AND dispatch_attempted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_lease' USING ERRCODE = '42501'; END IF;

  UPDATE public.channel_autoreply_jobs
    SET status = 'pending', due_at = p_due_at
    WHERE id = p_job_id AND status = 'sending';
  DELETE FROM public.channel_autoreply_leases WHERE job_id = p_job_id AND lease_token = p_lease;
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_hold(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_hold(uuid, uuid, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_finish(
  p_job_id uuid, p_lease uuid, p_status text, p_reason text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j public.channel_autoreply_jobs;
BEGIN
  IF p_status NOT IN ('sent', 'cancelled', 'failed') THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.channel_autoreply_leases
    WHERE job_id = p_job_id AND lease_token = p_lease FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_lease' USING ERRCODE = '42501'; END IF;

  UPDATE public.channel_autoreply_jobs
    SET status = p_status, last_error = left(p_reason, 300)
    WHERE id = p_job_id
    RETURNING * INTO j;

  IF j.id IS NOT NULL AND p_reason LIKE 'approval:%' THEN
    UPDATE public.drafts SET needs_review = true
      WHERE thread_id = j.thread_id AND company_id = j.company_id;
  END IF;

  DELETE FROM public.channel_autoreply_leases WHERE job_id = p_job_id AND lease_token = p_lease;
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_finish(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_finish(uuid, uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_record_delivery(
  p_job_id uuid, p_lease uuid, p_reservation uuid, p_delivered boolean, p_provider_id text, p_error text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j public.channel_autoreply_jobs;
  l public.channel_autoreply_leases;
BEGIN
  SELECT * INTO j FROM public.channel_autoreply_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'job_missing' USING ERRCODE = '22023'; END IF;

  SELECT * INTO l FROM public.channel_autoreply_leases
    WHERE job_id = p_job_id AND lease_token = p_lease
      AND reservation_token = p_reservation AND dispatch_attempted_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND OR l.message_id IS NULL THEN RAISE EXCEPTION 'invalid_reservation' USING ERRCODE = '42501'; END IF;

  PERFORM public.estim_finish_send(l.message_id, p_delivered, p_error, p_provider_id);

  -- Finalise any email library document reservations that were not already updated by WhatsApp delivery.
  UPDATE public.company_document_deliveries
    SET state = CASE WHEN p_delivered THEN 'sent' ELSE 'unknown' END,
        provider_message_id = COALESCE(provider_message_id, p_provider_id)
    WHERE message_id = l.message_id AND state IN ('reserved', 'attempted');

  UPDATE public.channel_autoreply_jobs
    SET status = CASE WHEN p_delivered THEN 'sent' ELSE 'failed' END,
        last_error = left(p_error, 300)
    WHERE id = p_job_id;

  DELETE FROM public.channel_autoreply_leases WHERE job_id = p_job_id AND lease_token = p_lease;
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_record_delivery(uuid, uuid, uuid, boolean, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_record_delivery(uuid, uuid, uuid, boolean, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_verify_email_send(p_message_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.channel_autoreply_leases l
    JOIN public.channel_autoreply_jobs j ON j.id = l.job_id
    JOIN public.messages m ON m.id = l.message_id
    JOIN public.channel_autoreply_sender_proof p
      ON p.message_id = j.trigger_message_id AND p.company_id = j.company_id
    WHERE l.message_id = p_message_id
      AND l.reservation_token IS NOT NULL
      AND l.dispatch_attempted_at IS NOT NULL
      AND j.status = 'sending'
      AND m."from" = 'ai'
      AND m.channel = 'email'
      AND m.delivery_status = 'sending'
      AND m.company_id = j.company_id
      AND m.thread_id = j.thread_id
      AND p.checked = true
      AND p.status = 'verified'
  );
$$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_verify_email_send(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_verify_email_send(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_abort_send(
  p_job_id uuid, p_lease uuid, p_reservation uuid
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l public.channel_autoreply_leases;
BEGIN
  SELECT * INTO l FROM public.channel_autoreply_leases
    WHERE job_id = p_job_id AND lease_token = p_lease
      AND reservation_token = p_reservation AND dispatch_attempted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_reservation' USING ERRCODE = '42501'; END IF;

  IF l.message_id IS NOT NULL THEN
    UPDATE public.messages SET delivery_status = 'not_sent', delivery_error = 'Avbrutet innan utskick'
      WHERE id = l.message_id AND delivery_status = 'sending';
    DELETE FROM public.company_document_deliveries
      WHERE message_id = l.message_id AND state = 'reserved';
  END IF;

  UPDATE public.channel_autoreply_jobs SET status = 'cancelled', last_error = 'aborted'
    WHERE id = p_job_id;
  DELETE FROM public.channel_autoreply_leases WHERE job_id = p_job_id AND lease_token = p_lease;
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_abort_send(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_abort_send(uuid, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_require_approval(
  p_ai_job_id uuid, p_trigger_message_id uuid, p_reason text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j public.ai_jobs;
  latest_in uuid;
  v_warning text;
BEGIN
  SELECT * INTO j FROM public.ai_jobs
    WHERE id = p_ai_job_id AND incoming_message_id = p_trigger_message_id;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM 1 FROM public.threads WHERE id = j.thread_id AND company_id = j.company_id FOR UPDATE;
  SELECT id INTO latest_in FROM public.messages
    WHERE company_id = j.company_id AND thread_id = j.thread_id AND "from" = 'kund'
    ORDER BY created_at DESC, id DESC LIMIT 1;
  IF latest_in IS DISTINCT FROM p_trigger_message_id THEN RETURN; END IF;

  v_warning := CASE
    WHEN p_reason = 'unverified-sender' THEN 'Overifierad avsändare: godkänn svaret manuellt innan det skickas.'
    ELSE 'Utkastet kräver ditt godkännande innan det skickas.'
  END;

  UPDATE public.drafts
    SET needs_review = true,
        warnings = CASE
          WHEN COALESCE(warnings, '[]'::jsonb) @> to_jsonb(ARRAY[v_warning]) THEN warnings
          ELSE COALESCE(warnings, '[]'::jsonb) || to_jsonb(ARRAY[v_warning])
        END
    WHERE thread_id = j.thread_id AND company_id = j.company_id;

  UPDATE public.channel_autoreply_jobs
    SET status = 'cancelled', last_error = left('approval:' || COALESCE(p_reason, 'required'), 300)
    WHERE thread_id = j.thread_id AND trigger_message_id = p_trigger_message_id AND status = 'pending';
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_require_approval(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_require_approval(uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_finish_send(mid uuid,delivered boolean,failure text DEFAULT NULL,provider_id text DEFAULT NULL) RETURNS void LANGUAGE plpgsql SET search_path=public AS $$
DECLARE m public.messages; BEGIN
SELECT * INTO m FROM public.messages WHERE id=mid AND delivery_status='sending' FOR UPDATE; IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
IF m.channel='wa' AND delivered AND nullif(trim(provider_id),'') IS NULL THEN RAISE EXCEPTION 'Provider acknowledgement required'; END IF;
UPDATE public.messages SET delivery_status=CASE WHEN delivered THEN 'sent' ELSE 'not_sent' END,delivery_error=failure,provider_message_id=provider_id WHERE id=mid;
IF delivered THEN
UPDATE public.threads SET status='skickad',read=true,last_message_at=now() WHERE id=m.thread_id AND company_id=m.company_id AND (m."from"<>'ai' OR NOT EXISTS(SELECT 1 FROM public.messages n WHERE n.thread_id=m.thread_id AND n."from"='kund' AND n.created_at>m.created_at));
DELETE FROM public.drafts WHERE thread_id=m.thread_id AND company_id=m.company_id AND text=m.text AND attachments=m.attachments;
IF m."from"='ai' THEN INSERT INTO public.audit_log(company_id,event,"after") VALUES(m.company_id,'Skickat automatiskt',jsonb_build_object('thread_id',m.thread_id,'message_id',m.id,'by','ai')); END IF;
ELSIF m."from"='ai' OR m.channel IS DISTINCT FROM 'wa' THEN
UPDATE public.threads SET status='svar' WHERE id=m.thread_id AND company_id=m.company_id AND status<>'analys';
END IF; END $$;
REVOKE ALL ON FUNCTION public.estim_finish_send(uuid,boolean,text,text) FROM PUBLIC,anon,authenticated; GRANT EXECUTE ON FUNCTION public.estim_finish_send(uuid,boolean,text,text) TO service_role;

-- 2. Triggers ---------------------------------------------------------------------------------------------------------
DROP TRIGGER IF EXISTS case_choice_autoreply_cancel ON public.case_choices;
DROP TRIGGER IF EXISTS case_link_autoreply_cancel ON public.case_message_links;
DROP TRIGGER IF EXISTS message_autoreply_cancel_move ON public.messages;
DROP TRIGGER IF EXISTS message_autoreply_cancel_insert ON public.messages;
DROP TRIGGER IF EXISTS draft_autoreply_person_cancel ON public.drafts;
DROP TRIGGER IF EXISTS draft_origin_other ON public.drafts;
DROP TRIGGER IF EXISTS draft_origin_server ON public.drafts;
DROP TRIGGER IF EXISTS thread_interpretation_other ON public.threads;
DROP TRIGGER IF EXISTS thread_interpretation_server ON public.threads;
DROP TRIGGER IF EXISTS ai_job_origin_track ON public.ai_jobs;

-- 3. New functions ----------------------------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.estim_autoreply_keeps_status(uuid);
DROP FUNCTION IF EXISTS public.estim_channel_autoreply_verified_recipient(uuid);
DROP FUNCTION IF EXISTS public._estim_autoreply_hold_at_source(uuid, uuid, uuid, uuid, text);
DROP FUNCTION IF EXISTS public._estim_autoreply_cancel_now(uuid, uuid, text);
DROP FUNCTION IF EXISTS public._estim_autoreply_draft_warning(uuid, uuid, text, boolean);
DROP FUNCTION IF EXISTS public.estim_channel_autoreply_outcome_noticed(uuid);
DROP FUNCTION IF EXISTS public._estim_autoreply_released(text, text);
DROP FUNCTION IF EXISTS public._estim_autoreply_email_delivered(uuid, boolean, text);
DROP FUNCTION IF EXISTS public._estim_autoreply_email_finish(uuid, uuid, text, text);
DROP FUNCTION IF EXISTS public._estim_autoreply_email_reserved(public.channel_autoreply_jobs, uuid, public.drafts);
DROP FUNCTION IF EXISTS public._estim_autoreply_email_prepare(public.channel_autoreply_jobs, public.threads, public.messages);
DROP FUNCTION IF EXISTS public._estim_channel_autoreply_sweep_email();
DROP FUNCTION IF EXISTS public.estim_autoreply_case_cancel();
DROP FUNCTION IF EXISTS public.estim_autoreply_message_cancel();
DROP FUNCTION IF EXISTS public.estim_autoreply_draft_person_cancel();
DROP FUNCTION IF EXISTS public.estim_channel_autoreply_cancel_thread_server(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.estim_channel_autoreply_cancel_thread(uuid, text);
DROP FUNCTION IF EXISTS public._estim_autoreply_cancel(uuid, uuid, text, boolean);
DROP FUNCTION IF EXISTS public._estim_autoreply_release(uuid);
DROP FUNCTION IF EXISTS public._estim_autoreply_outcome(uuid, text, text);
DROP FUNCTION IF EXISTS public.estim_autoreply_email_gate(public.threads, public.drafts, public.messages);
DROP FUNCTION IF EXISTS public._estim_autoreply_names_fixed_total(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.estim_autoreply_has_amount(text);
DROP FUNCTION IF EXISTS public._estim_autoreply_email_waits(uuid, uuid);
DROP FUNCTION IF EXISTS public.estim_autoreply_replied_since(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.estim_autoreply_latest_customer(uuid, uuid);
DROP FUNCTION IF EXISTS public._estim_autoreply_is_email(uuid, uuid);
DROP FUNCTION IF EXISTS public.estim_autoreply_conversation(uuid, uuid);
DROP FUNCTION IF EXISTS public.estim_ai_job_mark_person_started(uuid);
DROP FUNCTION IF EXISTS public.estim_draft_origin_ok(public.drafts, jsonb, uuid);
DROP FUNCTION IF EXISTS public._estim_draft_origin_seal(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.estim_draft_origin_track();
DROP FUNCTION IF EXISTS public.estim_thread_interpretation_track();
DROP FUNCTION IF EXISTS public.estim_ai_job_origin_track();
DROP FUNCTION IF EXISTS public.estim_draft_origin_digest(text, text, jsonb, jsonb, jsonb, boolean);
DROP FUNCTION IF EXISTS public.estim_record_email_sender_proof_v2(uuid, uuid, boolean, text, text, text, boolean);

-- 4. New tables and columns -------------------------------------------------------------------------------------------
DROP TABLE IF EXISTS public.draft_ai_origin;
DROP TABLE IF EXISTS public.thread_ai_interpretation;
DROP TABLE IF EXISTS public.ai_job_origin;
DROP TABLE IF EXISTS public.draft_notices;
DROP TABLE IF EXISTS public.ai_job_person_started;
DROP TABLE IF EXISTS public.channel_autoreply_messages;
DROP TABLE IF EXISTS public.channel_autoreply_outcomes;
ALTER TABLE public.channel_autoreply_sender_proof DROP COLUMN IF EXISTS auto_submitted;
ALTER TABLE public.channel_autoreply_sender_proof DROP COLUMN IF EXISTS intake;
ALTER TABLE public.channel_autoreply_sender_proof DROP COLUMN IF EXISTS from_address;

COMMIT;
