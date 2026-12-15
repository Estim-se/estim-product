-- Cases: one conversation, the jobs in it are separate cases (step 1 of #362, "samma mejltråd = samma konversation").
-- PROPOSED, not applied. Builds on docs/channels/thread-cases.sql (applied). Channel-independent: a conversation is
-- one customer on one channel (in email one mail thread, in WhatsApp the chat); nothing here names a channel.
--
-- A case is still a thread with its own quote, draft and AI context; nothing in threads, messages, quotes, drafts,
-- sending or the tender engine changes shape. What is added:
--   case_conversations  which cases belong to the same conversation. The key is the first case's thread id; it is a
--                       plain group key, not a foreign key, so the group survives when that thread is merged away;
--   case_message_links  a customer message stored in one case that also concerns another case of the same
--                       conversation, with the customer's own words for that case (evidence);
--   case_choices        a new job written after a quote was sent but not answered: the craftsman chooses to put it in
--                       the same quote (merged into the parent), keep it as its own case, or ask the customer.
-- Corrections work on one message at a time, because the jobs of a conversation are interleaved: a message is moved
-- to another case, linked to one more case, or becomes a new case on its own. Nothing moves "this message and
-- everything after it" (today's split, which stays as it is for conversations without cases).
-- Nothing reads or writes these objects until the app and the Edge functions do so behind the flag CASES, so applying
-- this changes nothing for WhatsApp, email or anything else. New objects only: no existing table, function, trigger or
-- policy is changed, and no existing function is called. Rollback: docs/channels/case-conversations-rollback.sql.
-- Proven on real PostgreSQL (PGlite) by docs/channels/tests/case-conversations-sql.test.ts.
-- One transaction; safe to run again.
BEGIN;

-- 1. Conversations -------------------------------------------------------------------------------------------------
-- One row per case that belongs to a conversation. No row means a conversation of its own (today's behaviour).
CREATE TABLE IF NOT EXISTS public.case_conversations (
  thread_id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, thread_id) REFERENCES public.threads(company_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS case_conversations_group_idx ON public.case_conversations(company_id, conversation_id);

-- 2. Messages that concern more than one case ------------------------------------------------------------------------
-- The message itself stays in the case it was stored in. A link says it also concerns thread_id, and evidence holds
-- the customer's words for that case: each entry is a verbatim part of the message (checked here and in code).
-- linked_by 'person' (a member's correction) may carry no evidence.
CREATE TABLE IF NOT EXISTS public.case_message_links (
  message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  thread_id uuid NOT NULL,
  company_id uuid NOT NULL,
  evidence text[] NOT NULL DEFAULT '{}',
  linked_by text NOT NULL CHECK (linked_by IN ('rule', 'ai', 'person')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, thread_id),
  FOREIGN KEY (company_id, thread_id) REFERENCES public.threads(company_id, id) ON DELETE CASCADE,
  CHECK (cardinality(evidence) <= 10),
  CHECK (linked_by = 'person' OR cardinality(evidence) >= 1)
);
CREATE INDEX IF NOT EXISTS case_message_links_thread_idx ON public.case_message_links(thread_id);

-- 3. The craftsman's choice for a new job after a sent, unanswered quote ---------------------------------------------
-- 'vantar' until a member chooses; 'fraga' (ask the customer) may later become 'eget'; 'eget' is final. 'samma'
-- merges the case into its parent, so its row goes with the thread and the choice is kept in the audit log.
CREATE TABLE IF NOT EXISTS public.case_choices (
  thread_id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  parent_thread_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'vantar' CHECK (state IN ('vantar', 'fraga', 'eget')),
  chosen_by uuid,
  chosen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, thread_id) REFERENCES public.threads(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, parent_thread_id) REFERENCES public.threads(company_id, id) ON DELETE CASCADE,
  CHECK (parent_thread_id <> thread_id),
  CHECK ((state = 'vantar') = (chosen_at IS NULL) AND (chosen_at IS NULL) = (chosen_by IS NULL))
);
CREATE INDEX IF NOT EXISTS case_choices_parent_idx ON public.case_choices(parent_thread_id);

-- Read within the company; written only through the functions below. Grants come before the policies.
REVOKE ALL ON public.case_conversations, public.case_message_links, public.case_choices FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.case_conversations, public.case_message_links, public.case_choices TO authenticated;
GRANT ALL ON public.case_conversations, public.case_message_links, public.case_choices TO service_role;
ALTER TABLE public.case_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.case_message_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.case_choices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS case_conversations_company_read ON public.case_conversations;
DROP POLICY IF EXISTS case_message_links_company_read ON public.case_message_links;
DROP POLICY IF EXISTS case_choices_company_read ON public.case_choices;
CREATE POLICY case_conversations_company_read ON public.case_conversations FOR SELECT TO authenticated USING (company_id = public.my_company());
CREATE POLICY case_message_links_company_read ON public.case_message_links FOR SELECT TO authenticated USING (company_id = public.my_company());
CREATE POLICY case_choices_company_read ON public.case_choices FOR SELECT TO authenticated USING (company_id = public.my_company());

-- Internal: the conversation key of a thread (its row, else the thread itself).
CREATE OR REPLACE FUNCTION public.estim_case_conversation_of(tid uuid)
RETURNS uuid LANGUAGE sql STABLE SET search_path TO 'public' AS $function$
  SELECT coalesce((SELECT conversation_id FROM public.case_conversations WHERE thread_id = tid), tid)
$function$;
REVOKE ALL ON FUNCTION public.estim_case_conversation_of(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_case_conversation_of(uuid) TO service_role;

-- Internal: puts tid in anchor's conversation. Both threads are the company's, on the same channel and for the same
-- customer; the caller has locked them. Returns the conversation key.
CREATE OR REPLACE FUNCTION public.estim_case_conversation_put(cid uuid, tid uuid, anchor uuid)
RETURNS uuid LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE conv uuid; n int; channels int; customers int;
BEGIN
  IF cid IS NULL OR tid IS NULL OR anchor IS NULL OR tid = anchor THEN RAISE EXCEPTION 'Invalid case'; END IF;
  SELECT count(*), count(DISTINCT channel), count(DISTINCT customer_id) INTO n, channels, customers
  FROM public.threads WHERE id IN (tid, anchor) AND company_id = cid;
  IF n <> 2 THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF channels <> 1 OR customers <> 1 THEN RAISE EXCEPTION 'Different conversation'; END IF;
  conv := public.estim_case_conversation_of(anchor);
  INSERT INTO public.case_conversations(thread_id, company_id, conversation_id) VALUES (anchor, cid, conv)
  ON CONFLICT (thread_id) DO NOTHING;
  INSERT INTO public.case_conversations(thread_id, company_id, conversation_id) VALUES (tid, cid, conv)
  ON CONFLICT (thread_id) DO UPDATE SET conversation_id = excluded.conversation_id, updated_at = now();
  RETURN conv;
END $function$;
REVOKE ALL ON FUNCTION public.estim_case_conversation_put(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_case_conversation_put(uuid, uuid, uuid) TO service_role;

-- Server only: a new case joins the conversation of the case the customer wrote in (anchor).
CREATE OR REPLACE FUNCTION public.estim_case_conversation_join(cid uuid, tid uuid, anchor uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE conv uuid;
BEGIN
  IF current_user NOT IN ('postgres', 'service_role') THEN RAISE EXCEPTION 'Not allowed'; END IF;
  PERFORM 1 FROM public.threads WHERE id IN (tid, anchor) AND company_id = cid ORDER BY id FOR UPDATE;
  conv := public.estim_case_conversation_put(cid, tid, anchor);
  RETURN jsonb_build_object('thread_id', tid, 'conversation_id', conv);
END $function$;
REVOKE ALL ON FUNCTION public.estim_case_conversation_join(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_case_conversation_join(uuid, uuid, uuid) TO service_role;

-- Internal: may message m be linked to case tid? Same company, a customer message, another case of the same
-- conversation, and that case is not completed.
CREATE OR REPLACE FUNCTION public.estim_case_link_check(cid uuid, m public.messages, tid uuid)
RETURNS void LANGUAGE plpgsql SET search_path TO 'public' AS $function$
BEGIN
  IF m.id IS NULL OR m.company_id <> cid OR m."from" <> 'kund' THEN RAISE EXCEPTION 'Not allowed'; END IF;
  PERFORM 1 FROM public.threads WHERE id = tid AND company_id = cid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF tid = m.thread_id THEN RAISE EXCEPTION 'Invalid link'; END IF;
  IF public.estim_case_conversation_of(tid) <> public.estim_case_conversation_of(m.thread_id) THEN
    RAISE EXCEPTION 'Not same conversation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.thread_cases WHERE thread_id = tid AND completed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Case completed';
  END IF;
END $function$;
REVOKE ALL ON FUNCTION public.estim_case_link_check(uuid, public.messages, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_case_link_check(uuid, public.messages, uuid) TO service_role;

-- Server only: the routing found that a stored customer message also concerns another case of its conversation.
-- Every evidence entry must be a verbatim, non-empty part of the message (at most 10, 500 characters each).
CREATE OR REPLACE FUNCTION public.estim_case_link_message(cid uuid, mid uuid, tid uuid, evidence text[], linked text DEFAULT 'ai')
RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE m public.messages; e text;
BEGIN
  IF current_user NOT IN ('postgres', 'service_role') THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF linked NOT IN ('rule', 'ai') OR evidence IS NULL OR cardinality(evidence) NOT BETWEEN 1 AND 10 THEN
    RAISE EXCEPTION 'Invalid evidence';
  END IF;
  SELECT * INTO m FROM public.messages WHERE id = mid AND company_id = cid;
  PERFORM public.estim_case_link_check(cid, m, tid);
  FOREACH e IN ARRAY evidence LOOP
    IF e IS NULL OR length(trim(e)) = 0 OR length(e) > 500 OR strpos(m.text, e) = 0 THEN RAISE EXCEPTION 'Invalid evidence'; END IF;
  END LOOP;
  INSERT INTO public.case_message_links(message_id, thread_id, company_id, evidence, linked_by)
  VALUES (mid, tid, cid, evidence, linked)
  ON CONFLICT (message_id, thread_id) DO UPDATE SET evidence = excluded.evidence, linked_by = excluded.linked_by;
  RETURN jsonb_build_object('message_id', mid, 'thread_id', tid);
END $function$;
REVOKE ALL ON FUNCTION public.estim_case_link_message(uuid, uuid, uuid, text[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_case_link_message(uuid, uuid, uuid, text[], text) TO service_role;

-- A signed-in member says a customer message does (on) or does not (off) concern another case of its conversation.
CREATE OR REPLACE FUNCTION public.estim_case_person_link(mid uuid, tid uuid, link_on boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE cid uuid := public.my_company(); actor uuid := auth.uid(); m public.messages;
BEGIN
  IF cid IS NULL OR actor IS NULL OR link_on IS NULL THEN RAISE EXCEPTION 'Not allowed'; END IF;
  SELECT * INTO m FROM public.messages WHERE id = mid AND company_id = cid;
  IF link_on THEN
    PERFORM public.estim_case_link_check(cid, m, tid);
    INSERT INTO public.case_message_links(message_id, thread_id, company_id, evidence, linked_by)
    VALUES (mid, tid, cid, '{}', 'person')
    ON CONFLICT (message_id, thread_id) DO UPDATE SET linked_by = 'person';
  ELSE
    IF m.id IS NULL THEN RAISE EXCEPTION 'Not allowed'; END IF;
    DELETE FROM public.case_message_links WHERE message_id = mid AND thread_id = tid AND company_id = cid;
  END IF;
  INSERT INTO public.audit_log(company_id, user_id, event, "after")
  VALUES (cid, actor, CASE WHEN link_on THEN 'Meddelande kopplat till ärende' ELSE 'Meddelande bortkopplat från ärende' END,
    jsonb_build_object('thread_id', tid, 'message_id', mid));
  RETURN jsonb_build_object('message_id', mid, 'thread_id', tid, 'linked', link_on);
END $function$;
REVOKE ALL ON FUNCTION public.estim_case_person_link(uuid, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_case_person_link(uuid, uuid, boolean) TO authenticated, service_role;

-- A signed-in member moves a customer message to another case of the same conversation (a wrong routing). Refused
-- while the AI works on or a message is being sent in either case, as today's split does. The message's jobs
-- follow it; drafts are left alone, and the app starts the AI for both cases afterwards.
CREATE OR REPLACE FUNCTION public.estim_case_move_message(mid uuid, target uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE cid uuid := public.my_company(); actor uuid := auth.uid(); m public.messages; src uuid;
BEGIN
  IF cid IS NULL OR actor IS NULL THEN RAISE EXCEPTION 'Not allowed'; END IF;
  SELECT * INTO m FROM public.messages WHERE id = mid AND company_id = cid;
  PERFORM public.estim_case_link_check(cid, m, target);
  src := m.thread_id;
  PERFORM 1 FROM public.threads WHERE id IN (src, target) AND company_id = cid ORDER BY id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.ai_jobs WHERE company_id = cid AND thread_id IN (src, target) AND state IN ('queued', 'running')) THEN
    RAISE EXCEPTION 'AI busy';
  END IF;
  IF EXISTS (SELECT 1 FROM public.messages WHERE company_id = cid AND thread_id IN (src, target) AND delivery_status = 'sending') THEN
    RAISE EXCEPTION 'Busy';
  END IF;
  UPDATE public.messages SET thread_id = target WHERE id = mid AND company_id = cid;
  UPDATE public.ai_jobs SET thread_id = target WHERE company_id = cid AND thread_id = src AND incoming_message_id = mid;
  DELETE FROM public.case_message_links WHERE message_id = mid AND thread_id = target;
  UPDATE public.threads t SET last_message_at = coalesce((SELECT max(x.sent_at) FROM public.messages x WHERE x.company_id = cid AND x.thread_id = t.id), t.last_message_at)
  WHERE t.id IN (src, target) AND t.company_id = cid;
  UPDATE public.threads SET read = false WHERE id = target AND company_id = cid;
  INSERT INTO public.audit_log(company_id, user_id, event, "after")
  VALUES (cid, actor, 'Meddelande flyttat till annat ärende', jsonb_build_object('thread_id', target, 'from_thread_id', src, 'message_id', mid));
  RETURN jsonb_build_object('message_id', mid, 'thread_id', target, 'from_thread_id', src);
END $function$;
REVOKE ALL ON FUNCTION public.estim_case_move_message(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_case_move_message(uuid, uuid) TO authenticated, service_role;

-- A signed-in member makes one customer message a new case of its own, in the same conversation ("Nytt ärende av
-- detta meddelande"). Only that message moves, with its job; its other links stay. Refused while the AI works on or a
-- message is being sent in the case, for a completed case, and when the case would keep no customer message.
CREATE OR REPLACE FUNCTION public.estim_case_new_from_message(mid uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE cid uuid := public.my_company(); actor uuid := auth.uid(); m public.messages; t public.threads; new_tid uuid; new_jid uuid;
BEGIN
  IF cid IS NULL OR actor IS NULL THEN RAISE EXCEPTION 'Not allowed'; END IF;
  SELECT * INTO m FROM public.messages WHERE id = mid AND company_id = cid AND "from" = 'kund';
  IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
  SELECT * INTO t FROM public.threads WHERE id = m.thread_id AND company_id = cid FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.thread_cases WHERE thread_id = t.id AND completed_at IS NOT NULL) THEN RAISE EXCEPTION 'Case completed'; END IF;
  IF EXISTS (SELECT 1 FROM public.ai_jobs WHERE company_id = cid AND thread_id = t.id AND state IN ('queued', 'running')) THEN RAISE EXCEPTION 'AI busy'; END IF;
  IF EXISTS (SELECT 1 FROM public.messages WHERE company_id = cid AND thread_id = t.id AND delivery_status = 'sending') THEN RAISE EXCEPTION 'Busy'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.messages WHERE company_id = cid AND thread_id = t.id AND "from" = 'kund' AND id <> mid) THEN
    RAISE EXCEPTION 'Nothing to split';
  END IF;
  INSERT INTO public.threads(company_id, customer_id, place, channel, autopilot, whatsapp_auto_override, job, status, read)
  VALUES (cid, t.customer_id, t.place, t.channel, t.autopilot, t.whatsapp_auto_override, 'Nytt ärende', 'analys', false)
  RETURNING id INTO new_tid;
  UPDATE public.messages SET thread_id = new_tid WHERE id = mid AND company_id = cid;
  UPDATE public.ai_jobs SET thread_id = new_tid WHERE company_id = cid AND thread_id = t.id AND incoming_message_id = mid;
  UPDATE public.threads x SET last_message_at = coalesce((SELECT max(y.sent_at) FROM public.messages y WHERE y.company_id = cid AND y.thread_id = x.id), x.last_message_at)
  WHERE x.id IN (t.id, new_tid) AND x.company_id = cid;
  -- The new draft answers on the same channel as the case's own draft (the receive functions chose it).
  INSERT INTO public.drafts(company_id, thread_id, channel, text, needs_review)
  VALUES (cid, new_tid, coalesce((SELECT d.channel FROM public.drafts d WHERE d.thread_id = t.id), t.channel), '', true);
  INSERT INTO public.ai_jobs(company_id, thread_id, interpret, incoming_message_id) VALUES (cid, new_tid, true, mid) RETURNING id INTO new_jid;
  -- The existing insert trigger orders by creation time; restore the chosen message, as today's split does.
  UPDATE public.ai_jobs SET incoming_message_id = mid WHERE id = new_jid AND company_id = cid;
  PERFORM public.estim_case_conversation_put(cid, new_tid, t.id);
  INSERT INTO public.audit_log(company_id, user_id, event, "after")
  VALUES (cid, actor, 'Nytt ärende av meddelande', jsonb_build_object('thread_id', new_tid, 'from_thread_id', t.id, 'message_id', mid));
  RETURN jsonb_build_object('id', new_tid, 'job_id', new_jid, 'from_thread_id', t.id);
END $function$;
REVOKE ALL ON FUNCTION public.estim_case_new_from_message(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_case_new_from_message(uuid) TO authenticated;

-- Internal: merges a young case (src) into another case of the same conversation (target), for the choice 'samma'.
-- The rules of today's email merge, for every channel: refused while the AI works or a message or an automatic reply
-- is being sent, and when src has anything beyond an automatic quote draft (a quote that is not a draft, a sent quote
-- or a call). Messages (their attachments follow them), deliveries, jobs and links move to target; src's draft and
-- quote draft go, and src is deleted.
CREATE OR REPLACE FUNCTION public.estim_case_merge(cid uuid, actor uuid, src uuid, target uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $function$
BEGIN
  IF cid IS NULL OR actor IS NULL OR src IS NULL OR target IS NULL OR src = target THEN RAISE EXCEPTION 'Not allowed'; END IF;
  PERFORM 1 FROM public.threads WHERE id IN (src, target) AND company_id = cid ORDER BY id FOR UPDATE;
  IF (SELECT count(*) FROM public.threads WHERE id IN (src, target) AND company_id = cid) <> 2 THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF public.estim_case_conversation_of(src) <> public.estim_case_conversation_of(target) THEN RAISE EXCEPTION 'Not same conversation'; END IF;
  IF EXISTS (SELECT 1 FROM public.thread_cases WHERE thread_id IN (src, target) AND completed_at IS NOT NULL) THEN RAISE EXCEPTION 'Case completed'; END IF;
  IF EXISTS (SELECT 1 FROM public.ai_jobs WHERE company_id = cid AND thread_id IN (src, target) AND state IN ('queued', 'running')) THEN RAISE EXCEPTION 'AI busy'; END IF;
  IF EXISTS (SELECT 1 FROM public.messages WHERE company_id = cid AND thread_id IN (src, target) AND delivery_status = 'sending')
     OR EXISTS (SELECT 1 FROM public.channel_autoreply_jobs WHERE thread_id IN (src, target) AND status IN ('pending', 'sending')) THEN
    RAISE EXCEPTION 'Busy';
  END IF;
  IF EXISTS (SELECT 1 FROM public.quotes WHERE company_id = cid AND thread_id = src AND status <> 'utkast')
     OR EXISTS (SELECT 1 FROM public.sent_quotes WHERE thread_id = src)
     OR EXISTS (SELECT 1 FROM public.samtal_calls WHERE thread_id = src) THEN RAISE EXCEPTION 'Has quotes'; END IF;
  UPDATE public.messages SET thread_id = target WHERE company_id = cid AND thread_id = src;
  UPDATE public.company_document_deliveries SET thread_id = target WHERE company_id = cid AND thread_id = src;
  UPDATE public.ai_jobs SET thread_id = target WHERE company_id = cid AND thread_id = src;
  -- Links: a link to src now means target; a link to the case a message now lives in is dropped.
  DELETE FROM public.case_message_links l WHERE l.thread_id = src
    AND EXISTS (SELECT 1 FROM public.case_message_links k WHERE k.message_id = l.message_id AND k.thread_id = target);
  UPDATE public.case_message_links SET thread_id = target WHERE thread_id = src;
  DELETE FROM public.case_message_links l USING public.messages x WHERE x.id = l.message_id AND l.thread_id = x.thread_id;
  DELETE FROM public.drafts WHERE company_id = cid AND thread_id = src;
  DELETE FROM public.quotes WHERE company_id = cid AND thread_id = src AND status = 'utkast';
  UPDATE public.threads SET suggested_merge_thread_id = NULL WHERE company_id = cid AND suggested_merge_thread_id = src;
  UPDATE public.threads SET read = false,
    last_message_at = coalesce((SELECT max(sent_at) FROM public.messages WHERE company_id = cid AND thread_id = target), last_message_at)
  WHERE id = target AND company_id = cid;
  DELETE FROM public.threads WHERE id = src AND company_id = cid;
  INSERT INTO public.audit_log(company_id, user_id, event, "after")
  VALUES (cid, actor, 'Tråd sammanslagen', jsonb_build_object('thread_id', target, 'from_thread_id', src));
  RETURN jsonb_build_object('id', target, 'merged_from', src);
END $function$;
REVOKE ALL ON FUNCTION public.estim_case_merge(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Server only: a new job after a sent, unanswered quote waits for the craftsman's choice. The new case and its parent
-- are in the same conversation. Opening it again changes nothing.
CREATE OR REPLACE FUNCTION public.estim_case_choice_open(cid uuid, tid uuid, parent uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE st text;
BEGIN
  IF current_user NOT IN ('postgres', 'service_role') THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF tid IS NULL OR parent IS NULL OR tid = parent THEN RAISE EXCEPTION 'Invalid case'; END IF;
  IF (SELECT count(*) FROM public.threads WHERE id IN (tid, parent) AND company_id = cid) <> 2 THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF public.estim_case_conversation_of(tid) <> public.estim_case_conversation_of(parent) THEN RAISE EXCEPTION 'Not same conversation'; END IF;
  INSERT INTO public.case_choices(thread_id, company_id, parent_thread_id) VALUES (tid, cid, parent)
  ON CONFLICT (thread_id) DO NOTHING;
  SELECT state INTO st FROM public.case_choices WHERE thread_id = tid;
  RETURN jsonb_build_object('thread_id', tid, 'state', st);
END $function$;
REVOKE ALL ON FUNCTION public.estim_case_choice_open(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_case_choice_open(uuid, uuid, uuid) TO service_role;

-- A signed-in member chooses: 'samma' merges the case into its parent's quote (estim_case_merge, which refuses when
-- the case has a quote beyond a draft or something is busy), 'eget' keeps it as its own case (final), 'fraga' means
-- the reply asks the customer (a later 'samma' or 'eget' is still possible).
CREATE OR REPLACE FUNCTION public.estim_case_choose(tid uuid, choice text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE cid uuid := public.my_company(); actor uuid := auth.uid(); c public.case_choices;
BEGIN
  IF cid IS NULL OR actor IS NULL THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF choice NOT IN ('samma', 'eget', 'fraga') THEN RAISE EXCEPTION 'Invalid choice'; END IF;
  SELECT * INTO c FROM public.case_choices WHERE thread_id = tid AND company_id = cid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF c.state = 'eget' THEN RAISE EXCEPTION 'Already chosen'; END IF;
  INSERT INTO public.audit_log(company_id, user_id, event, "after")
  VALUES (cid, actor, 'Val för nytt jobb', jsonb_build_object('thread_id', tid, 'parent_thread_id', c.parent_thread_id, 'choice', choice));
  IF choice = 'samma' THEN
    RETURN public.estim_case_merge(cid, actor, tid, c.parent_thread_id) || jsonb_build_object('choice', 'samma');
  END IF;
  UPDATE public.case_choices SET state = choice, chosen_by = actor, chosen_at = now(), updated_at = now() WHERE thread_id = tid;
  RETURN jsonb_build_object('thread_id', tid, 'choice', choice);
END $function$;
REVOKE ALL ON FUNCTION public.estim_case_choose(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_case_choose(uuid, text) TO authenticated;

COMMIT;
