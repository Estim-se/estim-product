-- Channel auto-reply settings (flag CHANNEL_AUTOREPLY, off by default).
-- Proposal only: review, then apply from the MAIN project. New tables only.

CREATE TABLE public.company_channel_autoreply (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('whatsapp','email')),
  mode text NOT NULL DEFAULT 'off' CHECK (mode IN ('off','always','deadline')),
  lead_minutes integer CHECK (lead_minutes BETWEEN 60 AND 180),
  wait_minutes integer CHECK (wait_minutes BETWEEN 15 AND 10080),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, channel),
  CHECK (channel = 'whatsapp' OR lead_minutes IS NULL),
  CHECK (channel = 'email' OR wait_minutes IS NULL)
);
ALTER TABLE public.company_channel_autoreply ENABLE ROW LEVEL SECURITY;
CREATE POLICY company_read ON public.company_channel_autoreply
  FOR SELECT TO authenticated USING (company_id = public.my_company());
REVOKE ALL ON public.company_channel_autoreply FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.company_channel_autoreply TO authenticated;
GRANT ALL ON public.company_channel_autoreply TO service_role;
CREATE TRIGGER company_channel_autoreply_touch BEFORE UPDATE ON public.company_channel_autoreply
  FOR EACH ROW EXECUTE FUNCTION public.estim_touch();

-- Owner-only save; returns the saved row, raises structural codes.
CREATE FUNCTION public.estim_set_channel_autoreply(p_channel text, p_mode text, p_lead integer, p_wait integer)
RETURNS public.company_channel_autoreply
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE cid uuid := public.my_company(); r public.company_channel_autoreply;
BEGIN
  IF cid IS NULL OR NOT EXISTS (SELECT 1 FROM public.company_members
      WHERE company_id = cid AND user_id = auth.uid() AND role = 'ägare') THEN
    RAISE EXCEPTION 'not_owner' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.company_channel_autoreply(company_id, channel, mode, lead_minutes, wait_minutes, updated_by)
  VALUES (cid, p_channel, p_mode,
          CASE WHEN p_channel = 'whatsapp' THEN COALESCE(p_lead, 120) END,
          CASE WHEN p_channel = 'email' THEN p_wait END, auth.uid())
  ON CONFLICT (company_id, channel) DO UPDATE
    SET mode = EXCLUDED.mode, lead_minutes = EXCLUDED.lead_minutes,
        wait_minutes = EXCLUDED.wait_minutes, updated_by = EXCLUDED.updated_by
  RETURNING * INTO r;
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.estim_set_channel_autoreply(text,text,integer,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_set_channel_autoreply(text,text,integer,integer) TO authenticated;

-- Durable queue for deadline sends; written and read only by the server.
CREATE TABLE public.channel_autoreply_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  thread_id uuid NOT NULL REFERENCES public.threads(id) ON DELETE CASCADE,
  trigger_message_id uuid NOT NULL,
  due_at timestamptz NOT NULL,
  expires_at timestamptz,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','cancelled','failed')),
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (thread_id, trigger_message_id)
);
CREATE INDEX channel_autoreply_jobs_due ON public.channel_autoreply_jobs (due_at) WHERE status = 'pending';
CREATE INDEX channel_autoreply_jobs_company ON public.channel_autoreply_jobs (company_id);
ALTER TABLE public.channel_autoreply_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.channel_autoreply_jobs FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.channel_autoreply_jobs TO service_role;
CREATE TRIGGER channel_autoreply_jobs_touch BEFORE UPDATE ON public.channel_autoreply_jobs
  FOR EACH ROW EXECUTE FUNCTION public.estim_touch();

-- Rollback:
-- DROP TABLE public.channel_autoreply_jobs;
-- DROP FUNCTION public.estim_set_channel_autoreply(text,text,integer,integer);
-- DROP TABLE public.company_channel_autoreply;
