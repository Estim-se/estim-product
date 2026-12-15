-- Rollback of docs/channels/case-receive-new.sql. Removes only its two functions; cases and jobs they created stay.
BEGIN;
DROP FUNCTION IF EXISTS public.estim_case_queue_job(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.estim_case_receive_new(uuid, jsonb, uuid);
COMMIT;
