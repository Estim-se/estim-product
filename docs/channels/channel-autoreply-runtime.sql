-- Channel auto-reply runtime SQL (flag CHANNEL_AUTOREPLY lists the channels, e.g. "email"; off by default).
-- Adds only new tables and new functions. Runs as one transaction; safe to run again.
-- It does NOT replace estim_prepare_send: an earlier draft did (old section 7), and that version updated
-- channel_autoreply_jobs as the signed-in user, who has no rights on that table, so every manual send would fail.
-- A manual reply still wins without it: the worker re-reads the thread and cancels when anyone has replied.
-- Section 8 is the activation guard: nothing changes for any channel until the scheduled worker has run.
BEGIN;

-- Builds on docs/channels/channel-autoreply.sql (company_channel_autoreply, channel_autoreply_jobs,
-- estim_set_channel_autoreply) without altering existing tables or breaking flag-off flows.

-- 1. New module tables (all RLS-enabled, new tables only) ----------------------------------------

-- Quiet hours on the module's settings table; the snapshot below reads them. Their checks and the save function are in
-- docs/channels/channel-autoreply-timing.sql.
ALTER TABLE public.company_channel_autoreply ADD COLUMN IF NOT EXISTS quiet_from smallint;
ALTER TABLE public.company_channel_autoreply ADD COLUMN IF NOT EXISTS quiet_to smallint;

