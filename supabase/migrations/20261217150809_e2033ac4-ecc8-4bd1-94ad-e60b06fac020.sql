-- JOB_BANK (plan items 22 and 19): the work a company does and does not do. Proposed; apply from the main project.
-- Rollback: docs/channels/job-bank-rollback.sql. Only a new table; nothing existing is changed.
--
-- Rows come from the craftsman's own answers above the draft ("Ja" saves a yes, "Nej, aldrig" a no; "Inte just nu"
-- a no with ask_again_at 30 days ahead), from "Vi gör inte detta" in the price box, and from Inställningar. Work in the price list is always work the company does and is not stored here.
-- interpret-request reads the table with the service role (supabase/functions/_shared/job-bank.ts); a missing table
-- means the flag does nothing.

CREATE TABLE IF NOT EXISTS public.company_job_bank (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL DEFAULT public.my_company() REFERENCES public.companies(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 200),
  does boolean NOT NULL,
  -- "Inte just nu": a no that lasts until this time; afterwards the craftsman is asked again. NULL: no end.
  ask_again_at timestamptz CHECK (ask_again_at IS NULL OR NOT does),
  -- 'svar': answered above a draft; 'manuell': added in settings; 'offert', 'mejl': reserved for imports (plan item 23).
  source text NOT NULL DEFAULT 'svar' CHECK (source IN ('svar', 'manuell', 'offert', 'mejl')),
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS company_job_bank_name ON public.company_job_bank (company_id, lower(btrim(name)));

ALTER TABLE public.company_job_bank ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS company_job_bank_company ON public.company_job_bank;
CREATE POLICY company_job_bank_company ON public.company_job_bank
  FOR ALL TO authenticated
  USING (company_id = public.my_company())
  WITH CHECK (company_id = public.my_company());

REVOKE ALL ON public.company_job_bank FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_job_bank TO authenticated;
GRANT ALL ON public.company_job_bank TO service_role;
