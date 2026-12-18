-- PROPOSAL ONLY. Review and apply from the main project, never from this draft.
-- Separate person decision; existing interpretation, drafts, channel and calculation functions are untouched.
-- Rollback: visit-person-choice-rollback.sql. VISIT_PERSON_CHOICE remains off until rollout approval.
CREATE TABLE public.visit_person_choices (
  thread_id uuid PRIMARY KEY REFERENCES public.threads(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  scope text NOT NULL CHECK (length(scope) BETWEEN 1 AND 30000),
  rejected_by uuid NOT NULL,
  rejected_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.visit_person_choices ENABLE ROW LEVEL SECURITY;
CREATE POLICY visit_person_choices_read ON public.visit_person_choices
  FOR SELECT TO authenticated USING (company_id = public.my_company());
REVOKE ALL ON public.visit_person_choices FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.visit_person_choices TO authenticated;

CREATE FUNCTION public.estim_visit_person_reject(tid uuid, expected_job text, expected_place text, expected_items jsonb, scope_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v public.threads%ROWTYPE; cid uuid;
BEGIN
  IF auth.uid() IS NULL OR auth.role() <> 'authenticated' THEN RAISE EXCEPTION 'Not allowed'; END IF;
  cid := public.my_company();
  IF cid IS NULL THEN RAISE EXCEPTION 'Not allowed'; END IF;
  SELECT * INTO v FROM public.threads WHERE id = tid AND company_id = cid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF v.status = 'analys' THEN RETURN jsonb_build_object('ok', false, 'reason', 'busy'); END IF;
  IF v.job IS DISTINCT FROM expected_job OR v.place IS DISTINCT FROM expected_place
     OR COALESCE(v.interpretation->'items', 'null'::jsonb) IS DISTINCT FROM COALESCE(expected_items, 'null'::jsonb)
    THEN RETURN jsonb_build_object('ok', false, 'reason', 'changed'); END IF;
  IF scope_key IS NULL OR length(scope_key) NOT BETWEEN 1 AND 30000 THEN RAISE EXCEPTION 'Invalid scope'; END IF;
  INSERT INTO public.visit_person_choices(thread_id, company_id, scope, rejected_by)
    VALUES(tid, cid, scope_key, auth.uid())
    ON CONFLICT(thread_id) DO UPDATE SET scope = excluded.scope, rejected_by = excluded.rejected_by, rejected_at = now();
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.estim_visit_person_reject(uuid,text,text,jsonb,text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.estim_visit_person_reject(uuid,text,text,jsonb,text) TO authenticated;