-- Active claim leases and send reservations for channel_autoreply_jobs. Server/service_role only.
CREATE TABLE IF NOT EXISTS public.channel_autoreply_leases (
  job_id uuid PRIMARY KEY REFERENCES public.channel_autoreply_jobs(id) ON DELETE CASCADE,
  lease_token uuid NOT NULL UNIQUE,
  lease_expires_at timestamptz NOT NULL,
  reservation_token uuid UNIQUE,
  message_id uuid REFERENCES public.messages(id) ON DELETE SET NULL,
  dispatch_attempted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS channel_autoreply_leases_expires
  ON public.channel_autoreply_leases (lease_expires_at);
CREATE INDEX IF NOT EXISTS channel_autoreply_leases_message
  ON public.channel_autoreply_leases (message_id) WHERE message_id IS NOT NULL;
ALTER TABLE public.channel_autoreply_leases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.channel_autoreply_leases FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.channel_autoreply_leases TO service_role;
DROP TRIGGER IF EXISTS channel_autoreply_leases_touch ON public.channel_autoreply_leases;
CREATE TRIGGER channel_autoreply_leases_touch BEFORE UPDATE ON public.channel_autoreply_leases
  FOR EACH ROW EXECUTE FUNCTION public.estim_touch();

-- Positive/negative/unknown email sender verification proof bound to the exact incoming message.
-- Written only by trusted inbound email intake (service_role). Missing proof always requires approval.
CREATE TABLE IF NOT EXISTS public.channel_autoreply_sender_proof (
  message_id uuid PRIMARY KEY REFERENCES public.messages(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  checked boolean NOT NULL DEFAULT false,
  status text NOT NULL CHECK (status IN ('verified', 'unverified', 'unknown')),
  checked_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS channel_autoreply_sender_proof_company
  ON public.channel_autoreply_sender_proof (company_id, message_id);
ALTER TABLE public.channel_autoreply_sender_proof ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.channel_autoreply_sender_proof FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.channel_autoreply_sender_proof TO service_role;

-- Explicit nullable per-thread auto-reply override (never infers email off from legacy threads.autopilot).
CREATE TABLE IF NOT EXISTS public.channel_autoreply_thread_overrides (
  thread_id uuid PRIMARY KEY REFERENCES public.threads(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  enabled boolean NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS channel_autoreply_thread_overrides_company
  ON public.channel_autoreply_thread_overrides (company_id, thread_id);
ALTER TABLE public.channel_autoreply_thread_overrides ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS company_read ON public.channel_autoreply_thread_overrides;
CREATE POLICY company_read ON public.channel_autoreply_thread_overrides
  FOR SELECT TO authenticated USING (company_id = public.my_company());
REVOKE ALL ON public.channel_autoreply_thread_overrides FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.channel_autoreply_thread_overrides TO authenticated;
GRANT ALL ON public.channel_autoreply_thread_overrides TO service_role;
DROP TRIGGER IF EXISTS channel_autoreply_thread_overrides_touch ON public.channel_autoreply_thread_overrides;
CREATE TRIGGER channel_autoreply_thread_overrides_touch BEFORE UPDATE ON public.channel_autoreply_thread_overrides
  FOR EACH ROW EXECUTE FUNCTION public.estim_touch();

-- 2. Authenticated per-thread override RPC (owner-only when company mode is off) -----------------

CREATE OR REPLACE FUNCTION public.estim_set_thread_autoreply(p_thread_id uuid, p_enabled boolean)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  cid uuid := public.my_company();
  v_role text;
  v_channel text;
  v_mode text;
BEGIN
  IF cid IS NULL OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501';
  END IF;
  SELECT role INTO v_role FROM public.company_members
    WHERE company_id = cid AND user_id = auth.uid();
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501';
  END IF;
  SELECT CASE WHEN channel = 'wa' THEN 'whatsapp' ELSE channel END INTO v_channel
    FROM public.threads WHERE id = p_thread_id AND company_id = cid FOR UPDATE;
  IF v_channel IS NULL OR v_channel NOT IN ('whatsapp', 'email') THEN
    RAISE EXCEPTION 'invalid_thread' USING ERRCODE = '22023';
  END IF;
  SELECT mode INTO v_mode FROM public.company_channel_autoreply
    WHERE company_id = cid AND channel = v_channel;
  v_mode := COALESCE(v_mode, 'off');
  -- Anyone in the company may switch AI off; switching on when company mode is off requires an owner.
  IF p_enabled IS TRUE AND v_mode = 'off' AND v_role <> 'ägare' THEN
    RAISE EXCEPTION 'not_owner' USING ERRCODE = '42501';
  END IF;
  IF p_enabled IS NULL THEN
    DELETE FROM public.channel_autoreply_thread_overrides
      WHERE thread_id = p_thread_id AND company_id = cid;
    RETURN v_mode <> 'off';
  END IF;
  INSERT INTO public.channel_autoreply_thread_overrides(thread_id, company_id, enabled, updated_by)
  VALUES (p_thread_id, cid, p_enabled, auth.uid())
  ON CONFLICT (thread_id) DO UPDATE
    SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by;
  RETURN p_enabled;
END $$;
REVOKE ALL ON FUNCTION public.estim_set_thread_autoreply(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_set_thread_autoreply(uuid, boolean) TO authenticated;

-- 3. Trusted inbound email sender proof helper (service_role only) -------------------------------

CREATE OR REPLACE FUNCTION public.estim_record_email_sender_proof(
  p_company_id uuid, p_message_id uuid, p_checked boolean, p_status text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_status NOT IN ('verified', 'unverified', 'unknown') THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.messages
    WHERE id = p_message_id AND company_id = p_company_id AND "from" = 'kund' AND channel = 'email'
  ) THEN
    RETURN false;
  END IF;
  INSERT INTO public.channel_autoreply_sender_proof(message_id, company_id, checked, status, checked_at)
  VALUES (p_message_id, p_company_id, COALESCE(p_checked, false), p_status, now())
  ON CONFLICT (message_id) DO NOTHING;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.estim_record_email_sender_proof(uuid, uuid, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_record_email_sender_proof(uuid, uuid, boolean, text) TO service_role;

-- 4. Internal snapshot builder helper (service_role only) ----------------------------------------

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
    AND t.pending_sender IS NULL;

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

-- 5. The 13 runtime contract RPCs (all service_role only) ----------------------------------------

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_capabilities()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'version', 1,
    'atomicSend', true,
    'senderVerification', true,
    'threadPermissions', true,
    'documentReservations', true
  );
$$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_capabilities() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_capabilities() TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_source(p_ai_job_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j public.ai_jobs;
BEGIN
  SELECT * INTO j FROM public.ai_jobs
    WHERE id = p_ai_job_id AND state IN ('running', 'done') AND incoming_message_id IS NOT NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN public._estim_channel_autoreply_build_snapshot(j.id, j.company_id, j.thread_id, j.incoming_message_id);
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_source(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_source(uuid) TO service_role;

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

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_snapshot(p_job_id uuid, p_lease uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j public.channel_autoreply_jobs;
BEGIN
  SELECT j0.* INTO j
    FROM public.channel_autoreply_jobs j0
    JOIN public.channel_autoreply_leases l ON l.job_id = j0.id
    WHERE j0.id = p_job_id AND j0.status = 'sending'
      AND l.lease_token = p_lease AND l.lease_expires_at > now();
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_lease' USING ERRCODE = '42501'; END IF;
  RETURN public._estim_channel_autoreply_build_snapshot(j.id, j.company_id, j.thread_id, j.trigger_message_id);
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_snapshot(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_snapshot(uuid, uuid) TO service_role;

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

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_begin_dispatch(
  p_job_id uuid, p_lease uuid, p_reservation uuid
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j public.channel_autoreply_jobs;
  l public.channel_autoreply_leases;
BEGIN
  SELECT * INTO j FROM public.channel_autoreply_jobs WHERE id = p_job_id AND status = 'sending' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  PERFORM 1 FROM public.threads WHERE id = j.thread_id AND company_id = j.company_id FOR UPDATE;

  SELECT * INTO l FROM public.channel_autoreply_leases
    WHERE job_id = p_job_id AND lease_token = p_lease AND reservation_token = p_reservation
      AND lease_expires_at > now() AND dispatch_attempted_at IS NULL FOR UPDATE;
  IF NOT FOUND OR l.message_id IS NULL THEN RETURN false; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.messages
    WHERE id = l.message_id AND company_id = j.company_id AND thread_id = j.thread_id AND delivery_status = 'sending'
  ) THEN RETURN false; END IF;

  UPDATE public.channel_autoreply_leases
    SET dispatch_attempted_at = now(), lease_expires_at = GREATEST(lease_expires_at, now() + interval '2 minutes')
    WHERE job_id = p_job_id AND lease_token = p_lease;

  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_begin_dispatch(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_begin_dispatch(uuid, uuid, uuid) TO service_role;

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

-- 6. Verification helper for email-send when delivering a server-reserved AI reply ---------------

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

-- Rollback:
-- DROP FUNCTION IF EXISTS public.estim_channel_autoreply_verify_email_send(uuid);
-- DROP FUNCTION IF EXISTS public.estim_channel_autoreply_record_delivery(uuid, uuid, uuid, boolean, text, text);
-- DROP FUNCTION IF EXISTS public.estim_channel_autoreply_begin_dispatch(uuid, uuid, uuid);
-- DROP FUNCTION IF EXISTS public.estim_channel_autoreply_abort_send(uuid, uuid, uuid);
-- DROP FUNCTION IF EXISTS public.estim_channel_autoreply_prepare_send(uuid, uuid, uuid);
-- DROP FUNCTION IF EXISTS public.estim_channel_autoreply_finish(uuid, uuid, text, text);
-- DROP FUNCTION IF EXISTS public.estim_channel_autoreply_hold(uuid, uuid, timestamptz);
-- DROP FUNCTION IF EXISTS public.estim_channel_autoreply_snapshot(uuid, uuid);
-- DROP FUNCTION IF EXISTS public.estim_channel_autoreply_claim(uuid);
-- DROP FUNCTION IF EXISTS public.estim_channel_autoreply_due(integer);
-- DROP FUNCTION IF EXISTS public.estim_channel_autoreply_enqueue(uuid, uuid, timestamptz, timestamptz);
-- DROP FUNCTION IF EXISTS public.estim_channel_autoreply_require_approval(uuid, uuid, text);
-- DROP FUNCTION IF EXISTS public.estim_channel_autoreply_source(uuid);
-- DROP FUNCTION IF EXISTS public.estim_channel_autoreply_capabilities();
-- DROP FUNCTION IF EXISTS public._estim_channel_autoreply_build_snapshot(uuid, uuid, uuid, uuid);
-- DROP FUNCTION IF EXISTS public.estim_record_email_sender_proof(uuid, uuid, boolean, text);
-- DROP FUNCTION IF EXISTS public.estim_set_thread_autoreply(uuid, boolean);
-- DROP TABLE IF EXISTS public.channel_autoreply_thread_overrides;
-- DROP TABLE IF EXISTS public.channel_autoreply_sender_proof;
-- DROP TABLE IF EXISTS public.channel_autoreply_leases;


-- 8. Worker heartbeat (activation guard) ----------------------------------------------------------
-- The scheduled worker (pg_cron -> /api/public/channel-autoreply-worker, docs/channels/channel-autoreply-worker-cron.sql)
-- records each run against ready runtime SQL here. A channel listed in CHANNEL_AUTOREPLY is handled by the module only
-- while the worker has run within the last 10 minutes; otherwise today's behaviour stays (existing automatic WhatsApp
-- send and settings, email drafts for approval). Service role only; new objects only.
CREATE TABLE IF NOT EXISTS public.channel_autoreply_worker_heartbeat (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  last_run_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.channel_autoreply_worker_heartbeat ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.channel_autoreply_worker_heartbeat FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.channel_autoreply_worker_heartbeat TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_heartbeat()
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.channel_autoreply_worker_heartbeat (id, last_run_at) VALUES (true, now())
  ON CONFLICT (id) DO UPDATE SET last_run_at = excluded.last_run_at;
$$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_heartbeat() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_heartbeat() TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_worker_live()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT last_run_at > now() - interval '10 minutes'
                   FROM public.channel_autoreply_worker_heartbeat WHERE id), false);
$$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_worker_live() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_worker_live() TO service_role;

COMMIT;
