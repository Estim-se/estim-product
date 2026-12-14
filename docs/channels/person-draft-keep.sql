-- A craftsman's own draft is never lost when the customer writes again (plan phase 4b; app flag PERSON_DRAFT_KEEP,
-- parts email and whatsapp; nothing reads the new table until the flag is built).
--
-- Today estim_receive, estim_receive_email (and the proposed estim_case_receive) empty the draft when a customer
-- message arrives (text = '', edited = false), so a draft a person wrote or edited is gone before the AI writes a new
-- one. This file adds, as new objects only, a copy of that text taken in the same transaction:
--
-- draft_person_holds: one row per thread with the person's text and when it was held, plus the AI's new suggestion
--   (written by write-reply with the flag on) so the person can choose. Members of the company may read it; it is
--   written only by the trigger, the service role and estim_draft_hold_choose.
-- Trigger keep_person_draft (BEFORE UPDATE ON drafts): when an edited, non-empty draft is about to lose its text to a
--   non-edited one and a customer message was inserted in the same transaction (messages.created_at = now(), the
--   transaction time), it copies the person's text to draft_person_holds. It never changes the update itself, so with
--   the flag off everything behaves exactly as today. Sending (estim_prepare_send inserts a company message, not a
--   customer one), AI rewrites, merges and the person's own saves are not copied.
-- estim_draft_hold_choose(tid, keep), signed-in members: 'person' puts the held text back, 'ai' takes the AI's
--   suggestion; either way the draft is marked edited (a person chose it) and the hold is removed. 'discard' only
--   removes the hold.
--
-- Undo: docs/channels/person-draft-keep-rollback.sql. One transaction.

BEGIN;

CREATE TABLE IF NOT EXISTS public.draft_person_holds (
  thread_id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  person_text text NOT NULL CHECK (length(btrim(person_text)) BETWEEN 1 AND 20000),
  held_at timestamptz NOT NULL DEFAULT now(),
  ai_text text CHECK (ai_text IS NULL OR length(ai_text) <= 20000),
  ai_warnings jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(ai_warnings) = 'array'),
  ai_at timestamptz,
  FOREIGN KEY (company_id, thread_id) REFERENCES public.threads(company_id, id) ON DELETE CASCADE
);
ALTER TABLE public.draft_person_holds ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS draft_person_holds_read ON public.draft_person_holds;
CREATE POLICY draft_person_holds_read ON public.draft_person_holds FOR SELECT TO authenticated
  USING (company_id = public.my_company());
REVOKE ALL ON public.draft_person_holds FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.draft_person_holds TO authenticated;
GRANT ALL ON public.draft_person_holds TO service_role;

CREATE OR REPLACE FUNCTION public.estim_keep_person_draft() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF OLD.edited AND btrim(OLD.text) <> '' AND NOT NEW.edited AND NEW.text IS DISTINCT FROM OLD.text
     AND EXISTS (SELECT 1 FROM public.messages m
                 WHERE m.company_id = OLD.company_id AND m.thread_id = OLD.thread_id AND m."from" = 'kund' AND m.created_at = now()) THEN
    INSERT INTO public.draft_person_holds(thread_id, company_id, person_text, held_at)
      VALUES (OLD.thread_id, OLD.company_id, left(OLD.text, 20000), now())
    ON CONFLICT (thread_id) DO UPDATE
      SET person_text = EXCLUDED.person_text, held_at = EXCLUDED.held_at, ai_text = NULL, ai_warnings = '[]'::jsonb, ai_at = NULL;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.estim_keep_person_draft() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS keep_person_draft ON public.drafts;
CREATE TRIGGER keep_person_draft BEFORE UPDATE ON public.drafts
  FOR EACH ROW EXECUTE FUNCTION public.estim_keep_person_draft();

CREATE OR REPLACE FUNCTION public.estim_draft_hold_choose(tid uuid, keep text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  cid uuid := public.my_company();
  h public.draft_person_holds;
  chosen text;
BEGIN
  IF cid IS NULL OR keep NOT IN ('person', 'ai', 'discard') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid');
  END IF;
  PERFORM 1 FROM public.threads WHERE id = tid AND company_id = cid FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'invalid'); END IF;
  SELECT * INTO h FROM public.draft_person_holds WHERE thread_id = tid AND company_id = cid;
  IF h.thread_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'no_hold'); END IF;
  IF keep = 'ai' AND h.ai_text IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'no_suggestion'); END IF;

  IF keep <> 'discard' THEN
    chosen := CASE WHEN keep = 'person' THEN h.person_text ELSE h.ai_text END;
    UPDATE public.drafts SET text = chosen, edited = true,
      warnings = CASE WHEN keep = 'ai' THEN h.ai_warnings ELSE warnings END
      WHERE thread_id = tid AND company_id = cid;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'no_draft'); END IF;
  END IF;
  DELETE FROM public.draft_person_holds WHERE thread_id = tid AND company_id = cid;
  RETURN jsonb_build_object('ok', true, 'kept', keep);
END $$;
REVOKE ALL ON FUNCTION public.estim_draft_hold_choose(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_draft_hold_choose(uuid, text) TO authenticated;

COMMIT;
