-- PROPOSAL ONLY. Turn ONGOING_LIST off and review before rollback.
-- Removes only the ticks of the list "Pågående", never messages, threads or drafts.
DROP FUNCTION IF EXISTS public.estim_ongoing_close(uuid,text);
DROP TABLE IF EXISTS public.thread_ongoing_closed;
