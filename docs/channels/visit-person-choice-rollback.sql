-- PROPOSAL ONLY. Disable VISIT_PERSON_CHOICE and review before rollback.
-- This removes only the new visit decisions, never thread interpretation, drafts or messages.
DROP FUNCTION IF EXISTS public.estim_visit_person_reject(uuid,text,text,jsonb,text);
DROP TABLE IF EXISTS public.visit_person_choices;