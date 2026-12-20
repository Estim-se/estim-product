-- WhatsApp uncertain deliveries (W1 phase B). PROPOSAL, NOT APPLIED: reviewed with Dennis, then applied by Lovable.
-- See docs/channels/whatsapp-uncertain-delivery.md. No table, column, policy or constraint changes
-- (messages.delivery_status is free text); idempotent; existing function signatures are unchanged.
--
-- 1. estim_mark_send_uncertain (new, service role): a 'sending' message whose outcome is uncertain becomes
--    'uncertain'; the draft is kept, the thread is not marked as sent, nothing is retried.
-- 2. estim_prepare_send (replaced): a person cannot send again in a thread while a delivery is uncertain.
-- 3. estim_resolve_delivery (new, signed-in member): the author or an owner marks an uncertain WhatsApp message as
--    delivered ('sent', same effects as a confirmed send) or not delivered ('not_sent').
-- 4. estim_prepare_auto_send (replaced): an uncertain message blocks automatic replies like one that is 'sending'.
-- 5. estim_channel_autoreply_prepare_send (Dennis's channel auto-reply) needs the same one-word change in its
--    "already replied" check: delivery_status = 'sending' -> delivery_status IN ('sending','uncertain'). It is
--    described here and not copied, so this proposal cannot overwrite his ongoing work.

-- SAFETY: this file is a proposal, not a migration (it is outside supabase/migrations). The statement below stops it
-- if anyone runs it as-is; it is removed only when the reviewed functions are turned into a migration.
DO $$ BEGIN RAISE EXCEPTION 'docs/channels/whatsapp-uncertain-delivery.sql is a proposal: do not apply as-is'; END $$;

-- 1.
CREATE OR REPLACE FUNCTION public.estim_mark_send_uncertain(mid uuid, failure text DEFAULT NULL, provider_id text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SET search_path=public AS $$
DECLARE m public.messages; BEGIN
SELECT * INTO m FROM public.messages WHERE id=mid AND delivery_status='sending' FOR UPDATE; IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
IF m.channel IS DISTINCT FROM 'wa' THEN RAISE EXCEPTION 'WhatsApp only'; END IF;
UPDATE public.messages SET delivery_status='uncertain', delivery_error=failure, provider_message_id=nullif(trim(provider_id),'') WHERE id=mid;
INSERT INTO public.audit_log(company_id,event,"after") VALUES(m.company_id,'Leverans osäker',jsonb_build_object('thread_id',m.thread_id,'message_id',m.id));
END $$;
REVOKE ALL ON FUNCTION public.estim_mark_send_uncertain(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.estim_mark_send_uncertain(uuid,text,text) TO service_role;

-- 2.
CREATE OR REPLACE FUNCTION public.estim_prepare_send(tid uuid) RETURNS uuid LANGUAGE plpgsql SET search_path=public AS $$
DECLARE cid uuid=public.my_company(); d public.drafts; mid uuid; BEGIN
PERFORM 1 FROM public.threads WHERE id=tid AND company_id=cid FOR UPDATE; IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
SELECT * INTO d FROM public.drafts WHERE thread_id=tid AND company_id=cid FOR UPDATE; IF NOT FOUND OR length(trim(d.text))=0 OR (d.needs_review AND NOT d.edited AND jsonb_array_length(d.warnings)>0) THEN RAISE EXCEPTION 'Draft required'; END IF;
IF EXISTS(SELECT 1 FROM public.messages WHERE thread_id=tid AND delivery_status='sending') THEN RAISE EXCEPTION 'Already sending'; END IF;
-- W1: an uncertain WhatsApp delivery may have reached the customer; nothing more is sent in the thread until a person resolves it.
IF EXISTS(SELECT 1 FROM public.messages WHERE thread_id=tid AND company_id=cid AND delivery_status='uncertain') THEN RAISE EXCEPTION 'Uncertain delivery'; END IF;
INSERT INTO public.messages(company_id,thread_id,"from",channel,text,attachments,approved_by,delivery_status) VALUES(cid,tid,'vv',d.channel,d.text,d.attachments,auth.uid(),'sending') RETURNING id INTO mid;
INSERT INTO public.audit_log(company_id,user_id,event,"after") VALUES(cid,auth.uid(),'Svar godkänt',jsonb_build_object('thread_id',tid,'message_id',mid,'delivered',false)); RETURN mid; END $$;

-- 3.
CREATE OR REPLACE FUNCTION public.estim_resolve_delivery(mid uuid, delivered boolean) RETURNS text
LANGUAGE plpgsql SET search_path=public AS $$
DECLARE cid uuid=public.my_company(); m public.messages; BEGIN
SELECT * INTO m FROM public.messages WHERE id=mid AND company_id=cid AND channel='wa' AND delivery_status='uncertain' FOR UPDATE;
IF NOT FOUND THEN RETURN 'not_found'; END IF;
IF m.approved_by IS DISTINCT FROM auth.uid() AND NOT EXISTS(SELECT 1 FROM public.company_members WHERE company_id=cid AND user_id=auth.uid() AND role='ägare') THEN RETURN 'not_allowed'; END IF;
IF delivered THEN
  UPDATE public.messages SET delivery_status='sent', delivery_error=NULL WHERE id=mid;
  UPDATE public.threads SET status='skickad', read=true, last_message_at=now() WHERE id=m.thread_id AND company_id=cid;
  DELETE FROM public.drafts WHERE thread_id=m.thread_id AND company_id=cid AND text=m.text AND attachments=m.attachments;
ELSE
  UPDATE public.messages SET delivery_status='not_sent', delivery_error='Kom inte fram enligt kontroll i WhatsApp.' WHERE id=mid;
END IF;
INSERT INTO public.audit_log(company_id,user_id,event,"after") VALUES(cid,auth.uid(),'Leverans kontrollerad',jsonb_build_object('thread_id',m.thread_id,'message_id',m.id,'delivered',delivered));
RETURN CASE WHEN delivered THEN 'sent' ELSE 'not_sent' END; END $$;
REVOKE ALL ON FUNCTION public.estim_resolve_delivery(uuid,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.estim_resolve_delivery(uuid,boolean) TO authenticated,service_role;

-- 4.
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
IF EXISTS(SELECT 1 FROM public.messages WHERE thread_id=t.id AND "from"<>'kund' AND (delivery_status IN ('sending','uncertain') OR (in_reply_to=incoming.provider_message_id AND ("from"='ai' OR delivery_status='sent')) OR (delivery_status='sent' AND created_at>=incoming.created_at))) THEN RETURN NULL; END IF;
SELECT * INTO d FROM public.drafts WHERE thread_id=t.id AND company_id=j.company_id FOR UPDATE;
IF NOT FOUND OR d.channel<>'wa' OR length(trim(d.text))=0 OR d.edited OR (d.needs_review AND jsonb_array_length(d.warnings)>0) THEN RETURN NULL; END IF;
-- Price guard (docs/channels/autoreply-price-guard.sql).
IF public.estim_autoreply_block_reason(t.interpretation,d.text,d.attachments,COALESCE((SELECT light_prices FROM public.company_autoreply_price WHERE company_id=t.company_id AND channel='whatsapp'),false)) IS NOT NULL THEN RETURN NULL; END IF;
INSERT INTO public.messages(company_id,thread_id,"from",channel,text,attachments,in_reply_to,delivery_status) VALUES(j.company_id,t.id,'ai','wa',d.text,d.attachments,incoming.provider_message_id,'sending') RETURNING id INTO mid;
RETURN mid; END $$;
