-- Standalone SMS, phase 1: persistence for src/lib/sms (PROPOSAL, NOT APPLIED; reviewed first, then applied by
-- Lovable). Only new tables, as AGENTS.md requires. Written only by the server (service role); members read their own
-- company's rows through my_company(). No existing table, function or policy changes. Idempotent.

-- A company's SMS sender numbers. A number can belong to only one company (global unique), so a shared sender is
-- impossible at the database level, whether or not a row is active.
CREATE TABLE IF NOT EXISTS public.sms_senders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  sender_e164 text NOT NULL CHECK (sender_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sender_e164)
);
CREATE INDEX IF NOT EXISTS sms_senders_company_idx ON public.sms_senders (company_id);

-- Outbound ledger: one row per outgoing message (message_id), whatever idempotency key a caller supplies.
CREATE TABLE IF NOT EXISTS public.sms_outbound (
  message_id uuid PRIMARY KEY,
  idempotency_key uuid NOT NULL UNIQUE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  thread_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider ~ '^[a-z0-9_]{1,40}$'),
  sender_e164 text NOT NULL,
  recipient_e164 text NOT NULL,
  state text NOT NULL CHECK (state IN ('reserved','blocked','submitted','uncertain','accepted','sent','delivered','failed')),
  provider_message_id text CHECK (provider_message_id IS NULL OR length(provider_message_id) BETWEEN 1 AND 200),
  error_code text CHECK (error_code IS NULL OR error_code ~ '^[A-Za-z0-9_.-]{1,60}$'),
  submitted_at timestamptz,
  last_status_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- An accepted, sent or delivered message always carries the provider's id: estim never assumes acceptance.
  CHECK (state NOT IN ('accepted','sent','delivered') OR provider_message_id IS NOT NULL),
  FOREIGN KEY (company_id, thread_id) REFERENCES public.threads(company_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS sms_outbound_provider_message_uq ON public.sms_outbound (provider, provider_message_id) WHERE provider_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS sms_outbound_unresolved_idx ON public.sms_outbound (provider, state) WHERE state IN ('submitted','uncertain');
CREATE INDEX IF NOT EXISTS sms_outbound_company_idx ON public.sms_outbound (company_id, thread_id);

-- Authenticated callbacks that arrived before their message could be matched; applied once the provider id is known.
CREATE TABLE IF NOT EXISTS public.sms_deferred_callbacks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  provider_message_id text NOT NULL,
  client_reference uuid,
  status text NOT NULL CHECK (status IN ('accepted','sent','delivered','failed','undelivered')),
  occurred_at timestamptz NOT NULL,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_message_id, status, occurred_at)
);

ALTER TABLE public.sms_senders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sms_outbound ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sms_deferred_callbacks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sms_senders, public.sms_outbound, public.sms_deferred_callbacks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.sms_senders, public.sms_outbound, public.sms_deferred_callbacks TO service_role;
GRANT SELECT ON public.sms_senders, public.sms_outbound TO authenticated;
DROP POLICY IF EXISTS sms_senders_read ON public.sms_senders;
CREATE POLICY sms_senders_read ON public.sms_senders FOR SELECT TO authenticated USING (company_id = public.my_company());
DROP POLICY IF EXISTS sms_outbound_read ON public.sms_outbound;
CREATE POLICY sms_outbound_read ON public.sms_outbound FOR SELECT TO authenticated USING (company_id = public.my_company());
-- sms_deferred_callbacks has no policy: provider data, server only.
