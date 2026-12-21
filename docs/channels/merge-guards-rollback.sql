-- Rollback of docs/channels/merge-guards.sql. Drops estim_case_choose_target, estim_receive_email_store_only and the
-- table message_store_only (the marks on messages stored without AI are lost; the messages stay), and puts back the
-- applied bodies of estim_merge_email_thread (migration 20261126154532) and estim_case_merge
-- (docs/channels/case-conversations.sql), with their signatures and grants. Callers fall back to today's calls when the
-- new functions are missing (PGRST202 / 42883). Rows written while the file was applied stay: draft rows it created
-- (empty or since written), person texts it moved into drafts or held in draft_person_holds, messages stored without
-- AI and their audit events. Each body is restored only when it is this file's body or already the applied one (md5
-- without CR, as in merge-guards.sql); any other body stops the rollback. One transaction; safe to run again.
BEGIN;

DO $pre$
DECLARE
  merge_email_sum text; case_merge_sum text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO merge_email_sum FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.estim_merge_email_thread(uuid,uuid)');
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO case_merge_sum FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.estim_case_merge(uuid,uuid,uuid,uuid)');
  IF merge_email_sum IS NULL OR merge_email_sum NOT IN ('8b2b0d7d5b445642efc55eaca6183de6', 'fb6108d2fb9935f12cc1dab391c53a40') THEN
    RAISE EXCEPTION 'estim_merge_email_thread is not the merge-guards or applied version (%); stop and compare', merge_email_sum;
  END IF;
  IF case_merge_sum IS NULL OR case_merge_sum NOT IN ('db32aa9222cfd4e61f83b8a58141dff0', '3f56defccd3f372c861984a969ab8b24') THEN
    RAISE EXCEPTION 'estim_case_merge is not the merge-guards or applied version (%); stop and compare', case_merge_sum;
  END IF;
END $pre$;

DROP FUNCTION IF EXISTS public.estim_case_choose_target(uuid, uuid, integer);
DROP FUNCTION IF EXISTS public.estim_receive_email_store_only(uuid, jsonb, uuid);
DROP TABLE IF EXISTS public.message_store_only;

CREATE OR REPLACE FUNCTION public.estim_merge_email_thread(source_tid uuid, target_tid uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  cid uuid := public.my_company(); actor uuid := auth.uid(); n int;
BEGIN
  IF cid IS NULL OR actor IS NULL OR source_tid IS NULL OR target_tid IS NULL OR source_tid=target_tid THEN RAISE EXCEPTION 'Not allowed'; END IF;
  -- Lock both threads in UUID order to avoid deadlocks.
  PERFORM 1 FROM public.threads WHERE id IN (source_tid,target_tid) AND company_id=cid ORDER BY id FOR UPDATE;
  SELECT count(*) INTO n FROM public.threads WHERE id IN (source_tid,target_tid) AND company_id=cid AND channel='email';
  IF n<>2 THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF EXISTS(SELECT 1 FROM public.ai_jobs WHERE company_id=cid AND thread_id IN (source_tid,target_tid) AND state IN ('queued','running')) THEN RAISE EXCEPTION 'AI busy'; END IF;
  IF EXISTS(SELECT 1 FROM public.messages WHERE company_id=cid AND thread_id IN (source_tid,target_tid) AND delivery_status='sending') THEN RAISE EXCEPTION 'Busy'; END IF;
  -- Sent/approved quotes and call records are not moved; refuse rather than lose them.
  IF EXISTS(SELECT 1 FROM public.quotes WHERE company_id=cid AND thread_id=source_tid AND status<>'utkast')
     OR EXISTS(SELECT 1 FROM public.samtal_calls WHERE thread_id=source_tid) THEN RAISE EXCEPTION 'Has quotes'; END IF;

  UPDATE public.messages SET thread_id=target_tid WHERE company_id=cid AND thread_id=source_tid;
  UPDATE public.company_document_deliveries SET thread_id=target_tid WHERE company_id=cid AND thread_id=source_tid;
  UPDATE public.ai_jobs SET thread_id=target_tid WHERE company_id=cid AND thread_id=source_tid;
  DELETE FROM public.drafts WHERE company_id=cid AND thread_id=source_tid;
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

COMMIT;
