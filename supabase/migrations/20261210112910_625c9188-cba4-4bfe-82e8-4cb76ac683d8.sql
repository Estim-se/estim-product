
-- Receiving mailbox per e-mail. Follow-up to the server flag MAILBOX_CHANGE_REPLY.

-- Only new objects: one table. No existing table, function, trigger or policy is changed.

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

