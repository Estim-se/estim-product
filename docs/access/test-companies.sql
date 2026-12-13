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
--
-- feature_tests holds the ticks on the admin page "Tester": a row means that implementation is on for that one test
-- company, the company of the platform admin who ticked it; other test companies and every customer company are
-- unaffected. It only matters for a flag whose secret is not set: `live` and `off` are set in Lovable → Secrets and
-- never written here, so nobody can make something visible to every customer from the page. The names, groups and
-- dates the page sorts by live in code (FEATURE_FLAGS); the database stores only which names are ticked where.
-- A tick refers to its test company's mark, so removing the mark (or the company) removes its ticks. Members read
-- their own active company's ticks (so their workspace knows what is on); others read nothing. Only
-- estim_set_feature_test writes, for a platform admin and only in their own active test company, through the
-- service role.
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

CREATE TABLE IF NOT EXISTS public.feature_tests (
  company_id uuid NOT NULL REFERENCES public.test_companies(company_id) ON DELETE CASCADE,
  flag text NOT NULL CHECK (flag ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  enabled_by uuid NOT NULL,
  enabled_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, flag)
);

REVOKE ALL ON public.feature_tests FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.feature_tests TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.feature_tests TO service_role;
ALTER TABLE public.feature_tests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS feature_tests_test_company ON public.feature_tests;
CREATE POLICY feature_tests_test_company ON public.feature_tests FOR SELECT TO authenticated
  USING (company_id = public.my_company());

-- Ticks (enabled = true) or unticks one name in the calling admin's own active test company; answers whether anything
-- changed. The company comes from the admin's membership, never from input; the name list is checked in code.
CREATE OR REPLACE FUNCTION public.estim_set_feature_test(actor uuid, feature text, enabled boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE cid uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.platform_admins WHERE user_id = actor) THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF feature IS NULL OR feature !~ '^[A-Z][A-Z0-9_]{0,63}$' OR enabled IS NULL THEN RAISE EXCEPTION 'Invalid feature'; END IF;
  SELECT m.company_id INTO cid FROM public.company_members m
    JOIN public.test_companies t ON t.company_id = m.company_id
    JOIN public.companies c ON c.id = m.company_id AND c.active
    WHERE m.user_id = actor;
  IF cid IS NULL THEN RAISE EXCEPTION 'No test company'; END IF;
  IF enabled THEN
    INSERT INTO public.feature_tests (company_id, flag, enabled_by) VALUES (cid, feature, actor) ON CONFLICT (company_id, flag) DO NOTHING;
  ELSE
    DELETE FROM public.feature_tests WHERE company_id = cid AND flag = feature;
  END IF;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.estim_set_feature_test(uuid, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_set_feature_test(uuid, text, boolean) TO service_role;

COMMIT;
