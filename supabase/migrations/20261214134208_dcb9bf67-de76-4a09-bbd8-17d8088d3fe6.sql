-- A held draft also keeps its warnings, the lines shown above the draft (for example a price note). Runs after
-- docs/channels/person-draft-keep.sql (applied as migration 20261214120900) and changes only the objects that file
-- created. The keep_person_draft trigger itself, drafts, messages, the receive functions and the app are not changed.
--
-- person-draft-keep.sql copies a draft's text to draft_person_holds before a customer message empties the draft, but
-- not the draft's warnings, so they were lost when the held text was put back. What changes:
--   1. draft_person_holds.warnings jsonb NOT NULL DEFAULT '[]'::jsonb with draft_person_holds_warnings_check
--      (jsonb_typeof(warnings) = 'array'). Each is added only when it is not there yet; a hold made before this file
--      gets '[]', because its warnings were never saved.
--   2. estim_keep_person_draft: the copy also takes the draft's warnings, OLD.warnings coalesced to '[]'::jsonb (NULL
--      or not an array), so the check can never fail a receive. A later copy replaces the held warnings and still
--      clears the suggestion (ai_text, ai_warnings, ai_at).
--   3. estim_draft_hold_choose: 'person' puts the held text and its warnings back (edited true); 'ai' takes the
--      suggestion with ai_warnings and 'discard' only removes the hold, both as today.
--   4. estim_draft_hold_keep: also copies the draft's current warnings, so 'person' puts them back too.
-- Signatures, SECURITY DEFINER, SET search_path = public and the grants and revokes are exactly those of the first
-- file (the grant lines below repeat them). The three bodies are the first file's text with only the edits listed in
-- docs/channels/tests/person-draft-keep-warnings-sql.test.ts.
--
-- Preflight: stops unless draft_person_holds and the three functions exist and each function has the body of the
-- reviewed person-draft-keep.sql or the one this file installs (md5 of the body without CR, as
-- docs/channels/autoreply-price-guard.sql explains; the test proves the first three are the bodies in that file). A
-- body that differs stops the file. A second run is safe: it finds this file's bodies, adds the column and the check
-- only when they are missing and writes the functions with the same text and grants, so the catalog is unchanged.
--   estim_keep_person_draft  (person-draft-keep.sql)  f922be9f7fb2531eaa817187f0852d44
--   estim_keep_person_draft  (this file)              7ed76fe79b14e40430bca1813ae1c8bd
--   estim_draft_hold_choose  (person-draft-keep.sql)  bdac1cb3e56e4b490329624f86e2f4ab
--   estim_draft_hold_choose  (this file)              31970091bae16a0af2a624746832c37c
--   estim_draft_hold_keep    (person-draft-keep.sql)  1ade0ec3c624d732abf235277204e53e
--   estim_draft_hold_keep    (this file)              8141a466396f292db7c06dcaacbeba03
--
-- The ALTER TABLE takes a short exclusive lock on draft_person_holds and gives existing rows '[]' without rewriting
-- them. Undo: docs/channels/person-draft-keep-rollback.sql drops the trigger, the three functions and the table, so it
-- covers this file too. One transaction.

BEGIN;

DO $pre$
DECLARE
  keep_sum text; choose_sum text; hold_keep_sum text;
BEGIN
  IF to_regclass('public.draft_person_holds') IS NULL THEN
    RAISE EXCEPTION 'draft_person_holds is missing: apply docs/channels/person-draft-keep.sql first';
  END IF;
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO keep_sum FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.estim_keep_person_draft()');
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO choose_sum FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.estim_draft_hold_choose(uuid,text)');
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO hold_keep_sum FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.estim_draft_hold_keep(uuid)');
  IF keep_sum IS NULL THEN
    RAISE EXCEPTION 'estim_keep_person_draft is missing: apply docs/channels/person-draft-keep.sql first';
  END IF;
  IF choose_sum IS NULL THEN
    RAISE EXCEPTION 'estim_draft_hold_choose is missing: apply docs/channels/person-draft-keep.sql first';
  END IF;
  IF hold_keep_sum IS NULL THEN
    RAISE EXCEPTION 'estim_draft_hold_keep is missing: apply docs/channels/person-draft-keep.sql first';
  END IF;
  IF keep_sum NOT IN ('f922be9f7fb2531eaa817187f0852d44', '7ed76fe79b14e40430bca1813ae1c8bd') THEN
    RAISE EXCEPTION 'estim_keep_person_draft differs from the expected version (%); stop and compare before applying', keep_sum;
  END IF;
  IF choose_sum NOT IN ('bdac1cb3e56e4b490329624f86e2f4ab', '31970091bae16a0af2a624746832c37c') THEN
    RAISE EXCEPTION 'estim_draft_hold_choose differs from the expected version (%); stop and compare before applying', choose_sum;
  END IF;
  IF hold_keep_sum NOT IN ('1ade0ec3c624d732abf235277204e53e', '8141a466396f292db7c06dcaacbeba03') THEN
    RAISE EXCEPTION 'estim_draft_hold_keep differs from the expected version (%); stop and compare before applying', hold_keep_sum;
  END IF;
