-- Manual attachments on replies (flag MANUAL_ATTACHMENTS, off by default): a person attaches library documents or files
-- from their device to an email or WhatsApp draft; they go out with the approved reply.
-- New objects only: a private bucket with company-folder policies, two new tables, functions and triggers.
-- estim_prepare_send, the WhatsApp/email document reservations and existing rows are not touched.
-- A sent attachment lives as long as its message; an unsent draft attachment 30 days. Files nothing points at are
-- removed by the daily retention call (estim_draft_attachment_cleanup), and with the company's other files.
-- One transaction; safe to run again.
BEGIN;

-- 1. Private bucket for files from the device: <company_id>/<thread_id>/<random>/<file name>. 10 MB per file.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('draft-attachments', 'draft-attachments', false, 10485760, ARRAY[
  'application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS draft_attachments_insert ON storage.objects;
CREATE POLICY draft_attachments_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'draft-attachments' AND (storage.foldername(name))[1] = public.my_company()::text);
DROP POLICY IF EXISTS draft_attachments_read ON storage.objects;
CREATE POLICY draft_attachments_read ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'draft-attachments' AND (storage.foldername(name))[1] = public.my_company()::text);
DROP POLICY IF EXISTS draft_attachments_delete ON storage.objects;
CREATE POLICY draft_attachments_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'draft-attachments' AND (storage.foldername(name))[1] = public.my_company()::text);

-- 2. Attachments on a draft (one draft per thread). Added only through estim_add_draft_attachment.
CREATE TABLE IF NOT EXISTS public.draft_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  thread_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('library', 'upload')),
  document_id uuid,
  file_path text NOT NULL,
  file_name text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 200),
  mime text NOT NULL,
  size_bytes integer CHECK (size_bytes BETWEEN 1 AND 10485760),
  content_sha256 text CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  added_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, thread_id) REFERENCES public.threads(company_id, id) ON DELETE CASCADE,
  CHECK ((kind = 'library') = (document_id IS NOT NULL)),
  CHECK (kind = 'library' OR (size_bytes IS NOT NULL AND content_sha256 IS NOT NULL)),
  UNIQUE (thread_id, file_path)
);
ALTER TABLE public.draft_attachments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.draft_attachments FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON public.draft_attachments TO authenticated;
GRANT ALL ON public.draft_attachments TO service_role;
DROP POLICY IF EXISTS company_read ON public.draft_attachments;
CREATE POLICY company_read ON public.draft_attachments FOR SELECT TO authenticated USING (company_id = public.my_company());
DROP POLICY IF EXISTS company_delete ON public.draft_attachments;
CREATE POLICY company_delete ON public.draft_attachments FOR DELETE TO authenticated USING (company_id = public.my_company());

-- 3. Attachments of a sent message, read by email-send and the WhatsApp delivery. Written only by the trigger below.
CREATE TABLE IF NOT EXISTS public.message_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  thread_id uuid NOT NULL,
  message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('library', 'upload')),
  document_id uuid,
  file_path text NOT NULL,
  file_name text NOT NULL,
  mime text NOT NULL,
  size_bytes integer,
  content_sha256 text,
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved', 'attempted', 'sent', 'unknown')),
  provider_message_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (message_id, file_path)
);
CREATE INDEX IF NOT EXISTS message_attachments_message ON public.message_attachments (message_id);
ALTER TABLE public.message_attachments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.message_attachments FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.message_attachments TO authenticated;
GRANT ALL ON public.message_attachments TO service_role;
DROP POLICY IF EXISTS company_read ON public.message_attachments;
CREATE POLICY company_read ON public.message_attachments FOR SELECT TO authenticated USING (company_id = public.my_company());

-- 4. Add an attachment to the caller's own draft. Library: any document of the company. Upload: an object the caller
-- uploaded into the company/thread folder. At most 5 attachments and 10 MB of uploads per draft, and the same content
-- (SHA-256 from the browser) only once. p_replace removes that attachment of the same draft in the same transaction.
-- Library attachments reference the library's own file, so they take no extra space.
DROP FUNCTION IF EXISTS public.estim_add_draft_attachment(uuid, uuid, text, text, text, integer);
CREATE OR REPLACE FUNCTION public.estim_add_draft_attachment(
  p_thread uuid, p_document uuid, p_path text, p_name text, p_mime text, p_size integer, p_sha256 text, p_replace uuid
) RETURNS public.draft_attachments
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  cid uuid := public.my_company();
  doc public.company_documents;
  r public.draft_attachments;
  v_mime text;
