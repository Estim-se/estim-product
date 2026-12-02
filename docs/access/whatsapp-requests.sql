-- Proposal (not applied): WhatsApp connection requests, step 1 of 3. Only new objects; nothing existing changes.
CREATE TABLE public.whatsapp_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  phone_e164 text NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 60),
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','in_progress','connected','failed','cancelled')),
  failure_reason text NULL CHECK (failure_reason IN ('number_in_whatsapp_app','code_not_received','display_name_rejected','other')),
  requested_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX whatsapp_requests_one_open ON public.whatsapp_requests(company_id) WHERE status IN ('requested','in_progress');
GRANT SELECT ON public.whatsapp_requests TO authenticated;
GRANT ALL ON public.whatsapp_requests TO service_role;
ALTER TABLE public.whatsapp_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY whatsapp_requests_read ON public.whatsapp_requests FOR SELECT TO authenticated USING (company_id = public.my_company());
CREATE TRIGGER whatsapp_requests_touch BEFORE UPDATE ON public.whatsapp_requests FOR EACH ROW EXECUTE FUNCTION public.estim_touch();

CREATE FUNCTION public.estim_request_whatsapp(phone text, display_name text) RETURNS public.whatsapp_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); cid uuid; p text := btrim(coalesce(phone,'')); n text := btrim(coalesce(display_name,'')); r public.whatsapp_requests;
BEGIN
  SELECT m.company_id INTO cid FROM public.company_members m WHERE m.user_id = uid AND m.role = 'ägare';
  IF uid IS NULL OR cid IS NULL THEN RAISE EXCEPTION 'not_owner' USING ERRCODE = '42501'; END IF;
  IF p !~ '^\+[1-9][0-9]{7,14}$' THEN RAISE EXCEPTION 'invalid_phone' USING ERRCODE = '22023'; END IF;
  IF char_length(n) NOT BETWEEN 1 AND 60 THEN RAISE EXCEPTION 'invalid_display_name' USING ERRCODE = '22023'; END IF;
  BEGIN
    INSERT INTO public.whatsapp_requests(company_id, phone_e164, display_name, requested_by) VALUES (cid, p, n, uid) RETURNING * INTO r;
  EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'open_request_exists' USING ERRCODE = '23505';
  END;
  INSERT INTO public.audit_log(company_id, user_id, event, "after") VALUES (cid, uid, 'WhatsApp begärd', jsonb_build_object('request_id', r.id));
  RETURN r;
END $$;

CREATE FUNCTION public.estim_cancel_whatsapp_request(request_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); r public.whatsapp_requests;
BEGIN
  SELECT w.* INTO r FROM public.whatsapp_requests w WHERE w.id = request_id FOR UPDATE;
  IF uid IS NULL OR r.id IS NULL OR NOT EXISTS (SELECT 1 FROM public.company_members m WHERE m.user_id = uid AND m.company_id = r.company_id AND m.role = 'ägare') THEN
    RAISE EXCEPTION 'not_owner' USING ERRCODE = '42501';
  END IF;
  IF r.status NOT IN ('requested','in_progress') THEN RAISE EXCEPTION 'not_open' USING ERRCODE = '22023'; END IF;
  UPDATE public.whatsapp_requests SET status = 'cancelled' WHERE id = r.id;
  INSERT INTO public.audit_log(company_id, user_id, event, "before", "after") VALUES (r.company_id, uid, 'WhatsApp-begäran avbruten', jsonb_build_object('request_id', r.id, 'status', r.status), jsonb_build_object('request_id', r.id, 'status', 'cancelled'));
END $$;

REVOKE ALL ON FUNCTION public.estim_request_whatsapp(text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.estim_cancel_whatsapp_request(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_request_whatsapp(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.estim_cancel_whatsapp_request(uuid) TO authenticated;
