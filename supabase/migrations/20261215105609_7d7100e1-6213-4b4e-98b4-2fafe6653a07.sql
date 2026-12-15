-- Admin Support Mode, phase 1 (flag SUPPORT_MODE, off by default): the internal record of every support access.
-- A platform admin who opens a company's customer view ("Öppna kundvy") reads that company's workspace through the
-- server gateway in src/lib/support/; every gated call first writes one row here, and the gateway refuses (fails
-- closed, nothing is read) when the row cannot be written, for example before this file is applied.
--
-- Internal only: customers never see it. audit_log is not used because members read their company's audit_log.
-- RLS on and no policy, and no grant to anon or authenticated, so only the service role reads and appends; no role
-- may change or delete a row (append-only). A row names the admin's real user id from the verified session and the
-- target company. The trigger refuses a row whose actor is not a platform admin at insert time.
-- Deleting a company removes its rows, as with feature_test_events (decision pending: see docs/access/support-mode.md).
-- An open view re-checks access often, but the server appends a 'refresh' or 'thread' row at most once per 15 minutes
-- per admin, company (and conversation); 'open' and 'exit' are always recorded.
-- New objects only; nothing existing changes. One transaction; safe to run again.
-- Undo: docs/access/support-access-events-rollback.sql.

BEGIN;

CREATE TABLE IF NOT EXISTS public.support_access_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  actor uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('open', 'refresh', 'thread', 'exit')),
  thread_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Supabase projects may have default privileges that grant anon, authenticated and service_role rights on every new
-- table in public (depending on the project and the role that creates it), so all rights are revoked from all of them
-- first; the service role then gets back only reading and appending. Correct with or without such defaults.
REVOKE ALL ON public.support_access_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.support_access_events TO service_role;
ALTER TABLE public.support_access_events ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS support_access_events_company ON public.support_access_events (company_id, created_at DESC);
CREATE INDEX IF NOT EXISTS support_access_events_actor ON public.support_access_events (actor, created_at DESC);

-- Only a current platform admin may be recorded as the actor.
CREATE OR REPLACE FUNCTION public.estim_support_access_actor() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.platform_admins WHERE user_id = NEW.actor) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.estim_support_access_actor() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS estim_support_access_actor ON public.support_access_events;
CREATE TRIGGER estim_support_access_actor BEFORE INSERT ON public.support_access_events
  FOR EACH ROW EXECUTE FUNCTION public.estim_support_access_actor();

COMMIT;
