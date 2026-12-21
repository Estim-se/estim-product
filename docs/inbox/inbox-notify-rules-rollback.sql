-- Rollback of docs/inbox/inbox-notify-rules.sql (IP-C). The worker goes back to today's read and runs without locks
-- by itself (a missing function is handled as "not applied"). Turn IP_NOTIFY_RULES off first if it is live.
BEGIN;
DROP FUNCTION IF EXISTS public.estim_inbox_notify_unlock(text[], uuid);
DROP FUNCTION IF EXISTS public.estim_inbox_notify_lock(text[], integer, uuid);
DROP TABLE IF EXISTS public.inbox_notify_locks;
DROP FUNCTION IF EXISTS public.estim_inbox_notify_candidates(timestamptz, text[], integer, integer);
COMMIT;
