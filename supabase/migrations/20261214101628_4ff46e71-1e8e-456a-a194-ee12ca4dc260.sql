-- Cases: one conversation, several jobs kept apart (step 8 of "Autosvar: underlag före pris", phase 2 of the cases
-- plan). PROPOSED, not applied. New objects only: no existing table, function, trigger or policy is changed, and
-- nothing calls these objects until the app and the Edge functions read the flag CASES (steps 9-11), so applying this
-- changes nothing for WhatsApp, email or anything else. Rollback: docs/channels/thread-cases-rollback.sql.
-- Proven on real PostgreSQL (PGlite) by docs/channels/tests/thread-cases-sql.test.ts.
--
-- A case is a thread. thread_cases says how threads hang together:
--   huvud        an ordinary job (no row means the same);
--   tillagg      an add-on to a won job (parent_thread_id): its own quote, the approved quote is never touched;
--   uppfoljning  a new job about a completed one (related_thread_id).
-- A won case can be completed by a person ("Avslutad"); it never receives a message again and cannot be reopened.
--
-- Deviation from the plan, to be decided before steps 9-11: the plan proposed add-on numbers like "1002-T1" from an
-- estim_case_addon_number function. estim_quote and estim_job_quote number quotes with max(nr::bigint), so one such
-- number would make every later quote in that company fail. That would mean changing those existing functions, so
-- it is left out: an add-on gets the next ordinary number, and the app shows "Tillägg till #1002" from
-- parent_thread_id. Nothing here stops a "-T1" number later if the numbering functions are changed with approval.

CREATE TABLE IF NOT EXISTS public.thread_cases (
  thread_id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  kind text NOT NULL DEFAULT 'huvud' CHECK (kind IN ('huvud', 'tillagg', 'uppfoljning')),
  parent_thread_id uuid,
  related_thread_id uuid,
  completed_at timestamptz,
  completed_by uuid,
  routed_by text NOT NULL DEFAULT 'rule' CHECK (routed_by IN ('rule', 'ai', 'person')),
  routing_confidence numeric CHECK (routing_confidence IS NULL OR routing_confidence BETWEEN 0 AND 1),
  borrowed_facts jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(borrowed_facts) = 'array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Every thread a row names belongs to the row's company (threads is unique on (company_id, id)).
  FOREIGN KEY (company_id, thread_id) REFERENCES public.threads(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, parent_thread_id) REFERENCES public.threads(company_id, id) ON DELETE SET NULL (parent_thread_id),
  FOREIGN KEY (company_id, related_thread_id) REFERENCES public.threads(company_id, id) ON DELETE SET NULL (related_thread_id),
  CHECK (parent_thread_id IS DISTINCT FROM thread_id AND related_thread_id IS DISTINCT FROM thread_id),
  CHECK (kind = 'tillagg' OR parent_thread_id IS NULL),
  CHECK (kind = 'uppfoljning' OR related_thread_id IS NULL),
  CHECK ((completed_at IS NULL) = (completed_by IS NULL))
);
CREATE INDEX IF NOT EXISTS thread_cases_company_idx ON public.thread_cases(company_id);
CREATE INDEX IF NOT EXISTS thread_cases_parent_idx ON public.thread_cases(parent_thread_id) WHERE parent_thread_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS thread_cases_related_idx ON public.thread_cases(related_thread_id) WHERE related_thread_id IS NOT NULL;

-- Read within the company; written only through the functions below.
ALTER TABLE public.thread_cases ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS thread_cases_company_read ON public.thread_cases;
CREATE POLICY thread_cases_company_read ON public.thread_cases FOR SELECT TO authenticated USING (company_id = public.my_company());
REVOKE ALL ON public.thread_cases FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.thread_cases TO authenticated;
GRANT ALL ON public.thread_cases TO service_role;

