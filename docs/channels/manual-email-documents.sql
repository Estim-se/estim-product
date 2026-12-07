-- Library documents in manually approved email replies.
-- The AI can put library documents on an email draft (write-reply, when CHANNEL_AUTOREPLY lists email). Today the
-- manual send (estim_prepare_send) copies neither the draft's documents nor reserves them, so they are dropped.
-- For email, WhatsApp's estim_reserve_documents trigger has no equivalent. These two triggers add one for email,
-- without changing estim_prepare_send:
--   BEFORE INSERT: an approved manual email copied from its draft gets the draft's eligible documents as document_ids.
--   AFTER INSERT:  each of those documents is reserved in company_document_deliveries, which is what email-send attaches.
-- Only the company's email document choice counts: settings[7], or settings[3] until 7 is chosen. With no documents
-- on the draft (every email draft today unless write-reply selected some), nothing changes.
-- New functions and triggers only; WhatsApp, the auto-reply path ("from" = 'ai') and the stored data are not touched.
-- One transaction; safe to run again.
BEGIN;

CREATE OR REPLACE FUNCTION public.estim_email_draft_document_ids()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d public.drafts; picked jsonb;
BEGIN
  IF NEW.channel IS DISTINCT FROM 'email' OR NEW."from" IS DISTINCT FROM 'vv' OR NEW.delivery_status IS DISTINCT FROM 'sending'
     OR NEW.approved_by IS NULL OR COALESCE(NEW.document_ids, '[]'::jsonb) <> '[]'::jsonb THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.companies
                 WHERE id = NEW.company_id AND active AND COALESCE(settings->7, settings->3) = 'true'::jsonb) THEN
    RETURN NEW;
  END IF;
  SELECT * INTO d FROM public.drafts WHERE thread_id = NEW.thread_id AND company_id = NEW.company_id;
  -- Only the message estim_prepare_send copies from this draft, never another email insert.
  IF NOT FOUND OR d.channel IS DISTINCT FROM 'email' OR d.text IS DISTINCT FROM NEW.text
     OR jsonb_typeof(d.document_ids) IS DISTINCT FROM 'array' OR jsonb_array_length(d.document_ids) = 0 THEN
    RETURN NEW;
  END IF;
  -- Keep the draft's order; only this company's documents that the AI may send (with a description).
  SELECT COALESCE(jsonb_agg(to_jsonb(doc.id::text) ORDER BY pick.ord), '[]'::jsonb) INTO picked
  FROM jsonb_array_elements_text(d.document_ids) WITH ORDINALITY AS pick(id, ord)
  JOIN public.company_documents doc
    ON doc.id::text = pick.id AND doc.company_id = NEW.company_id AND length(trim(doc.description)) > 0;
  NEW.document_ids := picked;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.estim_email_draft_document_ids() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.estim_reserve_email_documents()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE doc record;
BEGIN
  IF NEW.channel IS DISTINCT FROM 'email' OR NEW."from" IS DISTINCT FROM 'vv' OR NEW.delivery_status IS DISTINCT FROM 'sending'
     OR jsonb_typeof(NEW.document_ids) IS DISTINCT FROM 'array' OR jsonb_array_length(NEW.document_ids) = 0 THEN
    RETURN NEW;
  END IF;
  FOR doc IN
    SELECT * FROM public.company_documents
    WHERE company_id = NEW.company_id AND NEW.document_ids ? id::text
  LOOP
    -- source_message_id stays empty: a person chose to send it, so an earlier delivery of the same document
    -- in reply to the same customer message must not block it.
    INSERT INTO public.company_document_deliveries (company_id, thread_id, message_id, document_id, name, file_path, file_name)
    VALUES (NEW.company_id, NEW.thread_id, NEW.id, doc.id, doc.name, doc.file_path, doc.file_name)
    ON CONFLICT DO NOTHING;
  END LOOP;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.estim_reserve_email_documents() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS email_draft_document_ids ON public.messages;
CREATE TRIGGER email_draft_document_ids BEFORE INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.estim_email_draft_document_ids();
DROP TRIGGER IF EXISTS reserve_email_documents ON public.messages;
CREATE TRIGGER reserve_email_documents AFTER INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.estim_reserve_email_documents();

COMMIT;

-- Check afterwards:
--   SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.messages'::regclass AND tgname IN ('email_draft_document_ids','reserve_email_documents');
-- Undo (manual email sends go back to sending without library documents):
--   DROP TRIGGER IF EXISTS email_draft_document_ids ON public.messages; DROP TRIGGER IF EXISTS reserve_email_documents ON public.messages;
