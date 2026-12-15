-- Cases (#362), addition to docs/channels/case-conversations.sql: two server functions the routing needs. PROPOSED,
-- not applied; apply after case-conversations.sql. New objects only: no existing table, function, trigger or policy is
-- changed. Rollback: docs/channels/case-receive-new-rollback.sql. Proven on PGlite by
-- docs/channels/tests/case-receive-new-sql.test.ts.
--
--   estim_case_receive_new  stores a customer message as a NEW case in the conversation of an existing case (anchor):
--                           same customer and channel as the anchor. Email can already do this through
--                           estim_receive_email's new_thread mode; WhatsApp's estim_receive always joins the open
--                           thread, so without this a second job in a WhatsApp chat could not become its own case.
--                           The same checks and writes as estim_case_receive (company lock, duplicate check, draft
--                           reset, AI job), plus the conversation row, in one transaction.
--   estim_case_queue_job    queues the AI job for a case a message was linked to (estim_case_link_message). The job
--                           is bound to the linked message itself, which is stored in another case, in the same
--                           transaction as the insert, so no worker can claim it in between. The automatic send
--                           paths only accept a customer message of the job's own thread, so such a job can never
--                           send an old draft of that case automatically.
-- One transaction; safe to run again.
BEGIN;

CREATE OR REPLACE FUNCTION public.estim_case_receive_new(cid uuid, payload jsonb, anchor uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE a public.threads; tid uuid; jid uuid; stamp timestamptz := coalesce((payload->>'sent_at')::timestamptz, now());
  pid text := nullif(payload->>'provider_message_id', '');
BEGIN
  IF current_user NOT IN ('postgres', 'service_role') THEN RAISE EXCEPTION 'Not allowed'; END IF;
  PERFORM 1 FROM public.companies WHERE id = cid AND active FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Inactive company'; END IF;
  IF length(trim(coalesce(payload->>'text', ''))) = 0 OR length(payload->>'text') > 30000 THEN RAISE EXCEPTION 'Invalid message'; END IF;
  SELECT * INTO a FROM public.threads WHERE id = anchor AND company_id = cid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF coalesce(payload->>'channel', a.channel) <> a.channel THEN RAISE EXCEPTION 'Invalid message'; END IF;
  IF pid IS NOT NULL AND EXISTS (SELECT 1 FROM public.messages WHERE company_id = cid AND channel = a.channel AND provider_message_id = pid) THEN
    RETURN jsonb_build_object('duplicate', true);
  END IF;
  INSERT INTO public.threads(company_id, customer_id, job, place, channel, status, read)
  VALUES (cid, a.customer_id, coalesce(nullif(payload->>'job', ''), 'Ny förfrågan'), payload->>'place', a.channel, 'analys', false)
  RETURNING id INTO tid;
  INSERT INTO public.messages(company_id, thread_id, "from", channel, text, provider_message_id, rfc_message_id, in_reply_to, sent_at, email_subject)
  VALUES (cid, tid, 'kund', a.channel, payload->>'text', pid, nullif(payload->>'rfc_message_id', ''), nullif(payload->>'in_reply_to', ''), stamp,
    nullif(payload->>'email_subject', ''));
  UPDATE public.threads SET last_message_at = stamp,
    last_customer_wa_at = CASE WHEN a.channel = 'wa' THEN stamp ELSE last_customer_wa_at END
  WHERE id = tid;
  -- The new case answers on the same channel as the anchor's draft (the receive functions chose it).
  INSERT INTO public.drafts(company_id, thread_id, channel, text, needs_review)
  VALUES (cid, tid, coalesce((SELECT d.channel FROM public.drafts d WHERE d.thread_id = a.id), a.channel), '', true);
  INSERT INTO public.ai_jobs(company_id, thread_id, interpret) VALUES (cid, tid, true) RETURNING id INTO jid;
  PERFORM public.estim_case_conversation_put(cid, tid, a.id);
  RETURN jsonb_build_object('id', tid, 'job_id', jid, 'duplicate', false);
END $function$;
REVOKE ALL ON FUNCTION public.estim_case_receive_new(uuid, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_case_receive_new(uuid, jsonb, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_case_queue_job(cid uuid, tid uuid, mid uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE jid uuid;
BEGIN
  IF current_user NOT IN ('postgres', 'service_role') THEN RAISE EXCEPTION 'Not allowed'; END IF;
  PERFORM 1 FROM public.threads WHERE id = tid AND company_id = cid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.case_message_links WHERE message_id = mid AND thread_id = tid AND company_id = cid) THEN
    RAISE EXCEPTION 'Not linked';
  END IF;
  IF EXISTS (SELECT 1 FROM public.thread_cases WHERE thread_id = tid AND completed_at IS NOT NULL) THEN RAISE EXCEPTION 'Case completed'; END IF;
  INSERT INTO public.ai_jobs(company_id, thread_id, interpret, incoming_message_id) VALUES (cid, tid, true, mid) RETURNING id INTO jid;
  -- An insert trigger may point the job at the thread's own latest customer message; bind it to the linked one again,
  -- as estim_split_thread does for its new job.
  UPDATE public.ai_jobs SET incoming_message_id = mid WHERE id = jid AND company_id = cid;
  UPDATE public.threads SET read = false WHERE id = tid AND company_id = cid;
  RETURN jsonb_build_object('thread_id', tid, 'job_id', jid);
END $function$;
REVOKE ALL ON FUNCTION public.estim_case_queue_job(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_case_queue_job(uuid, uuid, uuid) TO service_role;

COMMIT;