-- Server only: records how a thread was routed. kind 'tillagg' needs a won, not completed target (the parent);
-- 'uppfoljning' needs a target in the same company (the earlier job); 'huvud' takes no target. A completed case is
-- never re-routed.
CREATE OR REPLACE FUNCTION public.estim_case_route(cid uuid, tid uuid, target uuid, case_kind text, routed text, confidence numeric DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE target_status text; target_done timestamptz;
BEGIN
  IF current_user NOT IN ('postgres', 'service_role') THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF case_kind NOT IN ('huvud', 'tillagg', 'uppfoljning') OR routed NOT IN ('rule', 'ai', 'person')
    OR (confidence IS NOT NULL AND (confidence < 0 OR confidence > 1))
    OR (case_kind = 'huvud') <> (target IS NULL) OR target = tid THEN RAISE EXCEPTION 'Invalid case'; END IF;
  PERFORM 1 FROM public.threads WHERE id = tid AND company_id = cid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF EXISTS (SELECT 1 FROM public.thread_cases WHERE thread_id = tid AND completed_at IS NOT NULL) THEN RAISE EXCEPTION 'Case completed'; END IF;
  IF target IS NOT NULL THEN
    SELECT t.status, c.completed_at INTO target_status, target_done
    FROM public.threads t LEFT JOIN public.thread_cases c ON c.thread_id = t.id
    WHERE t.id = target AND t.company_id = cid;
    IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
    IF case_kind = 'tillagg' AND (target_status <> 'vunnen' OR target_done IS NOT NULL) THEN RAISE EXCEPTION 'Parent not open and won'; END IF;
  END IF;
  INSERT INTO public.thread_cases(thread_id, company_id, kind, parent_thread_id, related_thread_id, routed_by, routing_confidence)
  VALUES (tid, cid, case_kind, CASE WHEN case_kind = 'tillagg' THEN target END, CASE WHEN case_kind = 'uppfoljning' THEN target END, routed, confidence)
  ON CONFLICT (thread_id) DO UPDATE SET kind = excluded.kind, parent_thread_id = excluded.parent_thread_id,
    related_thread_id = excluded.related_thread_id, routed_by = excluded.routed_by, routing_confidence = excluded.routing_confidence, updated_at = now();
  RETURN jsonb_build_object('thread_id', tid, 'kind', case_kind);
END $function$;
REVOKE ALL ON FUNCTION public.estim_case_route(uuid, uuid, uuid, text, text, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_case_route(uuid, uuid, uuid, text, text, numeric) TO service_role;

-- Server only: stores a customer message in a chosen, existing thread of any channel (the thread's own channel).
-- A new case is still created by the existing receive functions (estim_receive, estim_receive_email) and linked
-- with estim_case_route, so customer matching is not copied here.
--   mode 'join'         an open thread (not won): as the receive functions do, status becomes 'analys';
--   mode 'keep_status'  a won thread: the message is added, the thread is marked unread and the AI job queued,
--                       and the status stays 'vunnen'.
-- A completed case never receives. Same duplicate check, company lock and draft reset as the receive functions.
-- Note for step 9: interpret-request sets status 'analys' when it starts; it must leave a won case alone first.
CREATE OR REPLACE FUNCTION public.estim_case_receive(cid uuid, payload jsonb, target_thread uuid, mode text)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE t public.threads; jid uuid; stamp timestamptz := coalesce((payload->>'sent_at')::timestamptz, now());
  pid text := nullif(payload->>'provider_message_id', '');
BEGIN
  IF current_user NOT IN ('postgres', 'service_role') THEN RAISE EXCEPTION 'Not allowed'; END IF;
  PERFORM 1 FROM public.companies WHERE id = cid AND active FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Inactive company'; END IF;
  IF mode NOT IN ('join', 'keep_status') OR length(trim(coalesce(payload->>'text', ''))) = 0 OR length(payload->>'text') > 30000 THEN
    RAISE EXCEPTION 'Invalid message';
  END IF;
  SELECT * INTO t FROM public.threads WHERE id = target_thread AND company_id = cid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF coalesce(payload->>'channel', t.channel) <> t.channel THEN RAISE EXCEPTION 'Invalid message'; END IF;
  IF pid IS NOT NULL AND EXISTS (SELECT 1 FROM public.messages WHERE company_id = cid AND channel = t.channel AND provider_message_id = pid) THEN
    RETURN jsonb_build_object('duplicate', true);
  END IF;
  IF EXISTS (SELECT 1 FROM public.thread_cases WHERE thread_id = t.id AND completed_at IS NOT NULL) THEN RAISE EXCEPTION 'Case completed'; END IF;
  IF t.status = 'stangd' OR (mode = 'join' AND t.status = 'vunnen') OR (mode = 'keep_status' AND t.status <> 'vunnen') THEN
    RAISE EXCEPTION 'Wrong mode for thread';
  END IF;
  INSERT INTO public.messages(company_id, thread_id, "from", channel, text, provider_message_id, rfc_message_id, in_reply_to, sent_at, email_subject)
  VALUES (cid, t.id, 'kund', t.channel, payload->>'text', pid, nullif(payload->>'rfc_message_id', ''), nullif(payload->>'in_reply_to', ''), stamp,
    nullif(payload->>'email_subject', ''));
  UPDATE public.threads SET status = CASE WHEN mode = 'join' THEN 'analys' ELSE status END, read = false,
    last_message_at = greatest(last_message_at, stamp),
    last_customer_wa_at = CASE WHEN t.channel = 'wa' THEN greatest(last_customer_wa_at, stamp) ELSE last_customer_wa_at END
  WHERE id = t.id;
  INSERT INTO public.drafts(company_id, thread_id, channel, text, needs_review)
  VALUES (cid, t.id, CASE WHEN t.channel = 'form' THEN 'email' WHEN t.channel = 'samtal' THEN 'sms' ELSE t.channel END, '', true)
  ON CONFLICT (thread_id) DO UPDATE SET text = '', needs_review = true, edited = false;
  INSERT INTO public.ai_jobs(company_id, thread_id, interpret) VALUES (cid, t.id, false) RETURNING id INTO jid;
  RETURN jsonb_build_object('id', t.id, 'job_id', jid, 'duplicate', false);
END $function$;
REVOKE ALL ON FUNCTION public.estim_case_receive(uuid, jsonb, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_case_receive(uuid, jsonb, uuid, text) TO service_role;

-- A signed-in member marks a won case "Avslutad". Refused unless the thread is the member's company's and won;
-- marking it again changes nothing. There is no undo.
CREATE OR REPLACE FUNCTION public.estim_case_complete(tid uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE cid uuid := public.my_company(); actor uuid := auth.uid(); st text; done timestamptz;
BEGIN
  IF cid IS NULL OR actor IS NULL THEN RAISE EXCEPTION 'Not allowed'; END IF;
  SELECT status INTO st FROM public.threads WHERE id = tid AND company_id = cid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF st <> 'vunnen' THEN RAISE EXCEPTION 'Not won'; END IF;
  SELECT completed_at INTO done FROM public.thread_cases WHERE thread_id = tid;
  IF done IS NOT NULL THEN RETURN jsonb_build_object('thread_id', tid, 'completed_at', done, 'already', true); END IF;
  INSERT INTO public.thread_cases(thread_id, company_id, completed_at, completed_by, routed_by)
  VALUES (tid, cid, now(), actor, 'person')
  ON CONFLICT (thread_id) DO UPDATE SET completed_at = now(), completed_by = actor, updated_at = now()
  RETURNING completed_at INTO done;
  INSERT INTO public.audit_log(company_id, user_id, event, "after") VALUES (cid, actor, 'Ärende avslutat', jsonb_build_object('thread_id', tid));
  RETURN jsonb_build_object('thread_id', tid, 'completed_at', done, 'already', false);
END $function$;
REVOKE ALL ON FUNCTION public.estim_case_complete(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_case_complete(uuid) TO authenticated, service_role;
