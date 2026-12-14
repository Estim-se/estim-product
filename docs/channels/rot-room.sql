-- ROT for any number of people, each with the room they have left this year (plan phase 4c; app flag ROT_ROOM,
-- parts per thread channel; the app change is a later pull request).
--
-- The ROT deduction is 30 % of the labour cost including VAT, and never more than the room the customers have left
-- together. Each person has at most 50 000 kr a year, minus what they already used. The law has no limit on how many
-- owners share it, so the database stops allowing only 1 or 2 owners. Example: labour 400 000 kr gives 120 000 kr;
-- two people with 50 000 kr each cap it at 100 000 kr; three people of whom one has 20 000 kr left allow 120 000 kr.
--
-- What changes:
--   1. New helper estim_rot_room(jsonb) -> integer[] (IMMUTABLE): the room per person from a JSON array of 1-20 whole
--      numbers 0-50000, otherwise NULL. Used by the functions below; it reads no table.
--   2. quotes: quotes_owners_check becomes owners BETWEEN 1 AND 20 (1-20 is only a guard against typing errors, not a
--      business limit). New column rot_room integer[]: one remaining amount per person, as many as owners, each
--      0-50000 (quotes_rot_room_check). NULL means 50 000 kr per person, which is exactly today's rule, so every
--      existing quote keeps its amounts and every caller that does not send a room gets today's result.
--   3. estim_quote: saves rot_room from payload.rotRoom. An invalid rotRoom (not 1-20 whole numbers 0-50000) is
--      refused ('Invalid ROT room') instead of being stored as NULL; one of the wrong length is refused by the
--      constraint. Without rotRoom (or with null) the row is the same as today.
--   4. estim_job_quote: owners 1-20; keep_settings also copies rot_room from the previous version, otherwise it comes
--      from payload.rotRoom (invalid -> 'Invalid quote settings'). Without rotRoom nothing changes.
--   5. estim_quote_portal_decide: the customer's choice may name 1-20 owners (a JSON integer, as today only 1 or 2),
--      and may carry rotRoom: it must be a valid room with one amount per owner in the choice (else per owner in the
--      sent snapshot, else 1), otherwise 'invalid_choice'. The choice is stored on sent_quotes.decided_choice as today.
--   6. estim_quote_portal_decide_v2 (docs/channels/portal-choice-version.sql): the version it writes also carries the
--      room. It is the choice's rotRoom, else the sent snapshot's rot_room while the owners are unchanged, else NULL
--      (owners changed without a room: 50 000 kr each). A changed room alone also writes a version. The app must put
--      the quote's rot_room in the sent snapshot under the key 'rot_room' (the later app pull request); a snapshot
--      without it reads as NULL.
-- The four functions are today's text with only these edits (docs/channels/tests/rot-room-sql.test.ts checks that the
-- bodies differ from today's by exactly these replacements). Signatures, SECURITY DEFINER or not, search_path and
-- grants stay as they are; the grant lines below repeat today's. Nothing else is touched: estim_quote_save_checked,
-- the sending functions (the snapshot is the app's JSON) and every other caller of estim_quote keep their text.
-- Callers that copy owners from the previous version but not the room get NULL, so that version falls back to
-- 50 000 kr per person: interpret-request's merge path (estim_quote with base.owners) until the app pull request
-- passes rotRoom too, and samtal_a9_commit_quote (Samtal, SQL; not changed here, needs its own proposal if Samtal
-- quotes get more than 2 owners).
--
-- Preflight: stops unless every function it replaces has the body this file was written against (md5 of the body
-- without CR, as docs/channels/autoreply-price-guard.sql explains), estim_quote_portal_decide_v2 exists, the owners
-- check is today's CHECK (owners IN (1, 2)) and rot_room does not exist yet. A second run therefore stops too.
--   estim_quote                  (20261119073634)                    2abfafd3b369d7ad0d6940d2ecdf4d09
--   estim_job_quote              (docs/channels/quote-keep-settings.sql) 2a0c710d8cb6db0affe59732090a53e9
--   estim_quote_portal_decide    (20261209224117)                    859bcd9e838f44508a30617df3da64de
--   estim_quote_portal_decide_v2 (docs/channels/portal-choice-version.sql) aa322c4811eaf699c994478f4135b268
-- After applying, the bodies are:
--   estim_quote 8126c65a666a1d28b8d99002f662d83f, estim_job_quote 8607cd08f6300bcc9c16118c5e807102,
--   estim_quote_portal_decide 43e8f0accf9da3e1db13c5de9d692f4f, estim_quote_portal_decide_v2 2e388ebc911af29e5236efbabe56e10b
--
-- The ALTER TABLE takes a short exclusive lock on quotes and checks the existing rows (all have 1 or 2 owners and
-- no room). Undo: docs/channels/rot-room-rollback.sql (fails while a quote has more than 2 owners). One transaction.

BEGIN;

DO $pre$
DECLARE
  quote_sum text; job_sum text; decide_sum text; v2_sum text; owners_def text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO quote_sum FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.estim_quote(uuid,jsonb)');
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO job_sum FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.estim_job_quote(uuid,uuid,jsonb)');
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO decide_sum FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.estim_quote_portal_decide(text,text,text,jsonb,text,text)');
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v2_sum FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.estim_quote_portal_decide_v2(text,text,text,jsonb,text,text)');
  IF v2_sum IS NULL THEN
    RAISE EXCEPTION 'estim_quote_portal_decide_v2 is missing: apply docs/channels/portal-choice-version.sql first';
  END IF;
  IF quote_sum IS DISTINCT FROM '2abfafd3b369d7ad0d6940d2ecdf4d09' THEN
    RAISE EXCEPTION 'estim_quote differs from the expected version (%); stop and compare before applying', coalesce(quote_sum, 'missing');
  END IF;
  IF job_sum IS DISTINCT FROM '2a0c710d8cb6db0affe59732090a53e9' THEN
    RAISE EXCEPTION 'estim_job_quote differs from the expected version (%); stop and compare before applying', coalesce(job_sum, 'missing');
  END IF;
  IF decide_sum IS DISTINCT FROM '859bcd9e838f44508a30617df3da64de' THEN
    RAISE EXCEPTION 'estim_quote_portal_decide differs from the expected version (%); stop and compare before applying', coalesce(decide_sum, 'missing');
  END IF;
  IF v2_sum IS DISTINCT FROM 'aa322c4811eaf699c994478f4135b268' THEN
    RAISE EXCEPTION 'estim_quote_portal_decide_v2 differs from the expected version (%); stop and compare before applying', v2_sum;
  END IF;
  SELECT pg_get_constraintdef(c.oid) INTO owners_def FROM pg_constraint c
    WHERE c.conrelid = 'public.quotes'::regclass AND c.conname = 'quotes_owners_check';
  IF owners_def IS DISTINCT FROM 'CHECK ((owners = ANY (ARRAY[1, 2])))' THEN
    RAISE EXCEPTION 'quotes_owners_check is not CHECK (owners IN (1, 2)) (%); stop and compare before applying', coalesce(owners_def, 'missing');
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.quotes'::regclass AND attname = 'rot_room' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'quotes.rot_room already exists; this file has been applied';
  END IF;
END $pre$;

-- 1. The room per person, or NULL when the input is not 1-20 whole numbers 0-50000.
CREATE OR REPLACE FUNCTION public.estim_rot_room(j jsonb) RETURNS integer[]
LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE e jsonb; room integer[] := '{}';
BEGIN
  IF j IS NULL OR jsonb_typeof(j) <> 'array' THEN RETURN NULL; END IF;
  IF jsonb_array_length(j) NOT BETWEEN 1 AND 20 THEN RETURN NULL; END IF;
  FOR e IN SELECT x FROM jsonb_array_elements(j) WITH ORDINALITY AS t(x, i) ORDER BY i LOOP
    -- Whole kronor written as plain digits only: no fraction, exponent, sign, string or null.
    IF jsonb_typeof(e) <> 'number' OR e::text !~ '^[0-9]{1,5}$' THEN RETURN NULL; END IF;
    IF e::text::integer > 50000 THEN RETURN NULL; END IF;
    room := room || e::text::integer;
  END LOOP;
  RETURN room;
END $$;
REVOKE ALL ON FUNCTION public.estim_rot_room(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_rot_room(jsonb) TO authenticated, service_role;

-- 2. Any number of owners (1-20 as a typing guard) and the room per person. NULL keeps today's 50 000 kr each.
ALTER TABLE public.quotes
  DROP CONSTRAINT quotes_owners_check,
  ADD CONSTRAINT quotes_owners_check CHECK (owners BETWEEN 1 AND 20),
  ADD COLUMN rot_room integer[],
  ADD CONSTRAINT quotes_rot_room_check CHECK (rot_room IS NULL OR (
    array_ndims(rot_room) = 1 AND cardinality(rot_room) = owners AND array_position(rot_room, NULL) IS NULL
    AND 0 <= ALL (rot_room) AND 50000 >= ALL (rot_room)));

-- 3. estim_quote: today's text (20261119073634) plus rot_room. No grant lines: CREATE OR REPLACE keeps today's.
CREATE OR REPLACE FUNCTION public.estim_quote(tid uuid, payload jsonb)
 RETURNS integer LANGUAGE plpgsql SET search_path TO 'public'
AS $function$ DECLARE cid uuid=public.my_company(); old public.quotes; ver integer; line jsonb; number text; by_ai boolean=coalesce(payload->>'by','')='ai'; clean jsonb=payload-'by'; BEGIN
PERFORM 1 FROM public.companies WHERE id=cid FOR UPDATE;
PERFORM 1 FROM public.threads WHERE id=tid AND company_id=cid FOR UPDATE; IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
IF jsonb_typeof(clean->'lines') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid lines'; END IF;
FOR line IN SELECT * FROM jsonb_array_elements(clean->'lines') LOOP IF coalesce((line->>'q')::numeric,-1)<0 OR coalesce((line->>'p')::numeric,-1)<0 OR length(trim(line->>'t'))<1 THEN RAISE EXCEPTION 'Invalid quote line'; END IF; END LOOP;
IF coalesce(jsonb_typeof(clean->'rotRoom'),'null')<>'null' AND public.estim_rot_room(clean->'rotRoom') IS NULL THEN RAISE EXCEPTION 'Invalid ROT room'; END IF;
SELECT * INTO old FROM public.quotes WHERE thread_id=tid AND company_id=cid ORDER BY version DESC LIMIT 1;
ver=coalesce(old.version,0)+1;
IF old.id IS NOT NULL THEN number=old.nr; ELSE SELECT (coalesce(max(nr::bigint),1000)+1)::text INTO number FROM public.quotes WHERE company_id=cid; END IF;
INSERT INTO public.quotes(company_id,thread_id,nr,version,owners,add_on,prisform,lines,status,rot_room) VALUES(cid,tid,number,ver,(clean->>'owners')::integer,coalesce((clean->>'addOn')::boolean,false),clean->>'prisform',clean->'lines','utkast',public.estim_rot_room(clean->'rotRoom'));
INSERT INTO public.audit_log(company_id,user_id,event,"before","after") VALUES(cid,auth.uid(),CASE WHEN by_ai AND old.id IS NULL THEN 'Offert skapad' ELSE 'Offert ändrad' END,to_jsonb(old),jsonb_build_object('thread_id',tid,'version',ver,'quote',clean||jsonb_build_object('nr',number))||CASE WHEN by_ai THEN jsonb_build_object('by','ai') ELSE '{}'::jsonb END);
RETURN ver; END $function$;

-- 4. estim_job_quote: today's text (docs/channels/quote-keep-settings.sql) with owners 1-20 and rot_room.
CREATE OR REPLACE FUNCTION public.estim_job_quote(cid uuid, tid uuid, payload jsonb) RETURNS integer LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  ver int; number text; old public.quotes;
  v_owners int; v_add_on boolean; v_prisform text; v_rot_room integer[];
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
    v_owners := old.owners; v_add_on := old.add_on; v_prisform := old.prisform; v_rot_room := old.rot_room;
  ELSE
    v_owners := coalesce((payload->>'owners')::int, 1);
    v_add_on := coalesce((payload->>'addOn')::boolean, false);
    v_prisform := coalesce(nullif(payload->>'prisform', ''), 'ungefar');
    v_rot_room := public.estim_rot_room(payload->'rotRoom');
    IF v_rot_room IS NULL AND coalesce(jsonb_typeof(payload->'rotRoom'), 'null') <> 'null' THEN
      RAISE EXCEPTION 'Invalid quote settings';
    END IF;
  END IF;
  IF v_owners NOT BETWEEN 1 AND 20 OR v_prisform NOT IN ('fast', 'ungefar') OR v_by NOT IN ('ai', 'kund') THEN
    RAISE EXCEPTION 'Invalid quote settings';
  END IF;
  INSERT INTO public.quotes(company_id, thread_id, nr, version, owners, add_on, prisform, lines, rot_room)
    VALUES (cid, tid, number, ver, v_owners, v_add_on, v_prisform, payload->'lines', v_rot_room);
  INSERT INTO public.audit_log(company_id, event, "after")
    VALUES (cid, CASE WHEN old.id IS NULL THEN 'Offert skapad' ELSE 'Offert ändrad' END,
            jsonb_build_object('thread_id', tid, 'by', v_by, 'version', ver));
  RETURN ver;
END $$;
REVOKE ALL ON FUNCTION public.estim_job_quote(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_job_quote(uuid, uuid, jsonb) TO service_role;

-- 5. estim_quote_portal_decide: today's text (20261209224117) with owners 1-20 and a checked rotRoom in the choice.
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
    OR (p_choice ? 'owners' AND (jsonb_typeof(p_choice->'owners') <> 'number' OR (p_choice->>'owners') !~ '^([1-9]|1[0-9]|20)$'))
    OR (p_choice ? 'addOn' AND jsonb_typeof(p_choice->'addOn') <> 'boolean')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_choice');
  END IF;
  -- ROT room: one amount per person, as many as the chosen owners (else the sent ones). Owners are checked above.
  IF p_choice IS NOT NULL AND p_choice ? 'rotRoom' AND (
    public.estim_rot_room(p_choice->'rotRoom') IS NULL
    OR cardinality(public.estim_rot_room(p_choice->'rotRoom')) <> CASE
      WHEN p_choice ? 'owners' THEN (p_choice->>'owners')::int
      WHEN sq.snapshot->>'owners' ~ '^([1-9]|1[0-9]|20)$' THEN (sq.snapshot->>'owners')::int
      ELSE 1
    END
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

-- 6. estim_quote_portal_decide_v2: today's text (docs/channels/portal-choice-version.sql) plus rot_room.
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
  sent_rot_room integer[];
  new_rot_room integer[];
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
  sent_rot_room := public.estim_rot_room(sq.snapshot->'rot_room');
  new_owners := CASE WHEN p_choice ? 'owners' THEN (p_choice->>'owners')::int ELSE sent_owners END;
  new_add_on := CASE WHEN p_choice ? 'addOn' THEN (p_choice->>'addOn')::boolean ELSE sent_add_on END;
  -- The customer's room per person; without one, the sent room while the owners are the same, else 50 000 each.
  new_rot_room := CASE WHEN p_choice ? 'rotRoom' THEN public.estim_rot_room(p_choice->'rotRoom')
    WHEN new_owners = sent_owners THEN sent_rot_room END;
  IF new_owners = sent_owners AND new_add_on = sent_add_on AND new_rot_room IS NOT DISTINCT FROM sent_rot_room THEN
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
  INSERT INTO public.quotes(company_id, thread_id, nr, version, owners, add_on, prisform, lines, status, rot_room)
    VALUES (sq.company_id, sq.thread_id, latest.nr, ver, new_owners, new_add_on, latest.prisform, latest.lines, latest.status, new_rot_room);
  INSERT INTO public.audit_log(company_id, event, "before", "after")
    VALUES (sq.company_id, 'Offert ändrad', to_jsonb(latest), jsonb_build_object(
      'thread_id', sq.thread_id, 'version', ver, 'by', 'kund', 'sent_quote_id', sq.id,
      'quote', jsonb_build_object('nr', latest.nr, 'owners', new_owners, 'addOn', new_add_on)));
  RETURN result || jsonb_build_object('version_written', true, 'conflict', false, 'version', ver);
END $$;
REVOKE ALL ON FUNCTION public.estim_quote_portal_decide_v2(text, text, text, jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_quote_portal_decide_v2(text, text, text, jsonb, text, text) TO service_role;

COMMIT;
