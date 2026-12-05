-- Channel auto-reply timing: WhatsApp waits like email (at most 22 hours) and quiet hours per channel.
-- Runs after docs/channels/channel-autoreply-runtime.sql. Changes only the module's own table and functions:
--   1. company_channel_autoreply: WhatsApp may store wait_minutes (15-1320), new quiet_from/quiet_to (minutes after
--      midnight, Swedish time; both empty = off; 30 minutes to 12 hours).
--   2. estim_save_channel_autoreply: the owner-only save the settings page uses (estim_set_channel_autoreply stays).
--   3. _estim_channel_autoreply_build_snapshot: hands the wait and quiet hours to the worker.
-- No row is changed; with no quiet hours set and no WhatsApp wait, every reply is timed exactly as before.
-- One transaction; safe to run again.
BEGIN;

-- 1. Table -------------------------------------------------------------------------------------------------------
DO $$
DECLARE c record;
BEGIN
  -- The original "WhatsApp has no wait_minutes" check (unnamed in the migration).
  FOR c IN SELECT conname FROM pg_constraint
           WHERE conrelid = 'public.company_channel_autoreply'::regclass AND contype = 'c'
             AND pg_get_constraintdef(oid) ILIKE '%email%wait_minutes IS NULL%' LOOP
    EXECUTE format('ALTER TABLE public.company_channel_autoreply DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE public.company_channel_autoreply DROP CONSTRAINT IF EXISTS company_channel_autoreply_whatsapp_wait;
ALTER TABLE public.company_channel_autoreply ADD CONSTRAINT company_channel_autoreply_whatsapp_wait
  CHECK (channel = 'email' OR wait_minutes IS NULL OR wait_minutes BETWEEN 15 AND 1320);

ALTER TABLE public.company_channel_autoreply ADD COLUMN IF NOT EXISTS quiet_from smallint;
ALTER TABLE public.company_channel_autoreply ADD COLUMN IF NOT EXISTS quiet_to smallint;
ALTER TABLE public.company_channel_autoreply DROP CONSTRAINT IF EXISTS company_channel_autoreply_quiet;
ALTER TABLE public.company_channel_autoreply ADD CONSTRAINT company_channel_autoreply_quiet CHECK (
  (quiet_from IS NULL AND quiet_to IS NULL) OR (
    quiet_from IS NOT NULL AND quiet_to IS NOT NULL AND quiet_from BETWEEN 0 AND 1439 AND quiet_to BETWEEN 0 AND 1439 AND quiet_from <> quiet_to
    AND ((quiet_to - quiet_from + 1440) % 1440) BETWEEN 30 AND 720));

-- 2. Owner-only save ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.estim_save_channel_autoreply(
  p_channel text, p_mode text, p_wait integer, p_quiet_from integer, p_quiet_to integer
) RETURNS public.company_channel_autoreply
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE cid uuid := public.my_company(); r public.company_channel_autoreply;
BEGIN
  IF cid IS NULL OR NOT EXISTS (SELECT 1 FROM public.company_members
      WHERE company_id = cid AND user_id = auth.uid() AND role = 'ägare') THEN
    RAISE EXCEPTION 'not_owner' USING ERRCODE = '42501';
  END IF;
  -- The older WhatsApp lead is cleared: a saved wait replaces it. Range and quiet checks are the table's.
  INSERT INTO public.company_channel_autoreply(company_id, channel, mode, lead_minutes, wait_minutes, quiet_from, quiet_to, updated_by)
  VALUES (cid, p_channel, p_mode, NULL, p_wait, p_quiet_from, p_quiet_to, auth.uid())
  ON CONFLICT (company_id, channel) DO UPDATE
    SET mode = EXCLUDED.mode, lead_minutes = NULL, wait_minutes = EXCLUDED.wait_minutes,
        quiet_from = EXCLUDED.quiet_from, quiet_to = EXCLUDED.quiet_to, updated_by = EXCLUDED.updated_by
  RETURNING * INTO r;
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.estim_save_channel_autoreply(text, text, integer, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_save_channel_autoreply(text, text, integer, integer, integer) TO authenticated;

-- 3. Snapshot for the worker (same as docs/channels/channel-autoreply-runtime.sql) --------------------------------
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

COMMIT;

-- Undo (keeps saved values; the worker then ignores quiet hours and WhatsApp waits):
--   restore _estim_channel_autoreply_build_snapshot from an earlier docs/channels/channel-autoreply-runtime.sql.