END $pre$;

ALTER TABLE public.draft_person_holds
  ADD COLUMN IF NOT EXISTS warnings jsonb NOT NULL DEFAULT '[]'::jsonb;

DO $chk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conrelid = 'public.draft_person_holds'::regclass AND conname = 'draft_person_holds_warnings_check') THEN
    ALTER TABLE public.draft_person_holds
      ADD CONSTRAINT draft_person_holds_warnings_check CHECK (jsonb_typeof(warnings) = 'array');
  END IF;
END $chk$;

CREATE OR REPLACE FUNCTION public.estim_keep_person_draft() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF btrim(OLD.text) <> '' AND NOT NEW.edited AND NEW.text IS DISTINCT FROM OLD.text
     AND EXISTS (SELECT 1 FROM public.messages m
                 WHERE m.company_id = OLD.company_id AND m.thread_id = OLD.thread_id AND m."from" = 'kund' AND m.created_at = now()) THEN
    INSERT INTO public.draft_person_holds(thread_id, company_id, person_text, by_person, held_at, warnings)
      VALUES (OLD.thread_id, OLD.company_id, left(OLD.text, 20000), OLD.edited, now(),
              CASE WHEN jsonb_typeof(OLD.warnings) = 'array' THEN OLD.warnings ELSE '[]'::jsonb END)
    ON CONFLICT (thread_id) DO UPDATE
      SET person_text = EXCLUDED.person_text, by_person = EXCLUDED.by_person, held_at = EXCLUDED.held_at,
          warnings = EXCLUDED.warnings, ai_text = NULL, ai_warnings = '[]'::jsonb, ai_at = NULL;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.estim_keep_person_draft() FROM PUBLIC, anon, authenticated;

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
      warnings = CASE WHEN keep = 'person' THEN h.warnings ELSE h.ai_warnings END
      WHERE thread_id = tid AND company_id = cid;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'no_draft'); END IF;
  END IF;
  DELETE FROM public.draft_person_holds WHERE thread_id = tid AND company_id = cid;
  RETURN jsonb_build_object('ok', true, 'kept', keep);
END $$;
REVOKE ALL ON FUNCTION public.estim_draft_hold_choose(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_draft_hold_choose(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.estim_draft_hold_keep(tid uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  cid uuid := public.my_company();
  current_text text;
  current_warnings jsonb;
BEGIN
  IF cid IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'invalid'); END IF;
  PERFORM 1 FROM public.threads WHERE id = tid AND company_id = cid FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'invalid'); END IF;
  SELECT text, warnings INTO current_text, current_warnings FROM public.drafts WHERE thread_id = tid AND company_id = cid;
  IF current_text IS NULL OR btrim(current_text) = '' THEN RETURN jsonb_build_object('ok', false, 'reason', 'empty'); END IF;
  INSERT INTO public.draft_person_holds(thread_id, company_id, person_text, by_person, held_at, warnings)
    VALUES (tid, cid, left(current_text, 20000), true, now(),
            CASE WHEN jsonb_typeof(current_warnings) = 'array' THEN current_warnings ELSE '[]'::jsonb END)
  ON CONFLICT (thread_id) DO UPDATE
    SET person_text = EXCLUDED.person_text, by_person = true, held_at = EXCLUDED.held_at,
        warnings = EXCLUDED.warnings, ai_text = NULL, ai_warnings = '[]'::jsonb, ai_at = NULL;
  RETURN jsonb_build_object('ok', true);
END $$;
REVOKE ALL ON FUNCTION public.estim_draft_hold_keep(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_draft_hold_keep(uuid) TO authenticated;

COMMIT;