BEGIN
  IF cid IS NULL OR NOT EXISTS (SELECT 1 FROM public.threads WHERE id = p_thread AND company_id = cid) THEN
    RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.threads WHERE id = p_thread AND company_id = cid FOR UPDATE;
  IF p_replace IS NOT NULL THEN
    DELETE FROM public.draft_attachments WHERE id = p_replace AND thread_id = p_thread AND company_id = cid;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501'; END IF;
  END IF;
  IF (SELECT count(*) FROM public.draft_attachments WHERE thread_id = p_thread AND company_id = cid) >= 5 THEN
    RAISE EXCEPTION 'too_many' USING ERRCODE = '22023';
  END IF;
  IF p_document IS NOT NULL THEN
    SELECT * INTO doc FROM public.company_documents WHERE id = p_document AND company_id = cid;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501'; END IF;
    v_mime := CASE lower(substring(doc.file_name from '\.([A-Za-z0-9]+)$'))
      WHEN 'pdf' THEN 'application/pdf' WHEN 'jpg' THEN 'image/jpeg' WHEN 'jpeg' THEN 'image/jpeg'
      WHEN 'png' THEN 'image/png' WHEN 'webp' THEN 'image/webp' WHEN 'heic' THEN 'image/heic'
      ELSE 'application/octet-stream' END;
    INSERT INTO public.draft_attachments(company_id, thread_id, kind, document_id, file_path, file_name, mime, added_by)
    VALUES (cid, p_thread, 'library', doc.id, doc.file_path, left(COALESCE(NULLIF(doc.name, ''), doc.file_name), 200), v_mime, auth.uid())
    ON CONFLICT (thread_id, file_path) DO UPDATE SET file_name = EXCLUDED.file_name
    RETURNING * INTO r;
    RETURN r;
  END IF;
  IF p_path IS NULL OR p_path NOT LIKE cid::text || '/' || p_thread::text || '/%' OR p_path LIKE '%..%'
     OR p_size IS NULL OR p_size NOT BETWEEN 1 AND 10485760 OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$'
     OR p_name IS NULL OR length(btrim(p_name)) = 0
     OR p_mime NOT IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic',
       'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
       'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') THEN
    RAISE EXCEPTION 'invalid_file' USING ERRCODE = '22023';
  END IF;
  -- The same file twice on one draft is a mistake and only takes space.
  IF EXISTS (SELECT 1 FROM public.draft_attachments WHERE thread_id = p_thread AND company_id = cid AND kind = 'upload'
             AND content_sha256 = p_sha256) THEN
    RAISE EXCEPTION 'duplicate' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'draft-attachments' AND name = p_path) THEN
    RAISE EXCEPTION 'file_missing' USING ERRCODE = '22023';
  END IF;
  IF COALESCE((SELECT sum(size_bytes) FROM public.draft_attachments WHERE thread_id = p_thread AND company_id = cid AND kind = 'upload'), 0) + p_size > 10485760 THEN
    RAISE EXCEPTION 'too_large' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.draft_attachments(company_id, thread_id, kind, file_path, file_name, mime, size_bytes, content_sha256, added_by)
  VALUES (cid, p_thread, 'upload', p_path, left(btrim(p_name), 200), p_mime, p_size, p_sha256, auth.uid())
  ON CONFLICT (thread_id, file_path) DO UPDATE SET file_name = EXCLUDED.file_name
  RETURNING * INTO r;
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.estim_add_draft_attachment(uuid, uuid, text, text, text, integer, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_add_draft_attachment(uuid, uuid, text, text, text, integer, text, uuid) TO authenticated;

-- 5. When a person's approved reply is created from the draft (estim_prepare_send), its attachments move to the message.
CREATE OR REPLACE FUNCTION public.estim_move_draft_attachments()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d public.drafts;
BEGIN
  IF NEW."from" IS DISTINCT FROM 'vv' OR NEW.delivery_status IS DISTINCT FROM 'sending' OR NEW.approved_by IS NULL
     OR NEW.channel NOT IN ('email', 'wa') THEN
    RETURN NEW;
  END IF;
  SELECT * INTO d FROM public.drafts WHERE thread_id = NEW.thread_id AND company_id = NEW.company_id;
  IF NOT FOUND OR d.text IS DISTINCT FROM NEW.text THEN RETURN NEW; END IF;
  INSERT INTO public.message_attachments(company_id, thread_id, message_id, kind, document_id, file_path, file_name, mime, size_bytes, content_sha256)
  SELECT company_id, thread_id, NEW.id, kind, document_id, file_path, file_name, mime, size_bytes, content_sha256
  FROM public.draft_attachments WHERE thread_id = NEW.thread_id AND company_id = NEW.company_id
  ORDER BY created_at, id
  ON CONFLICT DO NOTHING;
  DELETE FROM public.draft_attachments WHERE thread_id = NEW.thread_id AND company_id = NEW.company_id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.estim_move_draft_attachments() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS move_draft_attachments ON public.messages;
CREATE TRIGGER move_draft_attachments AFTER INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.estim_move_draft_attachments();

-- 6. A message moved to another conversation (merging email threads, "Flytta till nytt ärende") keeps its attachments
-- readable there. When the old conversation has no messages left (a merge), its unsent draft attachments move along
-- instead of being lost with the deleted conversation. AFTER ROW triggers run once the whole UPDATE is done.
CREATE OR REPLACE FUNCTION public.estim_follow_moved_message()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.message_attachments SET thread_id = NEW.thread_id, updated_at = now()
  WHERE message_id = NEW.id AND company_id = NEW.company_id;
  IF NOT EXISTS (SELECT 1 FROM public.messages WHERE thread_id = OLD.thread_id AND company_id = NEW.company_id)
     AND EXISTS (SELECT 1 FROM public.threads WHERE id = NEW.thread_id AND company_id = NEW.company_id) THEN
    -- The same library document on both drafts is kept once.
    DELETE FROM public.draft_attachments s WHERE s.thread_id = OLD.thread_id AND s.company_id = NEW.company_id
      AND EXISTS (SELECT 1 FROM public.draft_attachments t WHERE t.thread_id = NEW.thread_id AND t.file_path = s.file_path);
    UPDATE public.draft_attachments SET thread_id = NEW.thread_id
    WHERE thread_id = OLD.thread_id AND company_id = NEW.company_id;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.estim_follow_moved_message() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS follow_moved_message ON public.messages;
CREATE TRIGGER follow_moved_message AFTER UPDATE OF thread_id ON public.messages
  FOR EACH ROW WHEN (OLD.thread_id IS DISTINCT FROM NEW.thread_id)
  EXECUTE FUNCTION public.estim_follow_moved_message();

-- 7. Daily cleanup (service role, called by /api/public/account-retention while MANUAL_ATTACHMENTS=1): drops unsent
-- draft attachments older than p_draft_days and returns the storage paths to remove: those uploads plus files in the
-- bucket older than p_orphan_hours that no draft or message points at (a failed confirm, a deleted message).
-- Storage objects are removed through the Storage API by the caller; a failed removal is found again the next day.
CREATE OR REPLACE FUNCTION public.estim_draft_attachment_cleanup(p_draft_days integer DEFAULT 30, p_orphan_hours integer DEFAULT 24, p_limit integer DEFAULT 500)
RETURNS TABLE (path text) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_draft_days < 1 OR p_orphan_hours < 1 OR p_limit NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'invalid_arguments' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.draft_attachments WHERE created_at < now() - make_interval(days => p_draft_days);
  RETURN QUERY
    SELECT o.name FROM storage.objects o
    WHERE o.bucket_id = 'draft-attachments' AND o.created_at < now() - make_interval(hours => p_orphan_hours)
      AND NOT EXISTS (SELECT 1 FROM public.draft_attachments d WHERE d.kind = 'upload' AND d.file_path = o.name)
      AND NOT EXISTS (SELECT 1 FROM public.message_attachments m WHERE m.kind = 'upload' AND m.file_path = o.name)
    ORDER BY o.created_at
    LIMIT p_limit;
END $$;
REVOKE ALL ON FUNCTION public.estim_draft_attachment_cleanup(integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_draft_attachment_cleanup(integer, integer, integer) TO service_role;

COMMIT;
