-- Rollback of docs/channels/person-draft-keep.sql. Removes the trigger, the three functions and the table; held texts
-- not yet chosen are lost. Drafts and messages are untouched.
-- Also covers docs/channels/person-draft-keep-warnings.sql, since dropping the table and functions removes its changes too.
BEGIN;
DROP TRIGGER IF EXISTS keep_person_draft ON public.drafts;
DROP FUNCTION IF EXISTS public.estim_draft_hold_keep(uuid);
DROP FUNCTION IF EXISTS public.estim_draft_hold_choose(uuid, text);
DROP FUNCTION IF EXISTS public.estim_keep_person_draft();
DROP TABLE IF EXISTS public.draft_person_holds;
COMMIT;
