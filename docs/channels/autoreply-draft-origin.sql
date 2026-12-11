-- Draft origin: an automatic reply is sent only when the customer's own AI job wrote exactly this draft.
-- Runs after docs/channels/autoreply-reply-safety.sql. WhatsApp and e-mail alike; SMS has no automatic replies.
--
-- Why: every company member may edit drafts (that stays), so the fields the automatic gates read are writable from
-- a browser: drafts.needs_review, warnings, edited, text, attachments, document_ids, channel, and the confidence in
-- threads.interpretation. Clearing a review mark, swapping the text or raising the confidence made a held draft
-- eligible for automatic sending. The gates now also ask for a record that only the server can write:
--   - a draft record (draft_ai_origin) with a checksum of the draft as the server wrote it. It becomes valid only
--     when the AI job of a customer message that arrived through a channel saves the draft and confirms it
--     (estim_record_reply_safety, which write-reply already calls for every job, so no code is deployed);
--   - the confidence the server saved with that draft. A later change of the confidence holds the draft;
--   - any change of the draft by a signed-in user removes the record, and nothing but a new AI draft of a customer
--     message brings it back: not a server update of warnings, not a draft a person asks the AI to rewrite, not
--     putting the old content back.
-- "The server" is a write made as service_role. A signed-in user's write, and any write inside a function a
-- signed-in user calls, is not.
-- Nothing is refused: every member keeps editing, rewriting, approving and sending by hand exactly as today
-- (estim_prepare_send is not touched). The record only decides whether a reply may go out without a person.
-- Settings, quiet hours, the price guard, the reply-safety check, the sender check and the 24-hour window are as
-- before; this file adds one condition to each of the three functions that reserve an automatic send.
--
-- Before applying, confirm that the four functions are the ones docs/channels/autoreply-reply-safety.sql created.
-- If a checksum differs, stop: something changed the function outside the repository.
--   SELECT p.proname, md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid IN (
--     'public.estim_record_reply_safety(uuid,text,text,integer)'::regprocedure,
--     'public.estim_prepare_auto_send(uuid)'::regprocedure,
--     'public._estim_channel_autoreply_build_snapshot(uuid,uuid,uuid,uuid)'::regprocedure,
--     'public.estim_channel_autoreply_prepare_send(uuid,uuid,uuid)'::regprocedure);
--   estim_record_reply_safety                 2e89b49fee76136a7526c136d1458f22
--   estim_prepare_auto_send                   4518717678bf4cc746f90182bc6525e8
--   _estim_channel_autoreply_build_snapshot   17c481a3bbda686458a0f6f20123bc67
--   estim_channel_autoreply_prepare_send      56f4d58159fe9339879d449a5b596e33
-- (read from production on 11 Dec 2026; docs/channels/tests/autoreply-draft-origin-sql.test.ts checks that the
-- reply-safety file gives the same four values).
--
-- Apply while no automatic reply is waiting (channel_autoreply_jobs pending or sending) and no AI job is running:
-- a draft written before this file has no record, so it stays a draft for a person. The next customer message gets
-- a record in the normal way.
-- Only new tables are added. Undo with docs/channels/autoreply-draft-origin-rollback.sql. One transaction; safe to
-- run again.
BEGIN;

-- 1. Three server-only tables -------------------------------------------------------------------------------------
-- No policies and no grants to signed-in users: a record can be neither read nor written from a browser. The
-- service role may read them; only the functions in this file write them.

