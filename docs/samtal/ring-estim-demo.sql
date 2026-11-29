-- estim Samtal: Ring estim for the demonstration, and permanent matching fixes. PREPARED, NOT APPLIED.
-- Apply only after explicit approval, as one Lovable migration. Every function below is a verbatim copy of its current
-- migration with only the marked changes (see src/test/samtal-ring-estim-sql.test.ts), except the new
-- samtal_ring_ingest_app. Nothing here sends, orders or publishes anything.
--
--   1. samtal_ring_ingest_app (new): a voice note entered by a signed-in employee in the app (Testsamtal) through the
--      same steps as samtal_ring_ingest: provider id 'estim_app' only, membership and active company verified in the
--      database, then the existing samtal_ring_create_call / transcript / audio reservation. Server only.
--   2. samtal_tasks: task kinds 'arbetsstart', 'uppgift' and 'paminnelse' for Ring estim, and the booking state of an
--      appointment. Only widens what is allowed; existing rows are untouched.
--
-- Safe to run again: CREATE OR REPLACE, the kind check is replaced as a whole, ADD COLUMN IF NOT EXISTS. No row is
-- changed or deleted. Replaced functions keep their grants. Apply the migration before deploying the branch's app code
-- (the old app keeps working against the new functions); the Samtal worker need not be paused, since each function is
-- swapped atomically and every worker write is lease-fenced.
--   3. samtal_a9_candidates: valid candidates reach the matching code: names equal or a first name only, addresses
--      with or without the town (street part), newest customers first, and the customer's place.
--   4. samtal_a9_save: a new customer needs the code's decision 'new' with no remaining alternatives (instead of an
--      empty candidate list, which the broader lookup no longer gives for clearly different customers).
--   5. samtal_a10_handoff: the Inkorg message is the complete summary (handoff_text), marked as an addition when it
--      joins an existing assignment (so the existing quote engine keeps earlier work); a new customer gets its place.

