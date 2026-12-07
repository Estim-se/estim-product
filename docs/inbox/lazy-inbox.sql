-- Inbox: read only what the inbox, Hem and Offerter show at once (server flag LAZY_INBOX, off by default).
-- With the flag on, loadWorkspace reads these three functions instead of every message, every quote version and the
-- whole audit log; an opened conversation, quote history or event list is read when it is opened
-- (src/lib/thread-history.functions.ts). The AI and every server flow keep reading the full history themselves.
--
-- New functions only: no table, column, policy or trigger changes. SECURITY INVOKER, so every row is read under the
-- caller's own RLS; the explicit company filter only lets the company_id indexes be used. Safe to run again.
-- Until this file is applied, loadWorkspace falls back to the full read even with the flag on.

-- 1. The messages the lists and cards need, per conversation:
--    the latest visible message (card text, status), the latest one that is not a system notice (whether the AI may
--    draft), the latest customer message ("Mottaget" on Hem),
--    the latest outgoing message in any delivery state (delivery errors and "skickat"), the latest visible message per
--    channel (the channels a conversation used) and the latest visible message carrying a quote ("Offert ..."
--    attachment: quote sent, sent date and channel). Visible means delivered, or carrying a sent library document,
--    exactly as the browser shows messages.
CREATE OR REPLACE FUNCTION public.estim_workspace_messages()
RETURNS SETOF public.messages
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH me AS (SELECT public.my_company() AS cid),
  m AS (
    SELECT msg.id, msg.thread_id, msg."from", msg.channel, msg.sent_at, msg.created_at,
      msg.delivery_status = 'sent' AS delivered,
      (msg.delivery_status = 'sent' OR EXISTS (
         SELECT 1 FROM public.company_document_deliveries d
         WHERE d.message_id = msg.id AND d.company_id = msg.company_id AND d.state = 'sent')) AS visible,
      EXISTS (
         SELECT 1 FROM jsonb_array_elements_text(
           CASE WHEN jsonb_typeof(msg.attachments) = 'array' THEN msg.attachments ELSE '[]'::jsonb END) a
         WHERE a LIKE 'Offert%') AS has_quote
    FROM public.messages msg
    WHERE msg.company_id = (SELECT cid FROM me)
  ),
  picked AS (
    (SELECT DISTINCT ON (thread_id) id FROM m WHERE visible
       ORDER BY thread_id, sent_at DESC, created_at DESC, id DESC)
    UNION
    -- Whether the AI may draft depends on the latest message that is not a system notice.
    (SELECT DISTINCT ON (thread_id) id FROM m WHERE visible AND "from" NOT IN ('sys', 'system')
       ORDER BY thread_id, sent_at DESC, created_at DESC, id DESC)
    UNION
    (SELECT DISTINCT ON (thread_id) id FROM m WHERE visible AND "from" = 'kund'
       ORDER BY thread_id, sent_at DESC, created_at DESC, id DESC)
    UNION
    (SELECT DISTINCT ON (thread_id) id FROM m WHERE "from" IN ('vv', 'ai')
       ORDER BY thread_id, sent_at DESC, created_at DESC, id DESC)
    UNION
    (SELECT DISTINCT ON (thread_id, channel) id FROM m WHERE visible
       ORDER BY thread_id, channel, sent_at DESC, created_at DESC, id DESC)
    UNION
    (SELECT DISTINCT ON (thread_id) id FROM m WHERE visible AND has_quote
       ORDER BY thread_id, sent_at DESC, created_at DESC, id DESC)
    UNION
    -- Offerter's "skickad <date> via <channel>" reads the latest delivered quote message.
    (SELECT DISTINCT ON (thread_id) id FROM m WHERE delivered AND has_quote
       ORDER BY thread_id, sent_at DESC, created_at DESC, id DESC)
  )
  SELECT msg.* FROM public.messages msg
  WHERE msg.company_id = (SELECT cid FROM me) AND msg.id IN (SELECT id FROM picked)
  ORDER BY msg.sent_at, msg.created_at, msg.id
$$;

-- 2. The latest version of each conversation's quote. Older versions are read when the quote's history is opened.
CREATE OR REPLACE FUNCTION public.estim_workspace_quotes()
RETURNS SETOF public.quotes
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT latest.* FROM (
    SELECT DISTINCT ON (q.thread_id) q.*
    FROM public.quotes q
    WHERE q.company_id = public.my_company()
    ORDER BY q.thread_id, q.version DESC, q.created_at DESC
  ) latest
  ORDER BY latest.version DESC, latest.created_at DESC
$$;

-- 3. The audit rows the lists need, in the slim shape loadWorkspace already uses: per conversation the latest event
--    (the "Senast" column) and the latest "Jobb markerat som vunnet" ("Vunnet i <månad>"). A conversation's whole
--    timeline and Inställningar → Händelser are read when they are opened.
CREATE OR REPLACE FUNCTION public.estim_workspace_audit()
RETURNS TABLE (id uuid, created_at timestamptz, event text, actor_name text, approved_name text, thread_id text)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH a AS (
    SELECT l.id, l.created_at, l.event, l.actor_name, l.approved_name, l."after"->>'thread_id' AS thread_id
    FROM public.audit_log l
    WHERE l.company_id = public.my_company() AND l."after"->>'thread_id' IS NOT NULL
  ),
  picked AS (
    (SELECT DISTINCT ON (thread_id) id FROM a ORDER BY thread_id, created_at DESC, id DESC)
    UNION
    (SELECT DISTINCT ON (thread_id) id FROM a WHERE event = 'Jobb markerat som vunnet'
       ORDER BY thread_id, created_at DESC, id DESC)
  )
  SELECT a.id, a.created_at, a.event, a.actor_name, a.approved_name, a.thread_id
  FROM a WHERE a.id IN (SELECT id FROM picked)
  ORDER BY a.created_at DESC, a.id DESC
$$;

REVOKE ALL ON FUNCTION public.estim_workspace_messages() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.estim_workspace_quotes() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.estim_workspace_audit() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_workspace_messages() TO authenticated;
GRANT EXECUTE ON FUNCTION public.estim_workspace_quotes() TO authenticated;
GRANT EXECUTE ON FUNCTION public.estim_workspace_audit() TO authenticated;
