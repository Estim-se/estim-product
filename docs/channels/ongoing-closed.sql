-- PROPOSAL ONLY. Review and apply from the main project, never from a draft.
-- ONGOING_LIST: a person's tick on a point of the list "Pågående" (a promise to come back, a proposed site visit).
-- Only a new table and a new function; messages, threads, drafts and every existing function are untouched.
-- Without it the list still shows (derived from the messages); only the tick is unavailable.
-- Rollback: ongoing-closed-rollback.sql.
CREATE TABLE public.thread_ongoing_closed (
  message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  item text NOT NULL CHECK (item ~ '^(visit|[0-9]{1,4})$'),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  closed_by uuid NOT NULL,
  closed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, item)
);
CREATE INDEX thread_ongoing_closed_company ON public.thread_ongoing_closed(company_id);
ALTER TABLE public.thread_ongoing_closed ENABLE ROW LEVEL SECURITY;
CREATE POLICY thread_ongoing_closed_read ON public.thread_ongoing_closed
  FOR SELECT TO authenticated USING (company_id = public.my_company());
REVOKE ALL ON public.thread_ongoing_closed FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.thread_ongoing_closed TO authenticated;

CREATE FUNCTION public.estim_ongoing_close(mid uuid, item_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE cid uuid;
BEGIN
  IF auth.uid() IS NULL OR auth.role() <> 'authenticated' THEN RAISE EXCEPTION 'Not allowed'; END IF;
  cid := public.my_company();
  IF cid IS NULL THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF item_key IS NULL OR item_key !~ '^(visit|[0-9]{1,4})$' THEN RAISE EXCEPTION 'Invalid item'; END IF;
  PERFORM 1 FROM public.messages WHERE id = mid AND company_id = cid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
  INSERT INTO public.thread_ongoing_closed(message_id, item, company_id, closed_by)
    VALUES(mid, item_key, cid, auth.uid())
    ON CONFLICT(message_id, item) DO NOTHING;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.estim_ongoing_close(uuid,text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.estim_ongoing_close(uuid,text) TO authenticated;