-- 1. Ring estim from the app
CREATE OR REPLACE FUNCTION public.samtal_ring_ingest_app(p_company uuid, p_user uuid, payload jsonb, p_transcript jsonb, p_request uuid, p_extension text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE digest text; c samtal_calls; j samtal_jobs; a samtal_audio_ledger; l samtal_runtime_limits;
BEGIN
  -- Only the app's own provider id; the company and the employee come from the signed-in session (checked by the
  -- server) and are verified again here: the employee must be a member of the company, the company active.
  IF p_company IS NULL OR p_user IS NULL OR payload IS NULL OR length(payload::text) > 16000 OR payload->>'provider' IS DISTINCT FROM 'estim_app'
    OR payload->>'provider_call_id' IS NULL OR length(payload->>'provider_call_id') > 200 THEN RETURN jsonb_build_object('status','rejected','reason','invalid_payload');END IF;
  digest := encode(sha256(convert_to((payload->>'provider') || chr(31) || (payload->>'provider_call_id'), 'UTF8')), 'hex');
  IF p_transcript IS NULL AND p_extension IS NULL THEN RETURN samtal_ring_reject(digest, 'no_content');END IF;
  IF p_transcript IS NOT NULL AND (jsonb_typeof(p_transcript->'segments') <> 'array' OR jsonb_array_length(p_transcript->'segments') = 0
    OR octet_length(p_transcript::text) > 1000000 OR p_transcript#>>'{provenance,kind}' IS DISTINCT FROM 'provider'
    OR p_transcript#>>'{provenance,provider}' IS DISTINCT FROM payload->>'provider' OR p_transcript#>>'{provenance,provider_call_id}' IS DISTINCT FROM payload->>'provider_call_id') THEN
    RETURN samtal_ring_reject(digest, 'invalid_transcript');END IF;
  IF EXISTS (SELECT 1 FROM samtal_replay_denials WHERE event_digest = digest AND (expires_at IS NULL OR expires_at > clock_timestamp())) THEN RETURN samtal_ring_reject(digest, 'replay_denied');END IF;
  IF NOT EXISTS (SELECT 1 FROM company_members m JOIN companies x ON x.id = m.company_id AND x.active WHERE m.company_id = p_company AND m.user_id = p_user)
    OR EXISTS (SELECT 1 FROM samtal_tenant_state t WHERE t.company_id = p_company AND t.retired_at IS NOT NULL) THEN RETURN samtal_ring_reject(digest, 'not_member');END IF;
  IF NOT samtal_v2_try_tenant(p_company) THEN RETURN jsonb_build_object('status','retry');END IF;
  SELECT * INTO l FROM samtal_runtime_limits;
  IF NOT EXISTS (SELECT 1 FROM samtal_calls WHERE provider = payload->>'provider' AND provider_call_id = payload->>'provider_call_id')
    AND (SELECT count(*) FROM samtal_jobs WHERE company_id = p_company AND state IN ('paused','queued','running')) >= l.tenant_pending THEN RETURN jsonb_build_object('status','backpressure');END IF;
  c := samtal_ring_create_call(p_company, p_user, payload);
  IF c.id IS NULL THEN RETURN samtal_ring_reject(digest, 'call_refused');END IF;
  IF p_transcript IS NOT NULL THEN
    SELECT * INTO j FROM samtal_jobs WHERE call_id = c.id AND company_id = c.company_id FOR UPDATE;
    IF c.transcript IS NULL AND j.step = 'transkribera' AND j.state IN ('queued','paused') THEN
      UPDATE samtal_calls SET transcript = p_transcript WHERE id = c.id; UPDATE samtal_jobs SET step = 'tolka' WHERE id = j.id;
      RETURN jsonb_build_object('status','attached','call_id',c.id,'company_id',c.company_id,'auto_process',true);
    END IF;
    IF p_extension IS NULL THEN RETURN jsonb_build_object('status','duplicate','call_id',c.id,'company_id',c.company_id);END IF;
  END IF;
  a := samtal_reserve_audio(c.id, c.company_id, p_request, p_extension);
  RETURN jsonb_build_object('status', CASE WHEN a.state = 'attached' THEN 'attached' WHEN a.id = p_request AND a.state = 'reserved' AND a.upload_until > clock_timestamp() THEN 'upload' ELSE 'pending' END,
    'call_id', c.id, 'company_id', c.company_id, 'auto_process', true,
    'audio', CASE WHEN a.id = p_request THEN to_jsonb(a) ELSE jsonb_build_object('id', a.id, 'state', a.state) END);
END $$;
REVOKE ALL ON FUNCTION public.samtal_ring_ingest_app(uuid, uuid, jsonb, jsonb, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.samtal_ring_ingest_app(uuid, uuid, jsonb, jsonb, uuid, text) TO service_role;

-- 2. Tasks
DO $do$
DECLARE c text;
BEGIN
  SELECT conname INTO c FROM pg_constraint WHERE conrelid = 'public.samtal_tasks'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%ring_tillbaka%';
  IF c IS NULL THEN RAISE EXCEPTION 'samtal_tasks kind check not found'; END IF;
  EXECUTE format('ALTER TABLE public.samtal_tasks DROP CONSTRAINT %I', c);
END $do$;
ALTER TABLE public.samtal_tasks ADD CONSTRAINT samtal_tasks_kind_check CHECK (kind IN ('ring_tillbaka','platsbesok','arbetsstart','offert','uppgift','paminnelse'));
-- Whether an appointment is booked or only preliminary, as said in the note (null: derived as before).
ALTER TABLE public.samtal_tasks ADD COLUMN IF NOT EXISTS booking text CHECK (booking IN ('bokad','preliminar'));
GRANT UPDATE (booking) ON public.samtal_tasks TO service_role;

-- 3. Candidate lookup
CREATE OR REPLACE FUNCTION public.samtal_a9_candidates(p_call uuid,p_company uuid,p_job uuid,p_token uuid,p_name text,p_phone text,p_address text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE c samtal_calls; result jsonb; ids uuid[]; v_phone text; spoken text; n text; a text; st text; overflow boolean;
BEGIN
 IF NOT samtal_safety_live(p_call,p_company,p_job,p_token) THEN RETURN jsonb_build_object('status','stopped'); END IF;
 SELECT * INTO c FROM samtal_calls WHERE id=p_call AND company_id=p_company;
 IF length(coalesce(p_name,''))>200 OR length(coalesce(p_address,''))>200 OR length(coalesce(p_phone,''))>100 THEN RAISE EXCEPTION 'invalid_matching_input'; END IF;
 v_phone:=CASE WHEN c.kind='telefonsamtal' THEN samtal_a9_phone(c.caller_phone) ELSE NULL END;
 spoken:=samtal_a9_phone(p_phone); n:=samtal_a9_text(p_name); a:=samtal_a9_text(p_address);
 -- The street part (before the first comma), so an address said with or without the town finds the customer.
 st:=samtal_a9_text(split_part(coalesce(p_address,''),',',1));
 WITH hit AS (
  (SELECT x.id,x.company_id,x.name,x.phone,x.address,x.place,x.created_at FROM customers x WHERE x.company_id=p_company AND x.phone IS NOT NULL AND (samtal_a9_phone(x.phone)=v_phone OR samtal_a9_phone(x.phone)=spoken) ORDER BY x.created_at DESC,x.id LIMIT 21)
  UNION
  -- Names: equal, or one is the other's leading words (a first name only); the code decides what is a match.
  (SELECT id,company_id,name,phone,address,place,created_at FROM customers WHERE company_id=p_company AND n<>'' AND (samtal_a9_text(name)=n OR samtal_a9_text(name) LIKE n||' %' OR n LIKE samtal_a9_text(name)||' %') ORDER BY created_at DESC,id LIMIT 21)
  UNION
  -- Addresses: the same street with or without a town; different towns are told apart by the code.
  (SELECT id,company_id,name,phone,address,place,created_at FROM customers WHERE company_id=p_company AND st<>'' AND (samtal_a9_text(split_part(coalesce(address,''),',',1))=st OR samtal_a9_text(address) LIKE st||' %' OR st LIKE samtal_a9_text(split_part(coalesce(address,''),',',1))||' %') ORDER BY created_at DESC,id LIMIT 21)
 ), limited AS (SELECT id,company_id,name,phone,address,place FROM hit ORDER BY created_at DESC,id LIMIT 21)
 SELECT coalesce(jsonb_agg(to_jsonb(limited)),'[]'),coalesce(array_agg(id),'{}'),count(*)>20 INTO result,ids,overflow FROM limited;
 INSERT INTO samtal_a9_matches(company_id,call_id,customer_candidates,customer_truncated) VALUES(p_company,p_call,ids,overflow)
 ON CONFLICT(company_id,call_id) DO UPDATE SET customer_candidates=excluded.customer_candidates,customer_truncated=excluded.customer_truncated
 WHERE samtal_a9_matches.state='pending';
 PERFORM samtal_v2_deadline(least(c.delete_after,(SELECT lease_until FROM samtal_jobs WHERE id=p_job)));
 RETURN jsonb_build_object('status','ok','customers',CASE WHEN overflow THEN (SELECT coalesce(jsonb_agg(v),'[]') FROM jsonb_array_elements(result) WITH ORDINALITY t(v,i) WHERE i<=20) ELSE result END,'customer_truncated',overflow);
END $$;


-- 4. Saving a match
CREATE OR REPLACE FUNCTION public.samtal_a9_save(p_call uuid, p_company uuid, p_job uuid, p_token uuid, p_customer jsonb, p_assignment jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE m samtal_a9_matches; customer uuid; assignment uuid; quote uuid; result_state text; c samtal_calls; deadline timestamptz;
BEGIN
 IF NOT samtal_safety_live(p_call,p_company,p_job,p_token) THEN RETURN jsonb_build_object('status','stopped'); END IF;
 SELECT * INTO m FROM samtal_a9_matches WHERE company_id=p_company AND call_id=p_call FOR UPDATE;
 SELECT * INTO c FROM samtal_calls WHERE company_id=p_company AND id=p_call;
 SELECT least(c.delete_after,lease_until) INTO deadline FROM samtal_jobs WHERE id=p_job;
 IF m.call_id IS NULL THEN RETURN jsonb_build_object('status','stopped'); END IF;
 IF m.state<>'pending' THEN RETURN jsonb_build_object('status','repeat','state',m.state); END IF;
 IF octet_length(coalesce(p_customer::text,''))>8000 OR octet_length(coalesce(p_assignment::text,''))>8000 THEN RAISE EXCEPTION 'invalid_matching_input'; END IF;
 customer:=nullif(p_customer->>'customer_id','')::uuid; assignment:=nullif(p_assignment->>'assignment_id','')::uuid; quote:=nullif(p_assignment->>'quote_id','')::uuid;
 IF customer IS NOT NULL AND (NOT customer=ANY(m.customer_candidates) OR NOT EXISTS(SELECT 1 FROM customers WHERE company_id=p_company AND id=customer)) THEN RETURN jsonb_build_object('status','invalid_customer'); END IF;
 IF assignment IS NOT NULL AND (NOT assignment=ANY(m.assignment_candidates) OR NOT EXISTS(SELECT 1 FROM threads WHERE company_id=p_company AND customer_id=customer AND id=assignment AND status<>'stangd')) THEN RETURN jsonb_build_object('status','invalid_assignment'); END IF;
 IF quote IS NOT NULL AND NOT EXISTS(SELECT 1 FROM quotes WHERE company_id=p_company AND thread_id=assignment AND id=quote AND version=(SELECT max(version) FROM quotes WHERE company_id=p_company AND thread_id=assignment)) THEN RETURN jsonb_build_object('status','invalid_quote'); END IF;
 -- A clearly new customer is not a review case: the code decided 'new' (name and address heard, and no candidate that
 -- could be the same customer), so no alternatives are left. The handoff checks again for an exact duplicate.
 IF customer IS NULL AND p_customer->>'state'='new' AND p_assignment IS NULL AND jsonb_array_length(coalesce(p_customer->'alternatives','[]'::jsonb))=0 AND NOT m.customer_truncated THEN result_state:='new';
 ELSIF customer IS NULL OR m.customer_truncated OR m.assignment_truncated OR p_assignment->>'state'='ambiguous' THEN result_state:='pending';
 ELSIF assignment IS NOT NULL AND p_assignment->>'state'='linked' THEN result_state:='resolved';
 ELSIF p_assignment->>'state' IN('new','general') THEN result_state:=p_assignment->>'state'; ELSE result_state:='pending'; END IF;
 UPDATE samtal_a9_matches SET customer_id=customer,assignment_id=CASE WHEN result_state='resolved' THEN assignment END,intent=p_assignment->>'intent',
 state=result_state,quote_id=CASE WHEN result_state='resolved' THEN quote END,quote_requested=coalesce((p_assignment->>'quoteRequested')::boolean,false),version=version+1 WHERE company_id=p_company AND call_id=p_call;
 UPDATE samtal_calls SET customer_id=customer,thread_id=CASE WHEN result_state='resolved' THEN assignment END WHERE company_id=p_company AND id=p_call;
 IF result_state='pending' THEN UPDATE samtal_jobs SET state='paused',lease_token=NULL,lease_until=NULL,error_code='matching_needs_review' WHERE id=p_job; END IF;
 PERFORM samtal_v2_deadline(deadline);
 RETURN jsonb_build_object('status',result_state,'version',m.version+1);
END $function$;

-- 5. Handoff to Inkorg
CREATE OR REPLACE FUNCTION public.samtal_a10_handoff(p_call uuid, p_company uuid, p_version integer, p_request uuid, p_customer uuid, p_assignment uuid, p_create boolean, p_identity jsonb, p_title text, p_actor uuid DEFAULT NULL::uuid, p_job uuid DEFAULT NULL::uuid, p_token uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE c samtal_calls; m samtal_a9_matches; r samtal_a10_handoffs; cust uuid; tid uuid; mid uuid;
 n text; a text; ph text; candidates uuid[]; body text; deadline timestamptz;
BEGIN
 c:=samtal_safety_lock(p_call,p_company);
 IF c.id IS NULL OR c.classification<>'jobb' OR c.content_deleted_at IS NOT NULL OR c.delete_after<=clock_timestamp()
 OR EXISTS(SELECT 1 FROM samtal_tenant_state WHERE company_id=p_company AND retired_at IS NOT NULL) THEN RETURN jsonb_build_object('status','not_found'); END IF;
 PERFORM 1 FROM companies WHERE id=p_company AND active FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
 IF p_actor IS NULL THEN
  IF NOT samtal_safety_live(p_call,p_company,p_job,p_token) THEN RETURN jsonb_build_object('status','stopped'); END IF;
  deadline:=least(c.delete_after,(SELECT lease_until FROM samtal_jobs WHERE id=p_job));
 ELSE
  IF NOT EXISTS(SELECT 1 FROM company_members WHERE company_id=p_company AND user_id=p_actor AND(role='ägare' OR c.user_id=p_actor)) THEN RETURN jsonb_build_object('status','not_found'); END IF;
  deadline:=c.delete_after;
 END IF;
 SELECT * INTO m FROM samtal_a9_matches WHERE company_id=p_company AND call_id=p_call FOR UPDATE;
 IF m.call_id IS NULL OR m.state='deleted' OR p_request IS NULL THEN RETURN jsonb_build_object('status','not_found'); END IF;
 SELECT * INTO r FROM samtal_a10_handoffs WHERE company_id=p_company AND call_id=p_call;
 IF FOUND THEN
  IF p_customer IS NOT NULL AND p_customer IS DISTINCT FROM r.customer_id OR p_assignment IS NOT NULL AND p_assignment IS DISTINCT FROM r.thread_id THEN RETURN jsonb_build_object('status','conflict'); END IF;
  RETURN jsonb_build_object('status','ok','repeat',true,'customer_id',r.customer_id,'thread_id',r.thread_id,'message_id',r.message_id);
 END IF;
 IF m.version<>p_version THEN RETURN jsonb_build_object('status','stale'); END IF;
 IF p_title IS NULL OR length(trim(p_title))=0 OR length(p_title)>200 OR octet_length(coalesce(p_identity::text,''))>2000 THEN RETURN jsonb_build_object('status','invalid_input'); END IF;
 IF p_actor IS NULL AND NOT (m.state='new' AND p_create AND p_customer IS NOT DISTINCT FROM m.customer_id AND p_assignment IS NULL) AND (p_create OR m.state<>'resolved' OR p_customer IS DISTINCT FROM m.customer_id OR p_assignment IS DISTINCT FROM m.assignment_id) THEN RETURN jsonb_build_object('status','review_required'); END IF;
 IF p_create THEN
  IF p_actor IS NULL AND m.state<>'new' THEN RETURN jsonb_build_object('status','review_required'); END IF;
  cust:=p_customer;
  IF cust IS NULL THEN
   n:=nullif(trim(p_identity->>'name'),''); a:=nullif(trim(p_identity->>'address'),''); ph:=samtal_a9_phone(p_identity->>'phone');
   IF n IS NULL OR a IS NULL OR length(n)>200 OR length(a)>200 THEN RETURN jsonb_build_object('status','identity_required'); END IF;
   SELECT coalesce(array_agg(id),'{}') INTO candidates FROM customers WHERE company_id=p_company AND
    (samtal_a9_text(name)=samtal_a9_text(n) AND (samtal_a9_text(address)=samtal_a9_text(a) OR samtal_a9_text(address) LIKE samtal_a9_text(a)||' %' OR samtal_a9_text(a) LIKE samtal_a9_text(address)||' %') OR ph IS NOT NULL AND samtal_a9_phone(phone)=ph);
   IF cardinality(candidates)>1 THEN RETURN jsonb_build_object('status','customer_ambiguous'); END IF;
   IF cardinality(candidates)=1 THEN
    SELECT id INTO cust FROM customers WHERE id=candidates[1] AND company_id=p_company AND samtal_a9_text(name)=samtal_a9_text(n) AND (samtal_a9_text(address)=samtal_a9_text(a) OR samtal_a9_text(address) LIKE samtal_a9_text(a)||' %' OR samtal_a9_text(a) LIKE samtal_a9_text(address)||' %');
    IF cust IS NULL THEN RETURN jsonb_build_object('status','customer_conflict'); END IF;
   ELSE
    INSERT INTO customers(company_id,name,address,place,phone) VALUES(p_company,n,a,nullif(left(trim(coalesce(p_identity->>'place','')),200),''),ph) RETURNING id INTO cust;
   END IF;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM customers WHERE id=cust AND company_id=p_company) THEN RAISE EXCEPTION 'invalid_customer'; END IF;
  SELECT coalesce(array_agg(id),'{}') INTO candidates FROM threads WHERE company_id=p_company AND customer_id=cust AND status NOT IN('stangd','vunnen')
   AND samtal_a9_text(job)=samtal_a9_text(p_title) AND samtal_a9_text(place)=samtal_a9_text(coalesce(p_identity->>'address',(SELECT address FROM customers WHERE id=cust AND company_id=p_company)));
  IF cardinality(candidates)>1 THEN RAISE EXCEPTION 'assignment_ambiguous'; END IF;
  tid:=candidates[1];
  IF tid IS NULL THEN INSERT INTO threads(company_id,customer_id,job,place,channel,status) VALUES(p_company,cust,p_title,coalesce(p_identity->>'address',(SELECT address FROM customers WHERE id=cust AND company_id=p_company)),'samtal','svar') RETURNING id INTO tid; END IF;
 ELSE
  cust:=p_customer; tid:=p_assignment;
  IF cust IS NULL OR tid IS NULL OR NOT(cust=ANY(m.customer_candidates) OR cust=m.customer_id) OR NOT(tid=ANY(m.assignment_candidates) OR tid=m.assignment_id) THEN RETURN jsonb_build_object('status','invalid_choice'); END IF;
 END IF;
 PERFORM 1 FROM threads WHERE id=tid AND company_id=p_company AND customer_id=cust AND status<>'stangd' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'invalid_assignment'; END IF;
 -- The complete Inkorg message saved by the worker (every work item, quantity, material and appointment), so the
 -- existing quote engine reads all of it; older calls keep the description or first work item.
 body:=coalesce(nullif(left(c.extraction->>'handoff_text',30000),''),nullif(c.extraction#>>'{interpretation,fields,description,value}',''),nullif(c.extraction#>>'{voice_note,work,0}',''),p_title);
 -- Added to an existing assignment: the existing quote engine keeps earlier work unless it is changed or removed here.
 IF NOT p_create THEN body:=left('Tillägg till pågående uppdrag: tidigare arbeten, antal och tider i tråden gäller om de inte ändras eller tas bort nedan.'||chr(10)||body,30000); END IF;
 INSERT INTO messages(company_id,thread_id,"from",channel,text,provider_message_id,sent_at)
 VALUES(p_company,tid,'kund','samtal',body,'samtal-a10:'||p_call::text,c.started_at) RETURNING id INTO mid;
 UPDATE threads SET read=false,last_message_at=greatest(last_message_at,c.started_at) WHERE id=tid AND company_id=p_company;
 INSERT INTO samtal_a10_handoffs(company_id,call_id,customer_id,thread_id,message_id,request_id) VALUES(p_company,p_call,cust,tid,mid,p_request);
 UPDATE samtal_a9_matches SET customer_id=cust,assignment_id=tid,quote_id=CASE WHEN p_actor IS NULL THEN quote_id ELSE NULL END,
 intent=CASE WHEN p_create THEN 'new_assignment' WHEN p_actor IS NOT NULL AND assignment_id IS DISTINCT FROM tid THEN 'ambiguous' ELSE intent END,
 quote_requested=quote_requested OR coalesce((c.extraction#>>'{voice_note,quote,needed}')::boolean,false) OR coalesce((c.extraction#>>'{interpretation,quote_ready}')::boolean,false),state='resolved',version=version+1 WHERE company_id=p_company AND call_id=p_call;
 UPDATE samtal_calls SET customer_id=cust,thread_id=tid WHERE id=p_call AND company_id=p_company;
 IF p_actor IS NOT NULL THEN UPDATE samtal_jobs SET state='done',step='klar',lease_token=NULL,lease_until=NULL,error_code=NULL WHERE call_id=p_call AND company_id=p_company AND state='paused'; END IF;
 IF p_job IS NOT NULL THEN UPDATE samtal_jobs SET state='done',step='klar',lease_token=NULL,lease_until=NULL,error_code=NULL WHERE id=p_job AND company_id=p_company; END IF;
 PERFORM samtal_v2_deadline(deadline);
 RETURN jsonb_build_object('status','ok','customer_id',cust,'thread_id',tid,'message_id',mid);
END $function$;
