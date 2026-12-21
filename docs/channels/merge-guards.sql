-- Merge guards (plan IP-D1): merges never mix two customers, never merge into a won case, never lose a person's
-- draft and never leave the kept thread without a draft row; plus a receive mode that stores an e-mail without
-- touching the draft, and a target choice for the CASES "Lägg i samma offert" choice. PROPOSED, not applied.
-- Runs after docs/channels/case-conversations.sql (applied as migration 20261215072513), docs/channels/thread-cases.sql
-- (applied as 20261214101628) and docs/channels/person-draft-keep.sql + person-draft-keep-warnings.sql (applied as
-- 20261214120900 and 20261214134208).
--
-- WhatsApp is unchanged. estim_merge_email_thread and the new receive function only ever handle e-mail threads
-- (channel = 'email'); in estim_case_merge, which serves every channel, each new rule runs only when the kept thread
-- is an e-mail thread, so a WhatsApp merge does exactly what it does today (proven by
-- docs/channels/tests/merge-guards-sql.test.ts against the applied body). estim_case_choose is not changed.
--
-- 1. estim_merge_email_thread(source_tid, target_tid), same signature, grants and SECURITY DEFINER:
--    - refuses 'Different customer' unless both threads have the same customer row, or both have a known address and
--      the addresses are equal (case and surrounding spaces ignored). A thread's address is its customer's email, or,
--      for a sender waiting for approval (customer without email), threads.pending_sender->>'email'. Before this,
--      customer B's mail could be merged into customer A's thread and the next reply went to A (DG A4).
--    - after the merge the kept thread has a drafts row (an empty one is created when it had none; an existing draft
--      is never changed), so the next AI reply has a row to land in (IR 1.1 / item 19).
-- 2. estim_case_merge(cid, actor, src, target), same signature and grants; for an e-mail kept thread (target):
--    - refuses 'Case won' when the target is 'vunnen' (IR 1.5 / item 7);
--    - a person's text in the merged-away case is not deleted: src's draft when a person edited it (edited, not
--      blank), else src's held person text (draft_person_holds.by_person), moves with its warnings to the target's
--      draft_person_holds row (by_person true, held now, no AI suggestion), and the result carries
--      warnings: ["person_draft_held"]. A target hold that is only an AI draft (by_person false) is replaced. The
--      merge is refused 'Person draft conflict' when the target already holds a person's text, or its own draft is
--      a person's text, because putting either back would then replace the other person text;
--    - the target gets a drafts row when it has none, as in 1.
-- 3. estim_receive_email_store_only(cid, payload, target_thread), server only, new: stores a customer e-mail in an
--    existing e-mail thread (for B3: an 'ovrigt' mail that a header links to one of our threads) without touching the
--    thread's draft and without an AI job. Same company lock, text limits and duplicate check (provider_message_id) as
--    estim_receive_email. The thread is marked unread and last_message_at moves; status, draft text, edited,
--    warnings and needs_review stay as they are (a missing drafts row is created empty, as the other receives do).
--    A completed case refuses 'Case completed'. It writes the audit event 'Mejl sparat utan AI' with thread_id and
--    message_id, so the notice worker can tell such a message from one that waits for the AI.
-- 4. estim_case_choose_target(tid, target, expected_version), signed-in members, new: the 'samma' choice with a
--    chosen target instead of the stored parent. Locks the choice row and both threads; refuses unless the target is
--    another case of the same conversation, neither case is completed or won, and the target's newest quote version
--    (max(quotes.version), NULL without a quote) equals expected_version ('Stale target': the picker showed an older
--    state). Audits the stored parent and the chosen target, then merges through estim_case_merge. A separate name,
--    not an overload of estim_case_choose(tid, choice), so the existing two-argument PostgREST calls stay
--    unambiguous.
--
-- Preflight: stops unless the tables above exist (draft_person_holds with its warnings column) and each replaced
-- function has the applied body or the body this file installs (md5 of the body without CR, as
-- docs/channels/autoreply-price-guard.sql explains; the test proves the first ones are the applied bodies):
--   estim_merge_email_thread  (migration 20261126154532)   8b2b0d7d5b445642efc55eaca6183de6
--   estim_merge_email_thread  (this file)                  fb6108d2fb9935f12cc1dab391c53a40
--   estim_case_merge          (case-conversations.sql)     db32aa9222cfd4e61f83b8a58141dff0
--   estim_case_merge          (this file)                  e4bcf304d5e993b64d6a3b2a923dd430
-- The replaced bodies are the applied text with only the edits listed in docs/channels/tests/merge-guards-sql.test.ts.
-- Nothing calls the two new functions until the app (D2/G) and the intake (B3) use them, with a fallback to today's
-- calls while they are missing (PGRST202 / 42883). Undo: docs/channels/merge-guards-rollback.sql. One transaction;
-- safe to run again.

