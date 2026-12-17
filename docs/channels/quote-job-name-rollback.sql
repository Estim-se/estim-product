-- PROPOSAL ONLY. Review before rollback.
-- Removes only the names people gave quotes; sent quotes keep the name they were sent with.
DROP FUNCTION IF EXISTS public.estim_quote_job_name(uuid,text);
DROP TABLE IF EXISTS public.quote_job_names;
