-- Test companies (flag TEST_COMPANY, off by default; the flag states are read in
-- supabase/functions/_shared/feature-flag.ts).
-- A test company is an ordinary company with a row here. An implementation whose flag is in the state `test` is on
-- for the members of these companies only, so it can be tried in the live app while every other company keeps
-- today's behaviour.
-- Only new objects: one table and one function. The server writes with the service role only (RLS on; one read
-- policy, so a member learns whether their own company is a test company). The row goes away with its company:
-- estim_admin_delete_company sweeps every table with a company_id column, and the reference removes it as well.
--
-- estim_create_test_company creates the company, its row here and the calling platform admin's membership as owner
-- in one transaction, so a failed step can never leave the admin owner of an ordinary company. Only a platform admin
-- without a company can run it; the standard moments are added by the app afterwards, as for other companies.
-- One transaction; safe to run again. Undo: docs/access/test-companies-rollback.sql.

BEGIN;

CREATE TABLE IF NOT EXISTS public.test_companies (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Grants first, then RLS: a member reads the row of their own company; nobody writes without the service role.
REVOKE ALL ON public.test_companies FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.test_companies TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.test_companies TO service_role;
ALTER TABLE public.test_companies ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS test_companies_own ON public.test_companies;
CREATE POLICY test_companies_own ON public.test_companies FOR SELECT TO authenticated
  USING (company_id = public.my_company());

CREATE OR REPLACE FUNCTION public.estim_create_test_company(actor uuid, company_name text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE cid uuid;
BEGIN
  -- The admin's row stays locked until the end, so two calls by the same admin cannot both pass the next check.
  PERFORM 1 FROM public.platform_admins WHERE user_id = actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF EXISTS (SELECT 1 FROM public.company_members WHERE user_id = actor) THEN RAISE EXCEPTION 'Already a member'; END IF;
  IF company_name IS NULL OR btrim(company_name) = '' THEN RAISE EXCEPTION 'Invalid name'; END IF;
  cid := gen_random_uuid();
  INSERT INTO public.companies (id, name, inbound_address, created_by)
    VALUES (cid, btrim(company_name), cid::text || '@in.estim.se', actor);
  INSERT INTO public.test_companies (company_id, created_by) VALUES (cid, actor);
  INSERT INTO public.company_members (company_id, user_id, role) VALUES (cid, actor, 'ägare');
  INSERT INTO public.audit_log (company_id, user_id, event, "after") VALUES
    (cid, actor, 'Företag skapat', jsonb_build_object('name', btrim(company_name))),
    (cid, actor, 'Testföretag skapat', '{}'::jsonb);
  RETURN cid;
END $$;
REVOKE ALL ON FUNCTION public.estim_create_test_company(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_create_test_company(uuid, text) TO service_role;

COMMIT;