-- 1a. AI jobs the server created for a customer message that arrived through a channel.
CREATE TABLE IF NOT EXISTS public.ai_job_origin (
  job_id uuid PRIMARY KEY REFERENCES public.ai_jobs(id) ON DELETE CASCADE,
  company_id uuid NOT NULL,
  thread_id uuid NOT NULL,
  incoming_message_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
-- 1b. The interpretation as the server last saved it on a conversation.
CREATE TABLE IF NOT EXISTS public.thread_ai_interpretation (
  thread_id uuid PRIMARY KEY REFERENCES public.threads(id) ON DELETE CASCADE,
  company_id uuid NOT NULL,
  interpretation_md5 text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
-- 1c. The draft as the server wrote it, and whether a customer's AI job confirmed it.
--     carried: a signed-in user set the attachments or documents, and no AI draft has replaced them since.
CREATE TABLE IF NOT EXISTS public.draft_ai_origin (
  draft_id uuid PRIMARY KEY REFERENCES public.drafts(id) ON DELETE CASCADE,
  company_id uuid NOT NULL,
  thread_id uuid NOT NULL,
  carried boolean NOT NULL DEFAULT false,
  content_md5 text,
  sealed_job_id uuid,
  sealed_message_id uuid,
  confidence text,
  sealed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.ai_job_origin, public.thread_ai_interpretation, public.draft_ai_origin FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ai_job_origin, public.thread_ai_interpretation, public.draft_ai_origin TO service_role;
ALTER TABLE public.ai_job_origin ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.thread_ai_interpretation ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.draft_ai_origin ENABLE ROW LEVEL SECURITY;

-- 2. What a draft record is bound to ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.estim_draft_origin_digest(
  p_text text, p_channel text, p_attachments jsonb, p_document_ids jsonb, p_warnings jsonb, p_needs_review boolean
) RETURNS text LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT md5(jsonb_build_array(COALESCE(p_text, ''), COALESCE(p_channel, ''), COALESCE(p_attachments, '[]'::jsonb),
                               COALESCE(p_document_ids, '[]'::jsonb), COALESCE(p_warnings, '[]'::jsonb),
                               COALESCE(p_needs_review, true))::text)
$$;
REVOKE ALL ON FUNCTION public.estim_draft_origin_digest(text, text, jsonb, jsonb, jsonb, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_draft_origin_digest(text, text, jsonb, jsonb, jsonb, boolean) TO service_role;

-- 3. AI jobs: remember the ones the server created for a real customer message --------------------------------------
-- The trigger runs only for a service_role insert (estim_receive and estim_receive_email from the webhooks). A job a
-- signed-in user causes (moving a message to a new conversation) is not recorded, and neither is a request a person
-- typed in, whose message has no provider id.
CREATE OR REPLACE FUNCTION public.estim_ai_job_origin_track() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.incoming_message_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.messages m
       WHERE m.id = NEW.incoming_message_id AND m.company_id = NEW.company_id AND m.thread_id = NEW.thread_id
         AND m."from" = 'kund' AND m.provider_message_id IS NOT NULL) THEN
    INSERT INTO public.ai_job_origin(job_id, company_id, thread_id, incoming_message_id)
    VALUES (NEW.id, NEW.company_id, NEW.thread_id, NEW.incoming_message_id)
    ON CONFLICT (job_id) DO NOTHING;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.estim_ai_job_origin_track() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS ai_job_origin_track ON public.ai_jobs;
CREATE TRIGGER ai_job_origin_track AFTER INSERT ON public.ai_jobs
  FOR EACH ROW WHEN (current_user = 'service_role') EXECUTE FUNCTION public.estim_ai_job_origin_track();

-- 4. Interpretation: remember what the server saved; a signed-in user's change removes it ----------------------------
CREATE OR REPLACE FUNCTION public.estim_thread_interpretation_track() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.interpretation IS NOT DISTINCT FROM OLD.interpretation
     AND NEW.company_id IS NOT DISTINCT FROM OLD.company_id THEN
    RETURN NULL;
  END IF;
  IF TG_ARGV[0] = 'server' AND NEW.interpretation IS NOT NULL THEN
    INSERT INTO public.thread_ai_interpretation(thread_id, company_id, interpretation_md5)
    VALUES (NEW.id, NEW.company_id, md5(NEW.interpretation::text))
    ON CONFLICT (thread_id) DO UPDATE
      SET company_id = EXCLUDED.company_id, interpretation_md5 = EXCLUDED.interpretation_md5, recorded_at = now();
  ELSE
    DELETE FROM public.thread_ai_interpretation WHERE thread_id = NEW.id;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.estim_thread_interpretation_track() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS thread_interpretation_server ON public.threads;
DROP TRIGGER IF EXISTS thread_interpretation_other ON public.threads;
CREATE TRIGGER thread_interpretation_server AFTER INSERT OR UPDATE OF interpretation, company_id ON public.threads
  FOR EACH ROW WHEN (current_user = 'service_role') EXECUTE FUNCTION public.estim_thread_interpretation_track('server');
CREATE TRIGGER thread_interpretation_other AFTER INSERT OR UPDATE OF interpretation, company_id ON public.threads
  FOR EACH ROW WHEN (current_user <> 'service_role') EXECUTE FUNCTION public.estim_thread_interpretation_track('other');

-- 5. Drafts: follow every change ------------------------------------------------------------------------------------
-- Never refuses a write. A change by anyone but the server empties the record. A server change that is a new AI
-- draft (new text, not edited) stores the checksum, still unconfirmed; any other server change empties the record,
-- so an unrelated server update can never make a changed draft valid again.
CREATE OR REPLACE FUNCTION public.estim_draft_origin_track() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_server boolean := TG_ARGV[0] = 'server';
  v_att boolean;
  v_doc boolean;
  v_carried boolean;
  v_md5 text := NULL;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.draft_ai_origin(draft_id, company_id, thread_id, carried)
    VALUES (NEW.id, NEW.company_id, NEW.thread_id, NOT v_server)
    ON CONFLICT (draft_id) DO UPDATE
      SET company_id = EXCLUDED.company_id, thread_id = EXCLUDED.thread_id, carried = EXCLUDED.carried,
          content_md5 = NULL, sealed_job_id = NULL, sealed_message_id = NULL, confidence = NULL, sealed_at = NULL,
          updated_at = now();
    RETURN NULL;
  END IF;

  IF ROW(NEW.company_id, NEW.thread_id, NEW.text, NEW.channel, NEW.attachments, NEW.document_ids, NEW.warnings, NEW.needs_review, NEW.edited)
     IS NOT DISTINCT FROM
     ROW(OLD.company_id, OLD.thread_id, OLD.text, OLD.channel, OLD.attachments, OLD.document_ids, OLD.warnings, OLD.needs_review, OLD.edited) THEN
    RETURN NULL;
  END IF;

  v_att := NEW.attachments IS DISTINCT FROM OLD.attachments;
  v_doc := NEW.document_ids IS DISTINCT FROM OLD.document_ids;
  SELECT carried INTO v_carried FROM public.draft_ai_origin WHERE draft_id = NEW.id FOR UPDATE;
  -- A draft without a record is treated as changed by a person.
  IF NOT FOUND THEN v_carried := true; END IF;

  IF NOT v_server THEN
    v_carried := v_carried OR v_att OR v_doc;
  ELSIF NOT COALESCE(NEW.edited, true) AND length(trim(COALESCE(NEW.text, ''))) > 0 AND NEW.text IS DISTINCT FROM OLD.text THEN
    -- A new AI draft. Attachments and documents a person set count as replaced only when this write changed them
    -- or they are empty; otherwise the draft stays for a person.
    v_carried := v_carried AND NOT (
      (v_att OR COALESCE(NEW.attachments, '[]'::jsonb) = '[]'::jsonb)
      AND (v_doc OR COALESCE(NEW.document_ids, '[]'::jsonb) = '[]'::jsonb));
    IF NOT v_carried THEN
      v_md5 := public.estim_draft_origin_digest(NEW.text, NEW.channel, NEW.attachments, NEW.document_ids, NEW.warnings, NEW.needs_review);
    END IF;
  END IF;

  INSERT INTO public.draft_ai_origin(draft_id, company_id, thread_id, carried, content_md5)
  VALUES (NEW.id, NEW.company_id, NEW.thread_id, v_carried, v_md5)
  ON CONFLICT (draft_id) DO UPDATE
    SET company_id = EXCLUDED.company_id, thread_id = EXCLUDED.thread_id, carried = EXCLUDED.carried,
        content_md5 = EXCLUDED.content_md5, sealed_job_id = NULL, sealed_message_id = NULL, confidence = NULL,
        sealed_at = NULL, updated_at = now();
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.estim_draft_origin_track() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS draft_origin_server ON public.drafts;
DROP TRIGGER IF EXISTS draft_origin_other ON public.drafts;
CREATE TRIGGER draft_origin_server AFTER INSERT OR UPDATE ON public.drafts
  FOR EACH ROW WHEN (current_user = 'service_role') EXECUTE FUNCTION public.estim_draft_origin_track('server');
CREATE TRIGGER draft_origin_other AFTER INSERT OR UPDATE ON public.drafts
  FOR EACH ROW WHEN (current_user <> 'service_role') EXECUTE FUNCTION public.estim_draft_origin_track('other');

-- 6. Confirming a draft: only inside estim_record_reply_safety, for a running job the server created ----------------
-- All of these must hold, otherwise any earlier confirmation of the draft is removed:
--   - the job is one of those in ai_job_origin, still bound to the same conversation and customer message;
--   - the draft is unedited, has the text write-reply saved, and its record still carries the checksum of exactly
--     this draft (a change by a person between the save and this call has emptied it);
--   - the interpretation on the conversation is the one the server saved, and it has a confidence.
-- No role may call it; the owner's function in section 8 does.
CREATE OR REPLACE FUNCTION public._estim_draft_origin_seal(p_job_id uuid, p_draft_id uuid, p_text text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j public.ai_jobs;
  d public.drafts;
  t public.threads;
  v_confidence text;
BEGIN
  SELECT * INTO j FROM public.ai_jobs WHERE id = p_job_id AND state = 'running';
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO d FROM public.drafts WHERE id = p_draft_id AND thread_id = j.thread_id AND company_id = j.company_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO t FROM public.threads WHERE id = j.thread_id AND company_id = j.company_id;
  IF FOUND THEN
    v_confidence := nullif(lower(trim(COALESCE(t.interpretation->>'confidence', ''))), '');
    IF v_confidence IS NOT NULL
       AND NOT COALESCE(d.edited, true) AND d.text IS NOT DISTINCT FROM p_text AND length(trim(COALESCE(d.text, ''))) > 0
       AND j.incoming_message_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.ai_job_origin o
                   WHERE o.job_id = j.id AND o.company_id = j.company_id AND o.thread_id = j.thread_id
                     AND o.incoming_message_id = j.incoming_message_id)
       AND EXISTS (SELECT 1 FROM public.thread_ai_interpretation i
                   WHERE i.thread_id = t.id AND i.company_id = t.company_id
                     AND i.interpretation_md5 = md5(t.interpretation::text)) THEN
      UPDATE public.draft_ai_origin
        SET sealed_job_id = j.id, sealed_message_id = j.incoming_message_id, confidence = v_confidence,
            sealed_at = now(), updated_at = now()
        WHERE draft_id = d.id AND company_id = d.company_id AND thread_id = d.thread_id AND NOT carried
          AND content_md5 = public.estim_draft_origin_digest(d.text, d.channel, d.attachments, d.document_ids, d.warnings, d.needs_review);
      IF FOUND THEN RETURN true; END IF;
    END IF;
  END IF;
  UPDATE public.draft_ai_origin
    SET sealed_job_id = NULL, sealed_message_id = NULL, confidence = NULL, sealed_at = NULL, updated_at = now()
    WHERE draft_id = d.id;
  RETURN false;
END $$;
REVOKE ALL ON FUNCTION public._estim_draft_origin_seal(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- 7. The question the three gates ask ----------------------------------------------------------------------------
-- True only when the draft has a confirmed record for this customer message, the draft is still exactly what the
-- server wrote, and the confidence on the conversation is still the one saved with it.
CREATE OR REPLACE FUNCTION public.estim_draft_origin_ok(p_draft public.drafts, p_interpretation jsonb, p_message_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_message_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.draft_ai_origin o
    WHERE o.draft_id = (p_draft).id AND o.company_id = (p_draft).company_id AND o.thread_id = (p_draft).thread_id
      AND o.sealed_at IS NOT NULL AND NOT o.carried AND o.sealed_message_id = p_message_id
      AND NOT COALESCE((p_draft).edited, true)
      AND o.content_md5 = public.estim_draft_origin_digest((p_draft).text, (p_draft).channel, (p_draft).attachments,
                                                           (p_draft).document_ids, (p_draft).warnings, (p_draft).needs_review)
      AND o.confidence = nullif(lower(trim(COALESCE(p_interpretation->>'confidence', ''))), ''))
$$;
REVOKE ALL ON FUNCTION public.estim_draft_origin_ok(public.drafts, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_draft_origin_ok(public.drafts, jsonb, uuid) TO service_role;

-- 8. The four existing functions, each with one addition ------------------------------------------------------------
-- Each is the same as in docs/channels/autoreply-reply-safety.sql except for the lines marked "Draft origin".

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
  -- Draft origin (docs/channels/autoreply-draft-origin.sql): mark this draft as the one the customer's AI job wrote.
  PERFORM public._estim_draft_origin_seal(j.id, d.id, p_text);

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
    -- Draft origin (docs/channels/autoreply-draft-origin.sql): the customer's AI job wrote this exact draft.
    AND public.estim_draft_origin_ok(d, t.interpretation, p_trigger_message_id)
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

  -- Draft origin (docs/channels/autoreply-draft-origin.sql): the customer's AI job wrote this exact draft.
  IF NOT public.estim_draft_origin_ok(d, t.interpretation, p_trigger_message_id) THEN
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
-- Draft origin (docs/channels/autoreply-draft-origin.sql): the customer's AI job wrote this exact draft.
IF NOT public.estim_draft_origin_ok(d,t.interpretation,j.incoming_message_id) THEN RETURN NULL; END IF;
-- Price guard (docs/channels/autoreply-price-guard.sql).
IF public.estim_autoreply_block_reason(t.interpretation,d.text,d.attachments,COALESCE((SELECT light_prices FROM public.company_autoreply_price WHERE company_id=t.company_id AND channel='whatsapp'),false),public.estim_reply_safety_kind(d)) IS NOT NULL THEN RETURN NULL; END IF;
INSERT INTO public.messages(company_id,thread_id,"from",channel,text,attachments,in_reply_to,delivery_status) VALUES(j.company_id,t.id,'ai','wa',d.text,d.attachments,incoming.provider_message_id,'sending') RETURNING id INTO mid;
RETURN mid; END $$;
REVOKE ALL ON FUNCTION public.estim_prepare_auto_send(uuid) FROM PUBLIC,anon,authenticated; GRANT EXECUTE ON FUNCTION public.estim_prepare_auto_send(uuid) TO service_role;

-- 9. Drafts that exist now get an empty record ----------------------------------------------------------------------
-- Unconfirmed, so they stay drafts for a person until the next AI draft of a customer message.
INSERT INTO public.draft_ai_origin(draft_id, company_id, thread_id)
SELECT id, company_id, thread_id FROM public.drafts
ON CONFLICT (draft_id) DO NOTHING;

COMMIT;
