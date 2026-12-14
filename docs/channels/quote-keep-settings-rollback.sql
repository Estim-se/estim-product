-- Undo for docs/channels/quote-keep-settings.sql: puts estim_job_quote back exactly as migration
-- 20261119102557 defines it (owners 1, add_on false, prisform 'ungefar' on every new version; audit by 'ai').
-- One transaction; safe to run again.
BEGIN;

CREATE OR REPLACE FUNCTION public.estim_job_quote(cid uuid,tid uuid,payload jsonb) RETURNS integer LANGUAGE plpgsql SET search_path=public AS $$
DECLARE ver int; number text; old public.quotes; BEGIN
PERFORM 1 FROM public.companies WHERE id=cid AND active FOR UPDATE; IF NOT FOUND THEN RAISE EXCEPTION 'Inactive company'; END IF;
PERFORM 1 FROM public.threads WHERE id=tid AND company_id=cid; IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
SELECT * INTO old FROM public.quotes WHERE company_id=cid AND thread_id=tid ORDER BY version DESC LIMIT 1;
ver=coalesce(old.version,0)+1; IF old.id IS NOT NULL THEN number=old.nr; ELSE SELECT (coalesce(max(nr::bigint),1000)+1)::text INTO number FROM public.quotes WHERE company_id=cid; END IF;
INSERT INTO public.quotes(company_id,thread_id,nr,version,owners,add_on,prisform,lines) VALUES(cid,tid,number,ver,1,false,'ungefar',payload->'lines');
INSERT INTO public.audit_log(company_id,event,"after") VALUES(cid,CASE WHEN old.id IS NULL THEN 'Offert skapad' ELSE 'Offert ändrad' END,jsonb_build_object('thread_id',tid,'by','ai','version',ver)); RETURN ver; END $$;
REVOKE ALL ON FUNCTION public.estim_job_quote(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated; GRANT EXECUTE ON FUNCTION public.estim_job_quote(uuid,uuid,jsonb) TO service_role;

COMMIT;
