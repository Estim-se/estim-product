-- Send with warnings (flag SEND_WITH_WARNINGS, parts email and whatsapp; builds on the drafts table and on
-- estim_prepare_send from supabase/migrations/20261119102557_fa34cfea-8f53-4a4a-9ad3-0849b60c566e.sql).
-- PROPOSED, not applied. Idempotent, so running it again or applying it later as a Lovable migration changes nothing.
-- Rollback: docs/channels/send-with-warnings-rollback.sql.
--
-- Today a draft that waits for review (needs_review with warnings) cannot be sent until a person has edited the text:
-- estim_prepare_send raises 'Draft required', and the app keeps Skicka locked. With this applied a signed-in person can
-- send that draft as it is, which is an approval of what the AI wrote:
--   - estim_prepare_send_reviewed is the same function without that one refusal, and only for a signed-in person
--     (auth.uid()): it is not granted to the service role, so no job, worker or Edge Function can call it;
--   - estim_prepare_send is unchanged, and so are the three functions that reserve an automatic send, which keep
--     refusing a draft that needs review or carries a warning: the AI still never sends such a reply itself;
--   - the audit entry 'Svar godkänt' gets with_warnings, so an approval of a warned draft can be told from others.
-- The message row is the same one estim_prepare_send inserts, so the triggers that follow an approved reply (the
-- draft's documents for email, its manual attachments) follow this send unchanged.
-- No table, column, policy or existing function changes. Nothing calls the new function until the flag is on for the
-- thread's channel; without this SQL the app keeps today's lock.
--
-- Check it is live after applying:
--   SELECT proname FROM pg_proc WHERE proname = 'estim_prepare_send_reviewed';
CREATE OR REPLACE FUNCTION public.estim_prepare_send_reviewed(tid uuid) RETURNS uuid LANGUAGE plpgsql SET search_path=public AS $$
DECLARE cid uuid=public.my_company(); d public.drafts; mid uuid; BEGIN
-- Only a signed-in person approves a reply: never the service role, a job or a worker.
IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not allowed'; END IF;
PERFORM 1 FROM public.threads WHERE id=tid AND company_id=cid FOR UPDATE; IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
SELECT * INTO d FROM public.drafts WHERE thread_id=tid AND company_id=cid FOR UPDATE; IF NOT FOUND OR length(trim(d.text))=0 THEN RAISE EXCEPTION 'Draft required'; END IF;
IF EXISTS(SELECT 1 FROM public.messages WHERE thread_id=tid AND delivery_status='sending') THEN RAISE EXCEPTION 'Already sending'; END IF;
INSERT INTO public.messages(company_id,thread_id,"from",channel,text,attachments,approved_by,delivery_status) VALUES(cid,tid,'vv',d.channel,d.text,d.attachments,auth.uid(),'sending') RETURNING id INTO mid;
INSERT INTO public.audit_log(company_id,user_id,event,"after") VALUES(cid,auth.uid(),'Svar godkänt',jsonb_build_object('thread_id',tid,'message_id',mid,'delivered',false,'with_warnings',COALESCE(jsonb_array_length(d.warnings),0)>0)); RETURN mid; END $$;
REVOKE ALL ON FUNCTION public.estim_prepare_send_reviewed(uuid) FROM PUBLIC,anon,service_role; GRANT EXECUTE ON FUNCTION public.estim_prepare_send_reviewed(uuid) TO authenticated;
