-- Rollback of docs/channels/send-with-warnings.sql.
-- Drops the function the app calls only while SEND_WITH_WARNINGS is on for the thread's channel. Without the function
-- the app keeps today's lock, so nothing else has to be undone. Idempotent.
DROP FUNCTION IF EXISTS public.estim_prepare_send_reviewed(uuid);
