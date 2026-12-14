-- Undo for docs/channels/rot-room.sql: puts estim_quote, estim_job_quote, estim_quote_portal_decide and
-- estim_quote_portal_decide_v2 back exactly as they were (bodies 2abfafd3b369d7ad0d6940d2ecdf4d09, 2a0c710d8cb6db0affe59732090a53e9,
-- 859bcd9e838f44508a30617df3da64de and aa322c4811eaf699c994478f4135b268), drops quotes.rot_room with its check and estim_rot_room,
-- and restores quotes_owners_check as CHECK (owners IN (1, 2)).
--
-- It fails, and changes nothing, while any quote version has more than 2 owners: restoring the old check would make
-- those rows invalid. That is intended: such quotes must be decided about (changed to 1-2 owners or deleted) by a
-- person first, because the old rule cannot describe them. The rooms stored in rot_room are lost; every quote then
-- counts 50 000 kr per person again. One transaction; safe to run again.
BEGIN;

CREATE OR REPLACE FUNCTION public.estim_quote(tid uuid, payload jsonb)
 RETURNS integer LANGUAGE plpgsql SET search_path TO 'public'
AS $function$ DECLARE cid uuid=public.my_company(); old public.quotes; ver integer; line jsonb; number text; by_ai boolean=coalesce(payload->>'by','')='ai'; clean jsonb=payload-'by'; BEGIN
PERFORM 1 FROM public.companies WHERE id=cid FOR UPDATE;
PERFORM 1 FROM public.threads WHERE id=tid AND company_id=cid FOR UPDATE; IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
IF jsonb_typeof(clean->'lines') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid lines'; END IF;
FOR line IN SELECT * FROM jsonb_array_elements(clean->'lines') LOOP IF coalesce((line->>'q')::numeric,-1)<0 OR coalesce((line->>'p')::numeric,-1)<0 OR length(trim(line->>'t'))<1 THEN RAISE EXCEPTION 'Invalid quote line'; END IF; END LOOP;
SELECT * INTO old FROM public.quotes WHERE thread_id=tid AND company_id=cid ORDER BY version DESC LIMIT 1;
ver=coalesce(old.version,0)+1;
IF old.id IS NOT NULL THEN number=old.nr; ELSE SELECT (coalesce(max(nr::bigint),1000)+1)::text INTO number FROM public.quotes WHERE company_id=cid; END IF;
INSERT INTO public.quotes(company_id,thread_id,nr,version,owners,add_on,prisform,lines,status) VALUES(cid,tid,number,ver,(clean->>'owners')::integer,coalesce((clean->>'addOn')::boolean,false),clean->>'prisform',clean->'lines','utkast');
INSERT INTO public.audit_log(company_id,user_id,event,"before","after") VALUES(cid,auth.uid(),CASE WHEN by_ai AND old.id IS NULL THEN 'Offert skapad' ELSE 'Offert ändrad' END,to_jsonb(old),jsonb_build_object('thread_id',tid,'version',ver,'quote',clean||jsonb_build_object('nr',number))||CASE WHEN by_ai THEN jsonb_build_object('by','ai') ELSE '{}'::jsonb END);
RETURN ver; END $function$;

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

