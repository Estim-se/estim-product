-- Invitee names (server flag INVITEE_NAMES, off by default). The name typed when someone is invited (company settings
-- and both onboarding wizards), offered as the editable display name when the invited person creates the account.
-- Only new objects: one table, written and read by the server with the service role only (RLS on, no policies).
-- A resend copies the name to the new invitation; the row goes away with its invitation or company.

CREATE TABLE IF NOT EXISTS public.company_invitee_names (
  invitation_id uuid PRIMARY KEY REFERENCES public.company_invitations(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS company_invitee_names_company_idx ON public.company_invitee_names(company_id);

-- Grants first, then RLS (no policies: only service_role reaches the table).
REVOKE ALL ON public.company_invitee_names FROM anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.company_invitee_names TO service_role;
ALTER TABLE public.company_invitee_names ENABLE ROW LEVEL SECURITY;