BEGIN;

DO $pre$
DECLARE
  merge_email_sum text; case_merge_sum text;
BEGIN
  IF to_regclass('public.case_conversations') IS NULL OR to_regclass('public.case_choices') IS NULL THEN
    RAISE EXCEPTION 'case_conversations is missing: apply docs/channels/case-conversations.sql first';
  END IF;
  IF to_regclass('public.thread_cases') IS NULL THEN
    RAISE EXCEPTION 'thread_cases is missing: apply docs/channels/thread-cases.sql first';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.draft_person_holds') AND attname = 'warnings' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'draft_person_holds.warnings is missing: apply docs/channels/person-draft-keep.sql and person-draft-keep-warnings.sql first';
  END IF;
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO merge_email_sum FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.estim_merge_email_thread(uuid,uuid)');
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO case_merge_sum FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.estim_case_merge(uuid,uuid,uuid,uuid)');
  IF merge_email_sum IS NULL THEN RAISE EXCEPTION 'estim_merge_email_thread is missing'; END IF;
  IF case_merge_sum IS NULL THEN
    RAISE EXCEPTION 'estim_case_merge is missing: apply docs/channels/case-conversations.sql first';
  END IF;
  IF merge_email_sum NOT IN ('8b2b0d7d5b445642efc55eaca6183de6', 'fb6108d2fb9935f12cc1dab391c53a40') THEN
    RAISE EXCEPTION 'estim_merge_email_thread differs from the expected version (%); stop and compare before applying', merge_email_sum;
  END IF;
  IF case_merge_sum NOT IN ('db32aa9222cfd4e61f83b8a58141dff0', 'e4bcf304d5e993b64d6a3b2a923dd430') THEN
    RAISE EXCEPTION 'estim_case_merge differs from the expected version (%); stop and compare before applying', case_merge_sum;
  END IF;
END $pre$;

