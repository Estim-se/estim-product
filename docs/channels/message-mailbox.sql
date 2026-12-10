-- Receiving mailbox per e-mail (proposal, NOT applied; for review before anyone asks Lovable to apply it from the
-- main project). Follow-up to the server flag MAILBOX_CHANGE_REPLY.
--
-- Why: after a company connects another address, a reply to a mail that came in to the old address cannot continue
-- that mail thread. Today the app learns this only when the provider refuses the send, so the note about the new
-- address and the sentence about the earlier quote are added at send time, unseen by the person approving. With the
-- receiving address stored per mail, the app can compare it with the connected address BEFORE sending and show the
-- note and the quote sentence in the draft, where the company can edit or remove them.
--
-- Only new objects: one table. No existing table, function, trigger or policy is changed.
--   - Written only by the server (service role) when a mail is received, after estim_receive has stored the message.
--   - Read by the company's own signed-in users (RLS through my_company()), never by anon.
--   - A mail received before this table existed has no row: it is treated exactly as today (unknown mailbox).
--   - The row follows its message (same message id when a conversation is merged or split) and goes away with the
--     message or the company.
-- Holds no mail content: only the company's own mailbox address, which its users already see under Kanaler.
--
-- Rollback: DROP TABLE IF EXISTS public.message_mailboxes;

CREATE TABLE IF NOT EXISTS public.message_mailboxes (
  message_id uuid PRIMARY KEY REFERENCES public.messages(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  mailbox_email text NOT NULL CHECK (
    mailbox_email = lower(btrim(mailbox_email)) AND char_length(mailbox_email) BETWEEN 3 AND 320
  ),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS message_mailboxes_company_idx ON public.message_mailboxes(company_id);

-- Grants first, then RLS.
REVOKE ALL ON public.message_mailboxes FROM anon, authenticated;
GRANT SELECT ON public.message_mailboxes TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.message_mailboxes TO service_role;
ALTER TABLE public.message_mailboxes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS message_mailboxes_read ON public.message_mailboxes;
CREATE POLICY message_mailboxes_read ON public.message_mailboxes
  FOR SELECT TO authenticated
  USING (company_id = public.my_company());

-- Check after applying (all three must be true):
--   SELECT to_regclass('public.message_mailboxes') IS NOT NULL AS table_exists,
--          (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.message_mailboxes'::regclass) AS rls_on,
--          NOT has_table_privilege('anon', 'public.message_mailboxes', 'SELECT') AS anon_blocked;
