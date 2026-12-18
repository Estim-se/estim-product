-- PROPOSAL ONLY. Review and apply from the main project, never from a draft.
-- QUOTE_JOB_NAME: the name a person gives the quote's "Uppdrag" in the quote drawer. It wins over the automatic name
-- (the interpretation's job title) when the quote is sent. Only a new table and a new function; threads, quotes and
-- every existing function are untouched. Without it the automatic name is used and the pen reports that it cannot save.
-- Rollback: quote-job-name-rollback.sql.
CREATE TABLE public.quote_job_names (
  thread_id uuid PRIMARY KEY REFERENCES public.threads(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX quote_job_names_company ON public.quote_job_names(company_id);
ALTER TABLE public.quote_job_names ENABLE ROW LEVEL SECURITY;
CREATE POLICY quote_job_names_read ON public.quote_job_names
  FOR SELECT TO authenticated USING (company_id = public.my_company());
REVOKE ALL ON public.quote_job_names FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.quote_job_names TO authenticated;

-- An empty name removes the person's name, so the automatic one applies again.
CREATE FUNCTION public.estim_quote_job_name(tid uuid, p_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE cid uuid; v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
BEGIN
  IF auth.uid() IS NULL OR auth.role() <> 'authenticated' THEN RAISE EXCEPTION 'Not allowed'; END IF;
  cid := public.my_company();
  IF cid IS NULL THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF char_length(v_name) > 120 THEN RAISE EXCEPTION 'Invalid name'; END IF;
  PERFORM 1 FROM public.threads WHERE id = tid AND company_id = cid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF v_name = '' THEN
    DELETE FROM public.quote_job_names WHERE thread_id = tid AND company_id = cid;
  ELSE
    INSERT INTO public.quote_job_names(thread_id, company_id, name, updated_by) VALUES(tid, cid, v_name, auth.uid())
      ON CONFLICT(thread_id) DO UPDATE SET name = excluded.name, updated_by = excluded.updated_by, updated_at = now();
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.estim_quote_job_name(uuid,text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.estim_quote_job_name(uuid,text) TO authenticated;
