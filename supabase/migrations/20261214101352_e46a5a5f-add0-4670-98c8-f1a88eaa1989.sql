-- Quote versions keep owners, add-on and price form (step 5 of the quote-versions plan; QUOTE_KEEP_EDITS).
-- Today estim_job_quote always sets owners = 1, add_on = false and prisform = 'ungefar' on a new version, so a fixed
-- price becomes approximate at the next customer message and the portal can no longer offer Godkänn.
--
-- With payload.keep_settings = true and an earlier version, the new version copies owners, add_on and prisform from
-- it (interpret-request already sends keep_settings in job mode while QUOTE_KEEP_EDITS covers the thread's channel;
-- until this is applied the field is ignored). Otherwise they come from payload (owners, addOn, prisform) with today's
-- defaults 1, false, 'ungefar'. The audit entry is marked with payload.by ('ai', the default, or 'kund').
-- Without keep_settings and without owners/addOn/prisform/by in the payload everything is exactly as today, for every
-- channel: WhatsApp's job path sends none of them, so its quotes are unchanged.
--
-- Same signature, grants and settings (no SECURITY DEFINER; service_role only). Only the body changes.
-- The file checks the function it replaces first and stops if it is neither today's version nor this file's own
-- (so it is safe to run again): md5 of the body without CR, as docs/channels/autoreply-price-guard.sql explains.
--   estim_job_quote (today, 20261119102557)  29e7cc5a6fe802d7ec62d547fbc04dec
--   estim_job_quote (this file)              2a0c710d8cb6db0affe59732090a53e9
-- Undo: docs/channels/quote-keep-settings-rollback.sql. One transaction.

BEGIN;

DO $$
DECLARE sum text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO sum FROM pg_proc p WHERE p.oid = 'public.estim_job_quote(uuid,uuid,jsonb)'::regprocedure;
  IF sum IS NULL OR sum NOT IN ('29e7cc5a6fe802d7ec62d547fbc04dec', '2a0c710d8cb6db0affe59732090a53e9') THEN
    RAISE EXCEPTION 'estim_job_quote differs from the expected version (%); stop and compare before applying', coalesce(sum, 'missing');
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.estim_job_quote(cid uuid, tid uuid, payload jsonb) RETURNS integer LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  ver int; number text; old public.quotes;
  v_owners int; v_add_on boolean; v_prisform text;
  v_by text := coalesce(nullif(payload->>'by', ''), 'ai');
BEGIN
  PERFORM 1 FROM public.companies WHERE id = cid AND active FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Inactive company'; END IF;
  PERFORM 1 FROM public.threads WHERE id = tid AND company_id = cid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
  SELECT * INTO old FROM public.quotes WHERE company_id = cid AND thread_id = tid ORDER BY version DESC LIMIT 1;
  ver := coalesce(old.version, 0) + 1;
  IF old.id IS NOT NULL THEN number := old.nr;
  ELSE SELECT (coalesce(max(nr::bigint), 1000) + 1)::text INTO number FROM public.quotes WHERE company_id = cid;
  END IF;
  IF coalesce(payload->>'keep_settings', '') = 'true' AND old.id IS NOT NULL THEN
    v_owners := old.owners; v_add_on := old.add_on; v_prisform := old.prisform;
  ELSE
    v_owners := coalesce((payload->>'owners')::int, 1);
    v_add_on := coalesce((payload->>'addOn')::boolean, false);
    v_prisform := coalesce(nullif(payload->>'prisform', ''), 'ungefar');
  END IF;
  IF v_owners NOT IN (1, 2) OR v_prisform NOT IN ('fast', 'ungefar') OR v_by NOT IN ('ai', 'kund') THEN
    RAISE EXCEPTION 'Invalid quote settings';
  END IF;
  INSERT INTO public.quotes(company_id, thread_id, nr, version, owners, add_on, prisform, lines)
    VALUES (cid, tid, number, ver, v_owners, v_add_on, v_prisform, payload->'lines');
  INSERT INTO public.audit_log(company_id, event, "after")
    VALUES (cid, CASE WHEN old.id IS NULL THEN 'Offert skapad' ELSE 'Offert ändrad' END,
            jsonb_build_object('thread_id', tid, 'by', v_by, 'version', ver));
  RETURN ver;
END $$;
REVOKE ALL ON FUNCTION public.estim_job_quote(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_job_quote(uuid, uuid, jsonb) TO service_role;

COMMIT;