-- 1. E-mail merge: same customer address only, and the kept thread keeps a draft row.
CREATE OR REPLACE FUNCTION public.estim_merge_email_thread(source_tid uuid, target_tid uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  cid uuid := public.my_company(); actor uuid := auth.uid(); n int;
  customers int; addresses int; known int;
BEGIN
  IF cid IS NULL OR actor IS NULL OR source_tid IS NULL OR target_tid IS NULL OR source_tid=target_tid THEN RAISE EXCEPTION 'Not allowed'; END IF;
  -- Lock both threads in UUID order to avoid deadlocks.
  PERFORM 1 FROM public.threads WHERE id IN (source_tid,target_tid) AND company_id=cid ORDER BY id FOR UPDATE;
  SELECT count(*) INTO n FROM public.threads WHERE id IN (source_tid,target_tid) AND company_id=cid AND channel='email';
  IF n<>2 THEN RAISE EXCEPTION 'Not allowed'; END IF;
  -- One customer: the same customer row, or two known and equal addresses (a waiting sender's address counts).
  SELECT count(DISTINCT t.customer_id),
    count(DISTINCT lower(coalesce(nullif(btrim(c.email),''), nullif(btrim(t.pending_sender->>'email'),'')))),
    count(coalesce(nullif(btrim(c.email),''), nullif(btrim(t.pending_sender->>'email'),'')))
  INTO customers, addresses, known
  FROM public.threads t LEFT JOIN public.customers c ON c.id=t.customer_id AND c.company_id=cid
  WHERE t.id IN (source_tid,target_tid) AND t.company_id=cid;
  IF customers<>1 AND (known<>2 OR addresses<>1) THEN RAISE EXCEPTION 'Different customer'; END IF;
  IF EXISTS(SELECT 1 FROM public.ai_jobs WHERE company_id=cid AND thread_id IN (source_tid,target_tid) AND state IN ('queued','running')) THEN RAISE EXCEPTION 'AI busy'; END IF;
  IF EXISTS(SELECT 1 FROM public.messages WHERE company_id=cid AND thread_id IN (source_tid,target_tid) AND delivery_status='sending') THEN RAISE EXCEPTION 'Busy'; END IF;
  -- Sent/approved quotes and call records are not moved; refuse rather than lose them.
  IF EXISTS(SELECT 1 FROM public.quotes WHERE company_id=cid AND thread_id=source_tid AND status<>'utkast')
     OR EXISTS(SELECT 1 FROM public.samtal_calls WHERE thread_id=source_tid) THEN RAISE EXCEPTION 'Has quotes'; END IF;

  UPDATE public.messages SET thread_id=target_tid WHERE company_id=cid AND thread_id=source_tid;
  UPDATE public.company_document_deliveries SET thread_id=target_tid WHERE company_id=cid AND thread_id=source_tid;
  UPDATE public.ai_jobs SET thread_id=target_tid WHERE company_id=cid AND thread_id=source_tid;
  DELETE FROM public.drafts WHERE company_id=cid AND thread_id=source_tid;
  -- The kept thread always has a draft row for the next reply; an existing draft is left as it is.
  INSERT INTO public.drafts(company_id,thread_id,channel,text,needs_review) VALUES(cid,target_tid,'email','',true)
  ON CONFLICT(thread_id) DO NOTHING;
  -- Only automatic quote drafts can remain here (checked above).
  DELETE FROM public.quotes WHERE company_id=cid AND thread_id=source_tid AND status='utkast';
  UPDATE public.threads SET suggested_merge_thread_id=NULL WHERE company_id=cid AND suggested_merge_thread_id IN (source_tid,target_tid);
  UPDATE public.threads SET suggested_merge_thread_id=NULL,
    last_message_at=coalesce((SELECT max(sent_at) FROM public.messages WHERE company_id=cid AND thread_id=target_tid), last_message_at)
  WHERE id=target_tid AND company_id=cid;
  DELETE FROM public.threads WHERE id=source_tid AND company_id=cid;
  INSERT INTO public.audit_log(company_id,user_id,event,"after")
  VALUES(cid,actor,'Tråd sammanslagen',jsonb_build_object('thread_id',target_tid,'from_thread_id',source_tid));
  RETURN jsonb_build_object('id',target_tid,'merged_from',source_tid);
END $function$;
REVOKE ALL ON FUNCTION public.estim_merge_email_thread(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_merge_email_thread(uuid,uuid) TO authenticated, service_role;

-- 2. Case merge: for an e-mail target, no won target, a person's text is held, and the target keeps a draft row.
-- Internal: merges a young case (src) into another case of the same conversation (target), for the choice 'samma'.
-- The rules of today's email merge, for every channel: refused while the AI works or a message or an automatic reply
-- is being sent, and when src has anything beyond an automatic quote draft (a quote that is not a draft, a sent quote
-- or a call). Messages (their attachments follow them), deliveries, jobs and links move to target; src's draft and
-- quote draft go, and src is deleted.
CREATE OR REPLACE FUNCTION public.estim_case_merge(cid uuid, actor uuid, src uuid, target uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE email_case boolean := false; held text; held_warnings jsonb; warned jsonb := '{}'::jsonb;
BEGIN
  IF cid IS NULL OR actor IS NULL OR src IS NULL OR target IS NULL OR src = target THEN RAISE EXCEPTION 'Not allowed'; END IF;
  PERFORM 1 FROM public.threads WHERE id IN (src, target) AND company_id = cid ORDER BY id FOR UPDATE;
  IF (SELECT count(*) FROM public.threads WHERE id IN (src, target) AND company_id = cid) <> 2 THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF public.estim_case_conversation_of(src) <> public.estim_case_conversation_of(target) THEN RAISE EXCEPTION 'Not same conversation'; END IF;
  IF EXISTS (SELECT 1 FROM public.thread_cases WHERE thread_id IN (src, target) AND completed_at IS NOT NULL) THEN RAISE EXCEPTION 'Case completed'; END IF;
  -- E-mail only (WhatsApp merges as before): never into a won case.
  email_case := EXISTS (SELECT 1 FROM public.threads WHERE id = target AND company_id = cid AND channel = 'email');
  IF email_case AND EXISTS (SELECT 1 FROM public.threads WHERE id = target AND company_id = cid AND status = 'vunnen') THEN RAISE EXCEPTION 'Case won'; END IF;
  IF EXISTS (SELECT 1 FROM public.ai_jobs WHERE company_id = cid AND thread_id IN (src, target) AND state IN ('queued', 'running')) THEN RAISE EXCEPTION 'AI busy'; END IF;
  IF EXISTS (SELECT 1 FROM public.messages WHERE company_id = cid AND thread_id IN (src, target) AND delivery_status = 'sending')
     OR EXISTS (SELECT 1 FROM public.channel_autoreply_jobs WHERE thread_id IN (src, target) AND status IN ('pending', 'sending')) THEN
    RAISE EXCEPTION 'Busy';
  END IF;
  IF EXISTS (SELECT 1 FROM public.quotes WHERE company_id = cid AND thread_id = src AND status <> 'utkast')
     OR EXISTS (SELECT 1 FROM public.sent_quotes WHERE thread_id = src)
     OR EXISTS (SELECT 1 FROM public.samtal_calls WHERE thread_id = src) THEN RAISE EXCEPTION 'Has quotes'; END IF;
  -- E-mail only: a person's text in src (an edited draft, else a held person text) is kept as the target's hold.
  IF email_case THEN
    SELECT d.text, d.warnings INTO held, held_warnings FROM public.drafts d
    WHERE d.company_id = cid AND d.thread_id = src AND d.edited AND btrim(d.text) <> '';
    IF held IS NULL THEN
      SELECT h.person_text, h.warnings INTO held, held_warnings FROM public.draft_person_holds h
      WHERE h.company_id = cid AND h.thread_id = src AND h.by_person;
    END IF;
    IF held IS NOT NULL AND (
         EXISTS (SELECT 1 FROM public.draft_person_holds h WHERE h.company_id = cid AND h.thread_id = target AND h.by_person)
      OR EXISTS (SELECT 1 FROM public.drafts d WHERE d.company_id = cid AND d.thread_id = target AND d.edited AND btrim(d.text) <> '')) THEN
      RAISE EXCEPTION 'Person draft conflict';
    END IF;
  END IF;
  UPDATE public.messages SET thread_id = target WHERE company_id = cid AND thread_id = src;
  UPDATE public.company_document_deliveries SET thread_id = target WHERE company_id = cid AND thread_id = src;
  UPDATE public.ai_jobs SET thread_id = target WHERE company_id = cid AND thread_id = src;
  -- Links: a link to src now means target; a link to the case a message now lives in is dropped.
  DELETE FROM public.case_message_links l WHERE l.thread_id = src
    AND EXISTS (SELECT 1 FROM public.case_message_links k WHERE k.message_id = l.message_id AND k.thread_id = target);
  UPDATE public.case_message_links SET thread_id = target WHERE thread_id = src;
  DELETE FROM public.case_message_links l USING public.messages x WHERE x.id = l.message_id AND l.thread_id = x.thread_id;
  DELETE FROM public.drafts WHERE company_id = cid AND thread_id = src;
  IF email_case THEN
    INSERT INTO public.drafts(company_id, thread_id, channel, text, needs_review) VALUES (cid, target, 'email', '', true)
    ON CONFLICT (thread_id) DO NOTHING;
    IF held IS NOT NULL THEN
      INSERT INTO public.draft_person_holds(thread_id, company_id, person_text, by_person, held_at, warnings)
        VALUES (target, cid, left(held, 20000), true, now(),
                CASE WHEN jsonb_typeof(held_warnings) = 'array' THEN held_warnings ELSE '[]'::jsonb END)
      ON CONFLICT (thread_id) DO UPDATE
        SET person_text = EXCLUDED.person_text, by_person = true, held_at = EXCLUDED.held_at,
            warnings = EXCLUDED.warnings, ai_text = NULL, ai_warnings = '[]'::jsonb, ai_at = NULL;
      warned := jsonb_build_object('warnings', jsonb_build_array('person_draft_held'));
    END IF;
  END IF;
  DELETE FROM public.quotes WHERE company_id = cid AND thread_id = src AND status = 'utkast';
  UPDATE public.threads SET suggested_merge_thread_id = NULL WHERE company_id = cid AND suggested_merge_thread_id = src;
  UPDATE public.threads SET read = false,
    last_message_at = coalesce((SELECT max(sent_at) FROM public.messages WHERE company_id = cid AND thread_id = target), last_message_at)
  WHERE id = target AND company_id = cid;
  DELETE FROM public.threads WHERE id = src AND company_id = cid;
  INSERT INTO public.audit_log(company_id, user_id, event, "after")
  VALUES (cid, actor, 'Tråd sammanslagen', jsonb_build_object('thread_id', target, 'from_thread_id', src));
  RETURN jsonb_build_object('id', target, 'merged_from', src) || warned;
END $function$;
REVOKE ALL ON FUNCTION public.estim_case_merge(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

-- 3. Server only: an e-mail stored in an existing e-mail thread without touching its draft and without an AI job.
CREATE OR REPLACE FUNCTION public.estim_receive_email_store_only(cid uuid, payload jsonb, target_thread uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public' AS $function$
DECLARE t public.threads; mid uuid; stamp timestamptz := coalesce((payload->>'sent_at')::timestamptz, now());
  pid text := nullif(payload->>'provider_message_id', '');
BEGIN
  IF current_user NOT IN ('postgres', 'service_role') THEN RAISE EXCEPTION 'Not allowed'; END IF;
  PERFORM 1 FROM public.companies WHERE id = cid AND active FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Inactive company'; END IF;
  IF length(trim(coalesce(payload->>'text', ''))) = 0 OR length(payload->>'text') > 30000 THEN RAISE EXCEPTION 'Invalid message'; END IF;
  SELECT * INTO t FROM public.threads WHERE id = target_thread AND company_id = cid AND channel = 'email' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF pid IS NOT NULL AND EXISTS (SELECT 1 FROM public.messages WHERE company_id = cid AND channel = 'email' AND provider_message_id = pid) THEN
    RETURN jsonb_build_object('duplicate', true);
  END IF;
  IF EXISTS (SELECT 1 FROM public.thread_cases WHERE thread_id = t.id AND completed_at IS NOT NULL) THEN RAISE EXCEPTION 'Case completed'; END IF;
  INSERT INTO public.messages(company_id, thread_id, "from", channel, text, provider_message_id, rfc_message_id, in_reply_to, sent_at, email_subject)
  VALUES (cid, t.id, 'kund', 'email', payload->>'text', pid, nullif(payload->>'rfc_message_id', ''), nullif(payload->>'in_reply_to', ''), stamp,
    nullif(payload->>'email_subject', ''))
  RETURNING id INTO mid;
  -- Status and draft stay; only an absent draft row is created (empty), as the other receives do.
  UPDATE public.threads SET read = false, last_message_at = greatest(last_message_at, stamp) WHERE id = t.id;
  INSERT INTO public.drafts(company_id, thread_id, channel, text, needs_review) VALUES (cid, t.id, 'email', '', true)
  ON CONFLICT (thread_id) DO NOTHING;
  INSERT INTO public.audit_log(company_id, user_id, event, "after")
  VALUES (cid, NULL, 'Mejl sparat utan AI', jsonb_build_object('thread_id', t.id, 'message_id', mid));
  RETURN jsonb_build_object('id', t.id, 'message_id', mid, 'job_id', NULL, 'duplicate', false, 'stored_only', true);
END $function$;
REVOKE ALL ON FUNCTION public.estim_receive_email_store_only(uuid, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_receive_email_store_only(uuid, jsonb, uuid) TO service_role;

-- 4. A signed-in member puts a waiting new job in a chosen case's quote ('samma' with a target).
CREATE OR REPLACE FUNCTION public.estim_case_choose_target(tid uuid, target uuid, expected_version integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE cid uuid := public.my_company(); actor uuid := auth.uid(); c public.case_choices; current_version integer;
BEGIN
  IF cid IS NULL OR actor IS NULL THEN RAISE EXCEPTION 'Not allowed'; END IF;
  SELECT * INTO c FROM public.case_choices WHERE thread_id = tid AND company_id = cid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF c.state = 'eget' THEN RAISE EXCEPTION 'Already chosen'; END IF;
  IF target IS NULL OR target = tid THEN RAISE EXCEPTION 'Invalid target'; END IF;
  PERFORM 1 FROM public.threads WHERE id IN (tid, target) AND company_id = cid ORDER BY id FOR UPDATE;
  IF (SELECT count(*) FROM public.threads WHERE id IN (tid, target) AND company_id = cid) <> 2 THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF public.estim_case_conversation_of(tid) <> public.estim_case_conversation_of(target) THEN RAISE EXCEPTION 'Not same conversation'; END IF;
  IF EXISTS (SELECT 1 FROM public.thread_cases WHERE thread_id IN (tid, target) AND completed_at IS NOT NULL) THEN RAISE EXCEPTION 'Case completed'; END IF;
  IF EXISTS (SELECT 1 FROM public.threads WHERE id IN (tid, target) AND company_id = cid AND status = 'vunnen') THEN RAISE EXCEPTION 'Case won'; END IF;
  SELECT max(q.version) INTO current_version FROM public.quotes q WHERE q.company_id = cid AND q.thread_id = target;
  IF current_version IS DISTINCT FROM expected_version THEN RAISE EXCEPTION 'Stale target'; END IF;
  INSERT INTO public.audit_log(company_id, user_id, event, "after")
  VALUES (cid, actor, 'Val för nytt jobb', jsonb_build_object('thread_id', tid, 'parent_thread_id', c.parent_thread_id,
    'target_thread_id', target, 'target_version', current_version, 'choice', 'samma'));
  RETURN public.estim_case_merge(cid, actor, tid, target)
    || jsonb_build_object('choice', 'samma', 'parent_thread_id', c.parent_thread_id, 'target_thread_id', target);
END $function$;
REVOKE ALL ON FUNCTION public.estim_case_choose_target(uuid, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_case_choose_target(uuid, uuid, integer) TO authenticated;

COMMIT;
