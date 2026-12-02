-- Company onboarding, step 1 of 4 (database only).
-- Adds three new tables and three new functions. No existing table, function or policy is changed.
-- Apply as one migration. Rollback at the bottom.

BEGIN;

-- 1. Customer-visible staged onboarding (one row per company)
CREATE TABLE public.company_onboarding (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','ready_for_customer','in_progress','approved','applied')),
  finish_mode text NULL CHECK (finish_mode IN ('customer_approves','approved_on_phone')),
  draft jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(draft) = 'object'),
  steps jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(steps) = 'object'),
  prepared_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at timestamptz NULL,
  phone_approval_note text NULL CHECK (phone_approval_note IS NULL OR length(phone_approval_note) <= 1000),
  dismissed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.company_onboarding TO authenticated;
GRANT ALL ON public.company_onboarding TO service_role;
ALTER TABLE public.company_onboarding ENABLE ROW LEVEL SECURITY;
CREATE POLICY company_onboarding_read ON public.company_onboarding
  FOR SELECT TO authenticated USING (company_id = public.my_company());

-- 2. Admin-only data (service role only: RLS on, no policies, no grants to client roles)
CREATE TABLE public.company_onboarding_admin (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  internal_notes text NOT NULL DEFAULT '',
  contact_name text NULL,
  contact_phone text NULL,
  preferred_method text NULL CHECK (preferred_method IN ('self','phone','admin_does_all')),
  follow_up_at date NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.company_onboarding_admin FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.company_onboarding_admin TO service_role;
ALTER TABLE public.company_onboarding_admin ENABLE ROW LEVEL SECURITY;

-- 3. Staged files
CREATE TABLE public.company_onboarding_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('logo','document','price_file')),
  storage_path text NOT NULL CHECK (storage_path LIKE company_id::text || '/onboarding/%'),
  file_name text NOT NULL DEFAULT '',
  doc_type text NULL CHECK (doc_type IN ('forsakring','fskatt','certifikat','ovrigt')),
  status text NOT NULL DEFAULT 'staged' CHECK (status IN ('staged','applied','removed')),
  uploaded_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'document' OR doc_type IS NOT NULL)
);
CREATE INDEX company_onboarding_files_company_idx ON public.company_onboarding_files (company_id);
GRANT SELECT ON public.company_onboarding_files TO authenticated;
GRANT ALL ON public.company_onboarding_files TO service_role;
ALTER TABLE public.company_onboarding_files ENABLE ROW LEVEL SECURITY;
CREATE POLICY company_onboarding_files_read ON public.company_onboarding_files
  FOR SELECT TO authenticated USING (company_id = public.my_company());

-- 4a. Owner updates one step (merges values into draft[step], marks the step confirmed)
CREATE FUNCTION public.estim_update_onboarding_step(step text, "values" jsonb)
RETURNS public.company_onboarding
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  cid uuid := public.my_company();
  r public.company_onboarding;
BEGIN
  IF cid IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.company_members
    WHERE company_id = cid AND user_id = auth.uid() AND role = 'ägare'
  ) THEN
    RAISE EXCEPTION 'not_owner' USING ERRCODE = '42501';
  END IF;
  IF step NOT IN ('company','prices','moments','ai','tender','team') THEN
    RAISE EXCEPTION 'invalid_step' USING ERRCODE = '22023';
  END IF;
  IF "values" IS NULL OR length("values"::text) > 100000 THEN
    RAISE EXCEPTION 'invalid_values' USING ERRCODE = '22023';
  END IF;

  UPDATE public.company_onboarding o
  SET draft = jsonb_set(o.draft, ARRAY[step], "values", true),
      steps = jsonb_set(o.steps, ARRAY[step], jsonb_build_object(
                'status','confirmed','updated_by',auth.uid(),'updated_at',now()), true),
      status = CASE WHEN o.status = 'ready_for_customer' THEN 'in_progress' ELSE o.status END,
      updated_at = now()
  WHERE o.company_id = cid AND o.status IN ('ready_for_customer','in_progress')
  RETURNING o.* INTO r;

  IF r.company_id IS NULL THEN
    RAISE EXCEPTION 'onboarding_not_open' USING ERRCODE = 'P0002';
  END IF;
  RETURN r;
