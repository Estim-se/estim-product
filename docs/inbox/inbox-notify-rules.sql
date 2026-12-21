-- IP-C (flag IP_NOTIFY_RULES, off by default; proposed, not applied): two helpers for the inbox notice worker
-- (src/lib/inbox-notify-worker.server.ts). New objects only; nothing existing changes. Needs docs/inbox/inbox-notify.sql.
-- Rollback: docs/inbox/inbox-notify-rules-rollback.sql. Tests: docs/channels/tests/inbox-notify-rules-sql.test.ts.
--
-- 1. estim_inbox_notify_candidates: the customer messages the worker still has to look at, filtered in SQL (no
--    inbox_notices row yet), newest first and fair across companies: every company's newest message comes before any
--    company's second, so one busy company cannot push the others out of the batch (plan C1.5, DG E4). Used only while
--    IP_NOTIFY_RULES is live for every channel; a missing function (PGRST202/42883) keeps today's read.
-- 2. inbox_notify_locks with estim_inbox_notify_lock / estim_inbox_notify_unlock: one lock per conversation, so two
--    overlapping runs never mail the same conversation twice (plan C2.3). A lock expires by itself (at most 10
--    minutes) and is released only with the token that took it. Missing objects: the worker runs as today (no lock).
-- Only the server (service_role) may use any of it. Safe to run again.
BEGIN;

CREATE OR REPLACE FUNCTION public.estim_inbox_notify_candidates(p_since timestamptz, p_channels text[], p_per_company integer, p_limit integer)
RETURNS TABLE (id uuid, company_id uuid, thread_id uuid, channel text, created_at timestamptz, provider_message_id text, "text" text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id, c.company_id, c.thread_id, c.channel, c.created_at, c.provider_message_id, c.body
  FROM (
    SELECT m.id, m.company_id, m.thread_id, m.channel, m.created_at, m.provider_message_id, m.text AS body,
           row_number() OVER (PARTITION BY m.company_id ORDER BY m.created_at DESC, m.id) AS n
    FROM public.messages m
    WHERE m."from" = 'kund' AND m.channel = ANY (p_channels) AND m.created_at >= p_since
      AND NOT EXISTS (SELECT 1 FROM public.inbox_notices i WHERE i.message_id = m.id)
  ) c
  WHERE c.n <= greatest(1, least(coalesce(p_per_company, 100), 500))
  ORDER BY c.n, c.created_at DESC, c.id
  LIMIT greatest(1, least(coalesce(p_limit, 500), 2000))
$$;
REVOKE ALL ON FUNCTION public.estim_inbox_notify_candidates(timestamptz, text[], integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_inbox_notify_candidates(timestamptz, text[], integer, integer) TO service_role;

CREATE TABLE IF NOT EXISTS public.inbox_notify_locks (
  key text PRIMARY KEY CHECK (length(key) BETWEEN 1 AND 200),
  token uuid NOT NULL,
  locked_until timestamptz NOT NULL
);
ALTER TABLE public.inbox_notify_locks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inbox_notify_locks FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.inbox_notify_locks TO service_role;

-- Takes every free (or expired) key for p_seconds (10-600) and returns the keys it took.
CREATE OR REPLACE FUNCTION public.estim_inbox_notify_lock(p_keys text[], p_seconds integer, p_token uuid)
RETURNS SETOF text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.inbox_notify_locks AS l (key, token, locked_until)
  SELECT DISTINCT k, p_token, now() + make_interval(secs => greatest(10, least(coalesce(p_seconds, 120), 600)))
  FROM unnest(p_keys) AS k
  WHERE p_token IS NOT NULL AND k IS NOT NULL AND length(k) BETWEEN 1 AND 200
  ON CONFLICT (key) DO UPDATE SET token = EXCLUDED.token, locked_until = EXCLUDED.locked_until
    WHERE l.locked_until < now()
  RETURNING l.key
$$;
REVOKE ALL ON FUNCTION public.estim_inbox_notify_lock(text[], integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_inbox_notify_lock(text[], integer, uuid) TO service_role;

-- Releases the keys this token holds, and clears locks that expired more than an hour ago.
CREATE OR REPLACE FUNCTION public.estim_inbox_notify_unlock(p_keys text[], p_token uuid)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  DELETE FROM public.inbox_notify_locks
  WHERE (key = ANY (p_keys) AND token = p_token) OR locked_until < now() - interval '1 hour'
$$;
REVOKE ALL ON FUNCTION public.estim_inbox_notify_unlock(text[], uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_inbox_notify_unlock(text[], uuid) TO service_role;

COMMIT;

-- Check afterwards:
--   SELECT count(*) FROM public.estim_inbox_notify_candidates(now() - interval '1 hour', ARRAY['email','wa','form'], 100, 500);
--   SELECT * FROM public.inbox_notify_locks;   -- empty or a few rows younger than 10 minutes