CREATE OR REPLACE FUNCTION public.estim_quote_portal_decide(
  p_token_hash text,
  p_decision text,
  p_name text DEFAULT NULL,
  p_choice jsonb DEFAULT NULL,
  p_reason text DEFAULT NULL,
  p_ip_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  sq public.sent_quotes;
  clean_name text := nullif(btrim(COALESCE(p_name, '')), '');
  clean_reason text := nullif(btrim(COALESCE(p_reason, '')), '');
  sys_text text;
  audit_event text;
  mid uuid;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid');
  END IF;
  SELECT * INTO sq FROM public.sent_quotes WHERE token_hash = p_token_hash FOR UPDATE;
  IF sq.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = sq.company_id AND active) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid');
  END IF;
  PERFORM 1 FROM public.threads WHERE id = sq.thread_id AND company_id = sq.company_id FOR UPDATE;

  IF sq.decision = 'withdrawn' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'withdrawn');
  END IF;
  IF sq.decision <> 'pending' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'already_decided', 'decision', sq.decision);
  END IF;
  IF sq.superseded_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'superseded');
  END IF;
  IF sq.expires_at <= now() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'expired');
  END IF;
  IF p_decision NOT IN ('accepted', 'proceeded', 'declined') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_decision');
  END IF;
  IF p_decision = 'accepted' AND sq.prisform <> 'fast' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'estimate_not_bindable');
  END IF;
  IF p_decision = 'proceeded' AND sq.prisform <> 'ungefar' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_decision');
  END IF;
  IF p_decision IN ('accepted', 'proceeded') AND clean_name IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'name_required');
  END IF;
  IF clean_name IS NOT NULL AND length(clean_name) > 120 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_input');
  END IF;
  IF clean_reason IS NOT NULL AND length(clean_reason) > 1000 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_input');
  END IF;
  IF p_ip_hash IS NOT NULL AND p_ip_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_input');
  END IF;
  IF p_choice IS NOT NULL AND (
    jsonb_typeof(p_choice) <> 'object'
    OR (p_choice ? 'owners' AND (jsonb_typeof(p_choice->'owners') <> 'number' OR (p_choice->>'owners') NOT IN ('1', '2')))
    OR (p_choice ? 'addOn' AND jsonb_typeof(p_choice->'addOn') <> 'boolean')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_choice');
  END IF;

  UPDATE public.sent_quotes
  SET decision = p_decision,
      decided_at = now(),
      decided_name = clean_name,
      decided_choice = p_choice,
      decided_reason = clean_reason,
      decided_ip_hash = p_ip_hash,
      opened_at = COALESCE(opened_at, now()),
      updated_at = now()
  WHERE id = sq.id;

  IF p_decision = 'accepted' THEN
    sys_text := format('%s godkände Offert #%s', clean_name, sq.quote_nr);
    audit_event := 'Jobb markerat som vunnet';
    UPDATE public.threads
    SET status = 'vunnen', read = false, last_message_at = greatest(last_message_at, now()), updated_at = now()
    WHERE id = sq.thread_id AND company_id = sq.company_id;
  ELSIF p_decision = 'proceeded' THEN
    sys_text := format('%s vill gå vidare med prisuppskattning #%s', clean_name, sq.quote_nr);
    IF clean_reason IS NOT NULL THEN sys_text := sys_text || ' — ' || clean_reason; END IF;
    audit_event := 'Prisuppskattning godkänd för nästa steg';
    UPDATE public.threads
    SET read = false, last_message_at = greatest(last_message_at, now()), updated_at = now()
    WHERE id = sq.thread_id AND company_id = sq.company_id;
  ELSE
    sys_text := CASE
      WHEN sq.prisform = 'ungefar' THEN format('Kunden avböjde prisuppskattning #%s', sq.quote_nr)
      ELSE format('Kunden avböjde Offert #%s', sq.quote_nr)
    END;
    IF clean_reason IS NOT NULL THEN sys_text := sys_text || ' — ' || clean_reason; END IF;
    audit_event := 'Offert avböjd';
    UPDATE public.threads
    SET read = false, last_message_at = greatest(last_message_at, now()), updated_at = now()
    WHERE id = sq.thread_id AND company_id = sq.company_id;
  END IF;

  INSERT INTO public.messages (company_id, thread_id, "from", text, delivery_status)
  VALUES (sq.company_id, sq.thread_id, 'sys', sys_text, 'sent')
  RETURNING id INTO mid;

  INSERT INTO public.audit_log (company_id, event, "after")
  VALUES (sq.company_id, audit_event, jsonb_build_object(
    'thread_id', sq.thread_id,
    'sent_quote_id', sq.id,
    'quote_nr', sq.quote_nr,
    'quote_version', sq.quote_version,
    'decision', p_decision,
    'by', 'customer',
    'message_id', mid
  ));

  RETURN jsonb_build_object(
    'ok', true,
    'id', sq.id,
    'company_id', sq.company_id,
    'thread_id', sq.thread_id,
    'decision', p_decision,
    'quote_nr', sq.quote_nr,
    'quote_version', sq.quote_version,
    'prisform', sq.prisform,
    'message_id', mid
  );
END $$;
REVOKE ALL ON FUNCTION public.estim_quote_portal_decide(text, text, text, jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_quote_portal_decide(text, text, text, jsonb, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_quote_portal_decide_v2(
  p_token_hash text,
  p_decision text,
  p_name text DEFAULT NULL,
  p_choice jsonb DEFAULT NULL,
  p_reason text DEFAULT NULL,
  p_ip_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  result jsonb;
  sq public.sent_quotes;
  latest public.quotes;
  sent_owners int;
  sent_add_on boolean;
  new_owners int;
  new_add_on boolean;
  ver int;
BEGIN
  result := public.estim_quote_portal_decide(p_token_hash, p_decision, p_name, p_choice, p_reason, p_ip_hash);
  IF coalesce(result->>'ok', '') <> 'true' OR p_decision NOT IN ('accepted', 'proceeded') OR p_choice IS NULL THEN
    RETURN result || jsonb_build_object('version_written', false, 'conflict', false);
  END IF;

  SELECT * INTO sq FROM public.sent_quotes WHERE id = (result->>'id')::uuid;
  -- Any number of owners: the existing decision function checks the choice; ROT_ROOM (plan phase 4c) widens it.
  sent_owners := CASE WHEN sq.snapshot->>'owners' ~ '^[0-9]{1,2}$' THEN (sq.snapshot->>'owners')::int ELSE 1 END;
  sent_add_on := coalesce((sq.snapshot->>'add_on')::boolean, false);
  new_owners := CASE WHEN p_choice ? 'owners' THEN (p_choice->>'owners')::int ELSE sent_owners END;
  new_add_on := CASE WHEN p_choice ? 'addOn' THEN (p_choice->>'addOn')::boolean ELSE sent_add_on END;
  IF new_owners = sent_owners AND new_add_on = sent_add_on THEN
    RETURN result || jsonb_build_object('version_written', false, 'conflict', false);
  END IF;

  -- The thread is locked by estim_quote_portal_decide, so no version can be added between this read and the insert.
  SELECT * INTO latest FROM public.quotes
    WHERE company_id = sq.company_id AND thread_id = sq.thread_id ORDER BY version DESC LIMIT 1;
  IF latest.id IS NULL OR latest.version <> sq.quote_version OR latest.nr <> sq.quote_nr THEN
    RETURN result || jsonb_build_object('version_written', false, 'conflict', true,
      'latest_version', latest.version, 'choice', jsonb_build_object('owners', new_owners, 'addOn', new_add_on));
  END IF;

  ver := latest.version + 1;
  INSERT INTO public.quotes(company_id, thread_id, nr, version, owners, add_on, prisform, lines, status)
    VALUES (sq.company_id, sq.thread_id, latest.nr, ver, new_owners, new_add_on, latest.prisform, latest.lines, latest.status);
  INSERT INTO public.audit_log(company_id, event, "before", "after")
    VALUES (sq.company_id, 'Offert ändrad', to_jsonb(latest), jsonb_build_object(
      'thread_id', sq.thread_id, 'version', ver, 'by', 'kund', 'sent_quote_id', sq.id,
      'quote', jsonb_build_object('nr', latest.nr, 'owners', new_owners, 'addOn', new_add_on)));
  RETURN result || jsonb_build_object('version_written', true, 'conflict', false, 'version', ver);
END $$;
REVOKE ALL ON FUNCTION public.estim_quote_portal_decide_v2(text, text, text, jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_quote_portal_decide_v2(text, text, text, jsonb, text, text) TO service_role;

ALTER TABLE public.quotes
  DROP CONSTRAINT IF EXISTS quotes_rot_room_check,
  DROP COLUMN IF EXISTS rot_room,
  DROP CONSTRAINT IF EXISTS quotes_owners_check,
  ADD CONSTRAINT quotes_owners_check CHECK (owners IN (1, 2));

DROP FUNCTION IF EXISTS public.estim_rot_room(jsonb);

COMMIT;