END $$;

-- 4b. Owner hides the onboarding
CREATE FUNCTION public.estim_dismiss_onboarding()
RETURNS public.company_onboarding
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  cid uuid := public.my_company();
  r public.company_onboarding;
BEGIN
  IF cid IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.company_members
    WHERE company_id = cid AND user_id = auth.uid() AND role = 'ägare'
  ) THEN
    RAISE EXCEPTION 'not_owner' USING ERRCODE = '42501';
  END IF;
  UPDATE public.company_onboarding SET dismissed_at = now(), updated_at = now()
  WHERE company_id = cid RETURNING * INTO r;
  IF r.company_id IS NULL THEN
    RAISE EXCEPTION 'onboarding_not_found' USING ERRCODE = 'P0002';
  END IF;
  RETURN r;
END $$;

REVOKE ALL ON FUNCTION public.estim_update_onboarding_step(text, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.estim_dismiss_onboarding() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_update_onboarding_step(text, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.estim_dismiss_onboarding() TO authenticated, service_role;

-- 5. Apply staged values (service role only, one transaction).
-- Never touches companies.whatsapp_auto_reply or any sending setting except settings[3] (send_documents).
-- Team invitations are not created here; they go through the existing invitation server flow.
CREATE FUNCTION public.estim_apply_onboarding(company uuid, approver uuid, mode text, note text)
RETURNS public.company_onboarding
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  o public.company_onboarding;
  d jsonb;
  m jsonb;
  f public.company_onboarding_files;
  before_company jsonb;
BEGIN
  IF mode NOT IN ('customer_approves','approved_on_phone') THEN
    RAISE EXCEPTION 'invalid_mode' USING ERRCODE = '22023';
  END IF;
  IF mode = 'approved_on_phone' AND coalesce(trim(note), '') = '' THEN
    RAISE EXCEPTION 'phone_note_required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO o FROM public.company_onboarding WHERE company_id = company FOR UPDATE;
  IF o.company_id IS NULL THEN
    RAISE EXCEPTION 'onboarding_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF o.status = 'applied' THEN
    RAISE EXCEPTION 'already_applied' USING ERRCODE = '55000';
  END IF;
  d := o.draft;

  SELECT to_jsonb(c) - 'whatsapp_auto_reply' INTO before_company
  FROM public.companies c WHERE c.id = company FOR UPDATE;

  -- Company and prices (only keys that are present)
  UPDATE public.companies c SET
    signature          = coalesce(d #>> '{company,signature}', c.signature),
    reply_to_email     = CASE WHEN d->'company' ? 'reply_to_email'
                              THEN nullif(trim(d #>> '{company,reply_to_email}'), '')
                              ELSE c.reply_to_email END,
    hourly_rate_ex_vat = coalesce((d #>> '{prices,hourly_rate_ex_vat}')::numeric, c.hourly_rate_ex_vat),
    travel_fee         = coalesce((d #>> '{prices,travel_fee}')::numeric, c.travel_fee),
    settings           = CASE WHEN jsonb_typeof(d #> '{ai,send_documents}') = 'boolean'
                              THEN jsonb_set(c.settings, '{3}', d #> '{ai,send_documents}')
                              ELSE c.settings END,
    updated_at = now()
  WHERE c.id = company;

  -- Moments (added to the catalog)
  IF jsonb_typeof(d->'moments') = 'array' THEN
    FOR m IN SELECT * FROM jsonb_array_elements(d->'moments') LOOP
      INSERT INTO public.moments (company_id, name, unit, hours_per_unit, material_per_unit_ex_vat, role, rot_eligible)
      VALUES (company, m->>'name', m->>'unit',
              (m->>'hours_per_unit')::numeric, (m->>'material_per_unit_ex_vat')::numeric,
              coalesce(m->>'role', 'elektriker'), coalesce((m->>'rot_eligible')::boolean, true));
    END LOOP;
  END IF;

  -- Tender calculation settings
  IF jsonb_typeof(d->'tender') = 'object' THEN
    INSERT INTO public.tender_calculation_settings
      (company_id, hourly_rate, material_markup, list_discount, establishment, contingency)
    VALUES (company,
      coalesce((d #>> '{tender,hourly_rate}')::numeric, 0),
      coalesce((d #>> '{tender,material_markup}')::numeric, 0),
      coalesce((d #>> '{tender,list_discount}')::numeric, 0),
      coalesce((d #>> '{tender,establishment}')::numeric, 0),
      coalesce((d #>> '{tender,contingency}')::numeric, 0))
    ON CONFLICT (company_id) DO UPDATE SET
      hourly_rate     = coalesce((d #>> '{tender,hourly_rate}')::numeric, tender_calculation_settings.hourly_rate),
      material_markup = coalesce((d #>> '{tender,material_markup}')::numeric, tender_calculation_settings.material_markup),
      list_discount   = coalesce((d #>> '{tender,list_discount}')::numeric, tender_calculation_settings.list_discount),
      establishment   = coalesce((d #>> '{tender,establishment}')::numeric, tender_calculation_settings.establishment),
      contingency     = coalesce((d #>> '{tender,contingency}')::numeric, tender_calculation_settings.contingency),
      updated_at = now();
  END IF;

  -- Staged documents and logo
  FOR f IN SELECT * FROM public.company_onboarding_files
           WHERE company_id = company AND status = 'staged' AND kind IN ('document','logo')
           ORDER BY created_at FOR UPDATE LOOP
    IF f.kind = 'document' THEN
      INSERT INTO public.company_documents (company_id, name, doc_type, file_path, file_name)
      VALUES (company, left(coalesce(nullif(trim(f.file_name), ''), 'Dokument'), 120),
              f.doc_type, f.storage_path, f.file_name);
    ELSE
      INSERT INTO public.company_branding (company_id, logo_path) VALUES (company, f.storage_path)
      ON CONFLICT (company_id) DO UPDATE SET logo_path = EXCLUDED.logo_path, updated_at = now();
    END IF;
    UPDATE public.company_onboarding_files SET status = 'applied' WHERE id = f.id;
  END LOOP;

  UPDATE public.company_onboarding SET
    status = 'applied', finish_mode = mode, approved_by = approver, approved_at = now(),
    phone_approval_note = CASE WHEN mode = 'approved_on_phone' THEN note ELSE phone_approval_note END,
    updated_at = now()
  WHERE company_id = company RETURNING * INTO o;

  INSERT INTO public.audit_log (company_id, user_id, event, before, after)
  VALUES (company, approver, 'Onboarding tillämpad', before_company,
          jsonb_build_object('mode', mode, 'draft', d));

  RETURN o;
END $$;

REVOKE ALL ON FUNCTION public.estim_apply_onboarding(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_apply_onboarding(uuid, uuid, text, text) TO service_role;

COMMIT;

-- Post-checks (read only):
-- SELECT relname, relrowsecurity FROM pg_class WHERE relname LIKE 'company_onboarding%' AND relkind = 'r';
-- SELECT has_table_privilege('authenticated','public.company_onboarding_admin','SELECT');            -- false
-- SELECT has_function_privilege('authenticated','public.estim_apply_onboarding(uuid,uuid,text,text)','EXECUTE'); -- false

-- Rollback:
-- BEGIN;
-- DROP FUNCTION IF EXISTS public.estim_apply_onboarding(uuid, uuid, text, text);
-- DROP FUNCTION IF EXISTS public.estim_dismiss_onboarding();
-- DROP FUNCTION IF EXISTS public.estim_update_onboarding_step(text, jsonb);
-- DROP TABLE IF EXISTS public.company_onboarding_files;
-- DROP TABLE IF EXISTS public.company_onboarding_admin;
-- DROP TABLE IF EXISTS public.company_onboarding;
-- COMMIT;
