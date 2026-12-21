-- Auto-reply gate v2 (IP-A1, PROPOSED, not applied): an automatic e-mail reply goes only to the person who wrote, only
-- for a mail that came in as a request or through our own mail headers, and only with content a person would not need
-- to check. WhatsApp is decided exactly as before: every change below is limited to e-mail threads.
--
-- Runs after docs/channels/channel-autoreply-runtime.sql, channel-autoreply-timing.sql, autoreply-price-guard.sql,
-- autoreply-reply-safety.sql, autoreply-price-kinds.sql and case-conversations.sql (all applied). It contains
-- docs/channels/autoreply-draft-origin.sql (never applied): apply this file INSTEAD of that one, never both.
--
-- What it does, for e-mail threads only:
--   1. Recipient binding. The sender proof gets from_address, the verified From address of the customer's mail. An
--      automatic reply needs lower(customers.email) = from_address; otherwise the reply stays a draft. A forwarded
--      offer answered by a third party, a form mail whose address came from the body, or two merged customers can no
--      longer receive an automatic reply meant for someone else. estim_channel_autoreply_verify_email_send, the last
--      check before email-send delivers, asks the same, and estim_channel_autoreply_verified_recipient returns the
--      bound address, which email-send must send to instead of reading customers.email again (IP-A3).
--   2. Intake verdict. The proof gets intake: forfragan, header_join, svar_utan_join, triage_skipped, triage_failed,
--      merge_suggested, form or no_reply, and auto_submitted (the mail carried an automatic-reply marker). Only
--      forfragan and header_join may get an automatic reply. Intake writes them through
--      estim_record_email_sender_proof_v2 (IP-A2, falling back to today's recorder on PGRST202/42883); a proof
--      without them (today's recorder) never passes.
--   3. Draft origin (the semantics of docs/channels/autoreply-draft-origin.sql): only a draft the customer's own AI job
--      wrote, unchanged since, with the interpretation exactly as the server saved it, may go out. Pending jobs are
--      cancelled when a person changes the draft or the interpretation, moves, splits or merges messages, links a
--      message to a case or makes a new-job choice, and through estim_channel_autoreply_cancel_thread, which the
--      server functions call before a person's own AI run ("Försök igen", startCaseAi), since those runs have no
--      ai_jobs row. Jobs a person's action queued are marked with estim_ai_job_mark_person_started (IP-E).
--   4. Content. Any warning holds the draft (informational lines belong in draft_notices, which never hold it). An
--      attached "Offert" holds it, because the automatic path cannot deliver the PDF. A reply that names the total of
--      a sent or accepted fixed-price quote holds it. Amounts are also found as SEK, tkr, €, "kr 5000" and ranges with
--      thousands groups (estim_autoreply_has_amount; never bare digit runs such as an org number, phone or bankgiro
--      in the signature). A substantive reply is held by interpretation warnings, something unclear, a "warn" fact in
--      the interpretation or in threads.facts (the warnings code adds), or a customer question not answerable now; a
--      reply verified as a plain question or acknowledgement without an amount is not. The confidence rule is today's
--      (estim_autoreply_block_reason; auto_send_allowed is not read). A mail marked as an automatic reply gets no
--      automatic reply while one has gone out since a person last replied.
--   5. CASES. "Latest customer message" and "answered since" are read across the case_conversations group, in the
--      snapshot, the enqueue and prepare_send. Storing or linking a customer message cancels the conversation's
--      pending jobs. A reply released before dispatch never counts as an answer.
--   6. Queue. An e-mail job expires 12 hours after it is due (a hold for quiet hours moves that along); it is queued
--      even while another reply is being sent, and the worker waits for that send, at most 15 minutes. An expired job,
--      one stuck behind another reply and one out of attempts (5) before dispatch end with a warning on the draft, the
--      review mark and a notice marker. finish and cancel mark a reserved, never dispatched reply as not sent, as
--      abort_send does; a member's cancel answers busy instead of skipping a job the worker holds. Every e-mail job's
--      end, and a hold decided before anything was queued, is kept in channel_autoreply_outcomes (outcome, reason,
--      needs_notice), readable by the company's members.
--   7. estim_finish_send: an automatic e-mail reply leaves the conversation unread, and after an acknowledgement
--      (reply safety 'kvittens', e.g. "jag återkommer") the conversation keeps its status instead of becoming
--      "skickad".
--
-- WhatsApp: estim_prepare_auto_send (the older WhatsApp auto-send) is not touched. In the shared functions every
-- addition is behind a check that the thread or message is e-mail, and docs/channels/tests/autoreply-gate-v2-sql.test.ts
-- runs the same WhatsApp conversations on today's functions and on these and compares every result.
--
-- ORDER: applying this before IP-A2 is deployed turns e-mail auto-reply OFF for every company, also those whose setting
-- still shows "always" or "deadline": a proof without from_address and intake never passes, so every e-mail reply waits
-- for a person. Nothing goes to the wrong person meanwhile. Deploy A2 (calling estim_record_email_sender_proof_v2 with
-- the PGRST202 fallback) together with or right after applying this.
-- Apply while no e-mail auto-reply is waiting (channel_autoreply_jobs pending or sending on an e-mail thread): a draft
-- written before this file has no origin record and stays a draft for a person.
--
-- The guard in section 0 stops the transaction unless each replaced function's body is today's version or this file's
-- (so it can run again). Today's versions, compare by hand with
--   SELECT p.proname, md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.proname IN (...);
--   estim_record_reply_safety                   2e89b49fee76136a7526c136d1458f22
--   _estim_channel_autoreply_build_snapshot     44b86bbdeb12be67e701c04285626ba9
--   estim_channel_autoreply_prepare_send        7247b8e654990e31a8fcc1046e8e4145
--   estim_channel_autoreply_enqueue             99429efb3b5dca3229a727e450aec1e3
--   estim_channel_autoreply_due                 409407b38914a9cc49ed11d0448b34ab
--   estim_channel_autoreply_claim               4a8669bb740c87d332b6e94af64db292
--   estim_channel_autoreply_hold                0d06bafc54d1d5e722f46e872d3948f1
--   estim_channel_autoreply_finish              33ec71f3b18a81318d0e29eec136ccd9
--   estim_channel_autoreply_record_delivery     8e6def67de19e1ef74deb33f378b41cf
--   estim_channel_autoreply_verify_email_send   b3d1ad2e8ff0698a5470cedab7e4fab0
--   estim_channel_autoreply_abort_send          de7da2be08c15c7a91c3f87144988858
--   estim_channel_autoreply_require_approval    fdc573e0d31cf278b4e0862dc80896eb
--   estim_finish_send                           8669249921b1bab2f08babcb639f948f
-- (estim_record_reply_safety was read from production on 11 Dec 2026; the others are the bodies of the files named
-- above with line endings left out. Nine of them were applied from docs/channels, not from supabase/migrations, so
-- production may have drifted: the guard is what catches that. docs/channels/tests/autoreply-gate-v2-sql.test.ts checks
-- these values, the guard's, and that each replaced function differs only by the edits marked "Gate v2".)
--
-- No edge function is redeployed and no app code changes. Undo with docs/channels/autoreply-gate-v2-rollback.sql.
-- One transaction; safe to run again.
BEGIN;

-- 0. Enforced guard: stop unless every replaced function is today's version (or this file's, when it runs again) and
--    the objects this file builds on exist.
DO $pre$
DECLARE
  r record;
  v_sum text;
BEGIN
  IF to_regclass('public.case_conversations') IS NULL OR to_regclass('public.case_message_links') IS NULL
     OR to_regclass('public.case_choices') IS NULL THEN
    RAISE EXCEPTION 'case conversation tables are missing: apply docs/channels/case-conversations.sql first';
  END IF;
  IF to_regclass('public.company_autoreply_price_kinds') IS NULL OR to_regclass('public.draft_reply_safety') IS NULL
     OR to_regclass('public.channel_autoreply_sender_proof') IS NULL OR to_regclass('public.sent_quotes') IS NULL THEN
    RAISE EXCEPTION 'auto-reply objects are missing: apply the runtime, price-guard, reply-safety and price-kinds files first';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('public.estim_record_reply_safety(uuid,text,text,integer)', '2e89b49fee76136a7526c136d1458f22', 'ead7bfdf17e4cf47ccb9259bd281bbe7'),
    ('public._estim_channel_autoreply_build_snapshot(uuid,uuid,uuid,uuid)', '44b86bbdeb12be67e701c04285626ba9', '75bb489b0fa72acb99babf70bd9077ad'),
    ('public.estim_channel_autoreply_prepare_send(uuid,uuid,uuid)', '7247b8e654990e31a8fcc1046e8e4145', '9a55c1f84162da97cb19ebb23886fc90'),
    ('public.estim_channel_autoreply_enqueue(uuid,uuid,timestamptz,timestamptz)', '99429efb3b5dca3229a727e450aec1e3', '88592b2bcd079474d3907f5d872389f2'),
    ('public.estim_channel_autoreply_due(integer)', '409407b38914a9cc49ed11d0448b34ab', 'bc9333a0a6c8b58ed0c8fcc4d30de04d'),
    ('public.estim_channel_autoreply_claim(uuid)', '4a8669bb740c87d332b6e94af64db292', '37825bd7b1f24039805081f65d5f0ea7'),
    ('public.estim_channel_autoreply_hold(uuid,uuid,timestamptz)', '0d06bafc54d1d5e722f46e872d3948f1', '4b7db5ffce9dbd44083037be3ae600d9'),
    ('public.estim_channel_autoreply_finish(uuid,uuid,text,text)', '33ec71f3b18a81318d0e29eec136ccd9', '259b7ab42448dd3d49e395eaa041c071'),
    ('public.estim_channel_autoreply_record_delivery(uuid,uuid,uuid,boolean,text,text)', '8e6def67de19e1ef74deb33f378b41cf', '42bff613aa2e5f5c0667e41355dcdfd7'),
    ('public.estim_channel_autoreply_verify_email_send(uuid)', 'b3d1ad2e8ff0698a5470cedab7e4fab0', 'ca39256322e878781e01bf2d83c34173'),
    ('public.estim_channel_autoreply_abort_send(uuid,uuid,uuid)', 'de7da2be08c15c7a91c3f87144988858', 'a49a725e9b817d8ada9d637cfcd48028'),
    ('public.estim_channel_autoreply_require_approval(uuid,uuid,text)', 'fdc573e0d31cf278b4e0862dc80896eb', '3244f9c7bc9cb08e392857b57ddb35f1'),
    ('public.estim_finish_send(uuid,boolean,text,text)', '8669249921b1bab2f08babcb639f948f', 'ba03a8b058f4099e60ee0cbbb3148f45')
  ) AS f(sig, today_md5, gate_md5) LOOP
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_sum FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig);
    IF v_sum IS NULL THEN
      RAISE EXCEPTION '% is missing: apply the files this one builds on first', r.sig;
    END IF;
    IF v_sum NOT IN (r.today_md5, r.gate_md5) THEN
      RAISE EXCEPTION '% differs from the expected version (%); stop and compare before applying', r.sig, v_sum;
    END IF;
  END LOOP;
END $pre$;

-- 1. Sender proof: who wrote, and how the mail came in ------------------------------------------------------------
ALTER TABLE public.channel_autoreply_sender_proof ADD COLUMN IF NOT EXISTS from_address text
  CONSTRAINT channel_autoreply_sender_proof_from_address
  CHECK (from_address IS NULL OR from_address ~ '^[^[:space:]@<>]+@[^[:space:]@<>]+$' AND from_address = lower(from_address));
ALTER TABLE public.channel_autoreply_sender_proof ADD COLUMN IF NOT EXISTS intake text
  CONSTRAINT channel_autoreply_sender_proof_intake
  CHECK (intake IN ('forfragan', 'header_join', 'svar_utan_join', 'triage_skipped', 'triage_failed', 'merge_suggested', 'form', 'no_reply'));
-- The mail carried an automatic-reply marker (Auto-Submitted other than "no", X-Autoreply, X-Autorespond, Precedence
-- auto_reply, X-Estim-Auto): the one-reply limit then applies, so two automatic responders cannot answer each other.
ALTER TABLE public.channel_autoreply_sender_proof ADD COLUMN IF NOT EXISTS auto_submitted boolean NOT NULL DEFAULT false;

-- Trusted intake only (service_role). Like estim_record_email_sender_proof the first proof of a message wins, so a
-- later call can never turn a proof into a better one. p_from_address is the address in From, never one read from
-- the body or Reply-To; anything that is not one plain address is stored as NULL, which never passes.
-- Intake (IP-A2) calls this instead of estim_record_email_sender_proof and falls back to that one on PGRST202/42883.
CREATE OR REPLACE FUNCTION public.estim_record_email_sender_proof_v2(
  p_company_id uuid, p_message_id uuid, p_checked boolean, p_status text, p_from_address text, p_intake text,
  p_auto_submitted boolean DEFAULT false
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_from text := lower(btrim(COALESCE(p_from_address, '')));
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('verified', 'unverified', 'unknown') THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = '22023';
  END IF;
  IF p_intake IS NULL OR p_intake NOT IN ('forfragan', 'header_join', 'svar_utan_join', 'triage_skipped', 'triage_failed',
                                          'merge_suggested', 'form', 'no_reply') THEN
    RAISE EXCEPTION 'invalid_intake' USING ERRCODE = '22023';
  END IF;
  IF v_from !~ '^[^[:space:]@<>]+@[^[:space:]@<>]+$' THEN v_from := NULL; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.messages
    WHERE id = p_message_id AND company_id = p_company_id AND "from" = 'kund' AND channel = 'email'
  ) THEN
    RETURN false;
  END IF;
  INSERT INTO public.channel_autoreply_sender_proof(message_id, company_id, checked, status, checked_at, from_address, intake, auto_submitted)
  VALUES (p_message_id, p_company_id, COALESCE(p_checked, false), p_status, now(), v_from, p_intake, COALESCE(p_auto_submitted, false))
  ON CONFLICT (message_id) DO NOTHING;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.estim_record_email_sender_proof_v2(uuid, uuid, boolean, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_record_email_sender_proof_v2(uuid, uuid, boolean, text, text, text, boolean) TO service_role;

-- 2. New tables ------------------------------------------------------------------------------------------------------
-- 2a. How each e-mail auto-reply ended: a queued job (job_id), or an AI job whose draft the gate held before anything
--     was queued (ai_job_id). The first end recorded wins. Members read their own company's rows (the inbox shows "why
--     was this not sent automatically"); only the functions in this file write.
--     needs_notice marks an end where a person must act (held at send time, expired, stuck, failed) and nobody has
--     been told: the notice worker (IP-C) reads needs_notice AND noticed_at IS NULL and calls
--     estim_channel_autoreply_outcome_noticed after it mailed.
CREATE TABLE IF NOT EXISTS public.channel_autoreply_outcomes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid UNIQUE REFERENCES public.channel_autoreply_jobs(id) ON DELETE CASCADE,
  ai_job_id uuid UNIQUE REFERENCES public.ai_jobs(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  thread_id uuid NOT NULL REFERENCES public.threads(id) ON DELETE CASCADE,
  trigger_message_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('sent', 'draft', 'cancelled', 'failed')),
  reason text NOT NULL,
  needs_notice boolean NOT NULL DEFAULT false,
  noticed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(job_id, ai_job_id) = 1)
);
CREATE INDEX IF NOT EXISTS channel_autoreply_outcomes_thread ON public.channel_autoreply_outcomes (company_id, thread_id, created_at DESC);
CREATE INDEX IF NOT EXISTS channel_autoreply_outcomes_notice ON public.channel_autoreply_outcomes (created_at) WHERE needs_notice AND noticed_at IS NULL;
REVOKE ALL ON public.channel_autoreply_outcomes FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.channel_autoreply_outcomes TO authenticated, service_role;
ALTER TABLE public.channel_autoreply_outcomes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS company_read ON public.channel_autoreply_outcomes;
CREATE POLICY company_read ON public.channel_autoreply_outcomes FOR SELECT TO authenticated USING (company_id = public.my_company());

-- 2b. The automatic e-mail replies that were reserved, with the reply kind reply safety verified for the draft
--     ('fraga', 'kvittens' or NULL). estim_finish_send reads it. Server only.
CREATE TABLE IF NOT EXISTS public.channel_autoreply_messages (
  message_id uuid PRIMARY KEY REFERENCES public.messages(id) ON DELETE CASCADE,
  job_id uuid REFERENCES public.channel_autoreply_jobs(id) ON DELETE SET NULL,
  company_id uuid NOT NULL,
  thread_id uuid NOT NULL,
  reply_kind text CHECK (reply_kind IN ('fraga', 'kvittens')),
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.channel_autoreply_messages FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.channel_autoreply_messages TO service_role;
ALTER TABLE public.channel_autoreply_messages ENABLE ROW LEVEL SECURITY;

-- 2c. AI jobs a person's action queued (move, split, new case, new-job choice, merge redraft). Never sealed, so their
--     drafts never go out automatically. Written by estim_ai_job_mark_person_started. Server only.
CREATE TABLE IF NOT EXISTS public.ai_job_person_started (
  job_id uuid PRIMARY KEY REFERENCES public.ai_jobs(id) ON DELETE CASCADE,
  company_id uuid NOT NULL,
  thread_id uuid NOT NULL,
  marked_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.ai_job_person_started FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ai_job_person_started TO service_role;
ALTER TABLE public.ai_job_person_started ENABLE ROW LEVEL SECURITY;

-- 2d. Informational lines for a draft that must not hold it (write-reply moves them here from warnings, IP-F).
--     Members read; the server writes. Nothing in this file reads it: a notice never holds a reply.
CREATE TABLE IF NOT EXISTS public.draft_notices (
  draft_id uuid PRIMARY KEY REFERENCES public.drafts(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  thread_id uuid NOT NULL REFERENCES public.threads(id) ON DELETE CASCADE,
  notices jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(notices) = 'array'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.draft_notices FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.draft_notices TO authenticated;
GRANT ALL ON public.draft_notices TO service_role;
ALTER TABLE public.draft_notices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS company_read ON public.draft_notices;
CREATE POLICY company_read ON public.draft_notices FOR SELECT TO authenticated USING (company_id = public.my_company());

-- 3. Draft origin (as proposed in docs/channels/autoreply-draft-origin.sql) ------------------------------------------
-- Three server-only tables. No policies and no grants to signed-in users; the service role may read them; only the
-- functions in this file write them. "The server" is a write made as service_role; a signed-in user's write, and any
-- write inside a function a signed-in user calls, is not. The records are kept for every channel, but only the
-- e-mail gate reads them.
CREATE TABLE IF NOT EXISTS public.ai_job_origin (
  job_id uuid PRIMARY KEY REFERENCES public.ai_jobs(id) ON DELETE CASCADE,
  company_id uuid NOT NULL,
  thread_id uuid NOT NULL,
  incoming_message_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.thread_ai_interpretation (
  thread_id uuid PRIMARY KEY REFERENCES public.threads(id) ON DELETE CASCADE,
  company_id uuid NOT NULL,
  interpretation_md5 text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
-- carried: a signed-in user set the attachments or documents, and no AI draft has replaced them since.
CREATE TABLE IF NOT EXISTS public.draft_ai_origin (
  draft_id uuid PRIMARY KEY REFERENCES public.drafts(id) ON DELETE CASCADE,
  company_id uuid NOT NULL,
  thread_id uuid NOT NULL,
  carried boolean NOT NULL DEFAULT false,
  content_md5 text,
  sealed_job_id uuid,
  sealed_message_id uuid,
  confidence text,
  sealed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.ai_job_origin, public.thread_ai_interpretation, public.draft_ai_origin FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ai_job_origin, public.thread_ai_interpretation, public.draft_ai_origin TO service_role;
ALTER TABLE public.ai_job_origin ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.thread_ai_interpretation ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.draft_ai_origin ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.estim_draft_origin_digest(
  p_text text, p_channel text, p_attachments jsonb, p_document_ids jsonb, p_warnings jsonb, p_needs_review boolean
) RETURNS text LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT md5(jsonb_build_array(COALESCE(p_text, ''), COALESCE(p_channel, ''), COALESCE(p_attachments, '[]'::jsonb),
                               COALESCE(p_document_ids, '[]'::jsonb), COALESCE(p_warnings, '[]'::jsonb),
                               COALESCE(p_needs_review, true))::text)
$$;
REVOKE ALL ON FUNCTION public.estim_draft_origin_digest(text, text, jsonb, jsonb, jsonb, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_draft_origin_digest(text, text, jsonb, jsonb, jsonb, boolean) TO service_role;

-- AI jobs the server created for a real customer message (a service_role insert whose message has a provider id).
CREATE OR REPLACE FUNCTION public.estim_ai_job_origin_track() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.incoming_message_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.messages m
       WHERE m.id = NEW.incoming_message_id AND m.company_id = NEW.company_id AND m.thread_id = NEW.thread_id
         AND m."from" = 'kund' AND m.provider_message_id IS NOT NULL) THEN
    INSERT INTO public.ai_job_origin(job_id, company_id, thread_id, incoming_message_id)
    VALUES (NEW.id, NEW.company_id, NEW.thread_id, NEW.incoming_message_id)
    ON CONFLICT (job_id) DO NOTHING;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.estim_ai_job_origin_track() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS ai_job_origin_track ON public.ai_jobs;
CREATE TRIGGER ai_job_origin_track AFTER INSERT ON public.ai_jobs
  FOR EACH ROW WHEN (current_user = 'service_role') EXECUTE FUNCTION public.estim_ai_job_origin_track();

-- The interpretation as the server last saved it; a signed-in user's change removes the record.
CREATE OR REPLACE FUNCTION public.estim_thread_interpretation_track() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.interpretation IS NOT DISTINCT FROM OLD.interpretation
     AND NEW.company_id IS NOT DISTINCT FROM OLD.company_id THEN
    RETURN NULL;
  END IF;
  IF TG_ARGV[0] = 'server' AND NEW.interpretation IS NOT NULL THEN
    INSERT INTO public.thread_ai_interpretation(thread_id, company_id, interpretation_md5)
    VALUES (NEW.id, NEW.company_id, md5(NEW.interpretation::text))
    ON CONFLICT (thread_id) DO UPDATE
      SET company_id = EXCLUDED.company_id, interpretation_md5 = EXCLUDED.interpretation_md5, recorded_at = now();
  ELSE
    DELETE FROM public.thread_ai_interpretation WHERE thread_id = NEW.id;
    -- A person changed the interpretation (question list, browser): an e-mail reply waiting on it stops.
    IF TG_ARGV[0] = 'other' AND TG_OP = 'UPDATE' AND NEW.channel = 'email' THEN
      PERFORM public._estim_autoreply_cancel(NEW.company_id, NEW.id, 'person:interpretation', false);
    END IF;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.estim_thread_interpretation_track() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS thread_interpretation_server ON public.threads;
DROP TRIGGER IF EXISTS thread_interpretation_other ON public.threads;
CREATE TRIGGER thread_interpretation_server AFTER INSERT OR UPDATE OF interpretation, company_id ON public.threads
  FOR EACH ROW WHEN (current_user = 'service_role') EXECUTE FUNCTION public.estim_thread_interpretation_track('server');
CREATE TRIGGER thread_interpretation_other AFTER INSERT OR UPDATE OF interpretation, company_id ON public.threads
  FOR EACH ROW WHEN (current_user <> 'service_role') EXECUTE FUNCTION public.estim_thread_interpretation_track('other');

-- Drafts: never refuses a write. A change by anyone but the server empties the record. A server change that is a new
-- AI draft (new text, not edited) stores the checksum, still unconfirmed; any other server change empties the record.
CREATE OR REPLACE FUNCTION public.estim_draft_origin_track() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_server boolean := TG_ARGV[0] = 'server';
  v_att boolean;
  v_doc boolean;
  v_carried boolean;
  v_md5 text := NULL;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.draft_ai_origin(draft_id, company_id, thread_id, carried)
    VALUES (NEW.id, NEW.company_id, NEW.thread_id, NOT v_server)
    ON CONFLICT (draft_id) DO UPDATE
      SET company_id = EXCLUDED.company_id, thread_id = EXCLUDED.thread_id, carried = EXCLUDED.carried,
          content_md5 = NULL, sealed_job_id = NULL, sealed_message_id = NULL, confidence = NULL, sealed_at = NULL,
          updated_at = now();
    RETURN NULL;
  END IF;

  IF ROW(NEW.company_id, NEW.thread_id, NEW.text, NEW.channel, NEW.attachments, NEW.document_ids, NEW.warnings, NEW.needs_review, NEW.edited)
     IS NOT DISTINCT FROM
     ROW(OLD.company_id, OLD.thread_id, OLD.text, OLD.channel, OLD.attachments, OLD.document_ids, OLD.warnings, OLD.needs_review, OLD.edited) THEN
    RETURN NULL;
  END IF;

  v_att := NEW.attachments IS DISTINCT FROM OLD.attachments;
  v_doc := NEW.document_ids IS DISTINCT FROM OLD.document_ids;
  SELECT carried INTO v_carried FROM public.draft_ai_origin WHERE draft_id = NEW.id FOR UPDATE;
  -- A draft without a record is treated as changed by a person.
  IF NOT FOUND THEN v_carried := true; END IF;

  IF NOT v_server THEN
    v_carried := v_carried OR v_att OR v_doc;
  ELSIF NOT COALESCE(NEW.edited, true) AND length(trim(COALESCE(NEW.text, ''))) > 0 AND NEW.text IS DISTINCT FROM OLD.text THEN
    -- A new AI draft. Attachments and documents a person set count as replaced only when this write changed them
    -- or they are empty; otherwise the draft stays for a person.
    v_carried := v_carried AND NOT (
      (v_att OR COALESCE(NEW.attachments, '[]'::jsonb) = '[]'::jsonb)
      AND (v_doc OR COALESCE(NEW.document_ids, '[]'::jsonb) = '[]'::jsonb));
    IF NOT v_carried THEN
      v_md5 := public.estim_draft_origin_digest(NEW.text, NEW.channel, NEW.attachments, NEW.document_ids, NEW.warnings, NEW.needs_review);
    END IF;
  END IF;

  INSERT INTO public.draft_ai_origin(draft_id, company_id, thread_id, carried, content_md5)
  VALUES (NEW.id, NEW.company_id, NEW.thread_id, v_carried, v_md5)
  ON CONFLICT (draft_id) DO UPDATE
    SET company_id = EXCLUDED.company_id, thread_id = EXCLUDED.thread_id, carried = EXCLUDED.carried,
        content_md5 = EXCLUDED.content_md5, sealed_job_id = NULL, sealed_message_id = NULL, confidence = NULL,
        sealed_at = NULL, updated_at = now();
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.estim_draft_origin_track() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS draft_origin_server ON public.drafts;
DROP TRIGGER IF EXISTS draft_origin_other ON public.drafts;
CREATE TRIGGER draft_origin_server AFTER INSERT OR UPDATE ON public.drafts
  FOR EACH ROW WHEN (current_user = 'service_role') EXECUTE FUNCTION public.estim_draft_origin_track('server');
CREATE TRIGGER draft_origin_other AFTER INSERT OR UPDATE ON public.drafts
  FOR EACH ROW WHEN (current_user <> 'service_role') EXECUTE FUNCTION public.estim_draft_origin_track('other');

-- Confirming a draft, only inside estim_record_reply_safety, for a running job the server created for this customer
-- message and no person's action queued; the draft unedited and exactly as saved; the interpretation the server's.
CREATE OR REPLACE FUNCTION public._estim_draft_origin_seal(p_job_id uuid, p_draft_id uuid, p_text text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j public.ai_jobs;
  d public.drafts;
  t public.threads;
  v_confidence text;
BEGIN
  SELECT * INTO j FROM public.ai_jobs WHERE id = p_job_id AND state = 'running';
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO d FROM public.drafts WHERE id = p_draft_id AND thread_id = j.thread_id AND company_id = j.company_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO t FROM public.threads WHERE id = j.thread_id AND company_id = j.company_id;
  IF FOUND THEN
    v_confidence := nullif(lower(trim(COALESCE(t.interpretation->>'confidence', ''))), '');
    IF v_confidence IS NOT NULL
       AND NOT COALESCE(d.edited, true) AND d.text IS NOT DISTINCT FROM p_text AND length(trim(COALESCE(d.text, ''))) > 0
       AND j.incoming_message_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.ai_job_origin o
                   WHERE o.job_id = j.id AND o.company_id = j.company_id AND o.thread_id = j.thread_id
                     AND o.incoming_message_id = j.incoming_message_id)
       AND NOT EXISTS (SELECT 1 FROM public.ai_job_person_started ps WHERE ps.job_id = j.id)
       AND EXISTS (SELECT 1 FROM public.thread_ai_interpretation i
                   WHERE i.thread_id = t.id AND i.company_id = t.company_id
                     AND i.interpretation_md5 = md5(t.interpretation::text)) THEN
      UPDATE public.draft_ai_origin
        SET sealed_job_id = j.id, sealed_message_id = j.incoming_message_id, confidence = v_confidence,
            sealed_at = now(), updated_at = now()
        WHERE draft_id = d.id AND company_id = d.company_id AND thread_id = d.thread_id AND NOT carried
          AND content_md5 = public.estim_draft_origin_digest(d.text, d.channel, d.attachments, d.document_ids, d.warnings, d.needs_review);
      IF FOUND THEN RETURN true; END IF;
    END IF;
  END IF;
  UPDATE public.draft_ai_origin
    SET sealed_job_id = NULL, sealed_message_id = NULL, confidence = NULL, sealed_at = NULL, updated_at = now()
    WHERE draft_id = d.id;
  RETURN false;
END $$;
REVOKE ALL ON FUNCTION public._estim_draft_origin_seal(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- True only when the draft has a confirmed record for this customer message, is still exactly what the server wrote,
-- and the confidence on the conversation is still the one saved with it.
CREATE OR REPLACE FUNCTION public.estim_draft_origin_ok(p_draft public.drafts, p_interpretation jsonb, p_message_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_message_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.draft_ai_origin o
    WHERE o.draft_id = (p_draft).id AND o.company_id = (p_draft).company_id AND o.thread_id = (p_draft).thread_id
      AND o.sealed_at IS NOT NULL AND NOT o.carried AND o.sealed_message_id = p_message_id
      AND NOT COALESCE((p_draft).edited, true)
      AND o.content_md5 = public.estim_draft_origin_digest((p_draft).text, (p_draft).channel, (p_draft).attachments,
                                                           (p_draft).document_ids, (p_draft).warnings, (p_draft).needs_review)
      AND o.confidence = nullif(lower(trim(COALESCE(p_interpretation->>'confidence', ''))), ''))
$$;
REVOKE ALL ON FUNCTION public.estim_draft_origin_ok(public.drafts, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_draft_origin_ok(public.drafts, jsonb, uuid) TO service_role;

-- A job a person's action queued (IP-E calls this right after queueing it). Server only.
CREATE OR REPLACE FUNCTION public.estim_ai_job_mark_person_started(p_job_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.ai_job_person_started(job_id, company_id, thread_id)
  SELECT id, company_id, thread_id FROM public.ai_jobs WHERE id = p_job_id
  ON CONFLICT (job_id) DO NOTHING;
  DELETE FROM public.ai_job_origin WHERE job_id = p_job_id;
  RETURN EXISTS (SELECT 1 FROM public.ai_job_person_started WHERE job_id = p_job_id);
END $$;
REVOKE ALL ON FUNCTION public.estim_ai_job_mark_person_started(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_ai_job_mark_person_started(uuid) TO service_role;

-- Drafts that exist now get an empty record: unconfirmed, so they stay drafts for a person.
INSERT INTO public.draft_ai_origin(draft_id, company_id, thread_id)
SELECT id, company_id, thread_id FROM public.drafts
ON CONFLICT (draft_id) DO NOTHING;

-- 4. Conversation helpers (CASES) ------------------------------------------------------------------------------------
-- The case itself plus every case of its conversation (case_conversations). Without a row: the case alone, as today.
CREATE OR REPLACE FUNCTION public.estim_autoreply_conversation(p_company_id uuid, p_thread_id uuid)
RETURNS TABLE (conv_thread_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_thread_id
  UNION
  SELECT c2.thread_id FROM public.case_conversations c1
  JOIN public.case_conversations c2 ON c2.company_id = c1.company_id AND c2.conversation_id = c1.conversation_id
  WHERE c1.thread_id = p_thread_id AND c1.company_id = p_company_id
$$;
REVOKE ALL ON FUNCTION public.estim_autoreply_conversation(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_autoreply_conversation(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public._estim_autoreply_is_email(p_company_id uuid, p_thread_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.threads WHERE id = p_thread_id AND company_id = p_company_id AND channel = 'email')
$$;
REVOKE ALL ON FUNCTION public._estim_autoreply_is_email(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._estim_autoreply_is_email(uuid, uuid) TO service_role;

-- The newest customer message of the conversation.
CREATE OR REPLACE FUNCTION public.estim_autoreply_latest_customer(p_company_id uuid, p_thread_id uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT m.id FROM public.messages m
  WHERE m.company_id = p_company_id AND m."from" = 'kund'
    AND m.thread_id IN (SELECT conv_thread_id FROM public.estim_autoreply_conversation(p_company_id, p_thread_id))
  ORDER BY m.created_at DESC, m.id DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.estim_autoreply_latest_customer(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_autoreply_latest_customer(uuid, uuid) TO service_role;

-- A reply released before it was handed to the provider (abort, cancel, expired lease) never reached anyone.
CREATE OR REPLACE FUNCTION public._estim_autoreply_released(p_status text, p_error text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT p_status = 'not_sent' AND p_error IN ('Avbrutet innan utskick', 'Lease expired before dispatch')
$$;
REVOKE ALL ON FUNCTION public._estim_autoreply_released(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._estim_autoreply_released(text, text) TO service_role;

-- Has anyone answered the trigger message anywhere in the conversation? A reply still being sent is not an answer
-- yet (the worker waits for it, _estim_autoreply_email_waits); an automatic reply to this very message is, unless it
-- was released before dispatch.
CREATE OR REPLACE FUNCTION public.estim_autoreply_replied_since(p_company_id uuid, p_thread_id uuid, p_trigger_message_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.messages trig, public.messages m
    WHERE trig.id = p_trigger_message_id AND trig.company_id = p_company_id
      AND m.company_id = p_company_id AND m."from" <> 'kund'
      AND m.thread_id IN (SELECT conv_thread_id FROM public.estim_autoreply_conversation(p_company_id, p_thread_id))
      AND ((m.delivery_status = 'sent' AND m.created_at >= trig.created_at)
           OR (trig.provider_message_id IS NOT NULL AND m.in_reply_to = trig.provider_message_id
               AND (m."from" = 'ai' OR m.delivery_status = 'sent')
               AND NOT public._estim_autoreply_released(m.delivery_status, m.delivery_error))))
$$;
REVOKE ALL ON FUNCTION public.estim_autoreply_replied_since(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_autoreply_replied_since(uuid, uuid, uuid) TO service_role;

-- An e-mail job waits while another reply in its conversation is being sent.
CREATE OR REPLACE FUNCTION public._estim_autoreply_email_waits(p_company_id uuid, p_thread_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public._estim_autoreply_is_email(p_company_id, p_thread_id) AND EXISTS (
    SELECT 1 FROM public.messages m
    WHERE m.company_id = p_company_id AND m."from" <> 'kund' AND m.delivery_status = 'sending'
      AND m.thread_id IN (SELECT conv_thread_id FROM public.estim_autoreply_conversation(p_company_id, p_thread_id)))
$$;
REVOKE ALL ON FUNCTION public._estim_autoreply_email_waits(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._estim_autoreply_email_waits(uuid, uuid) TO service_role;

-- 5. Content rules ---------------------------------------------------------------------------------------------------
-- An amount in a reply, wider than the price guard's "kr / kronor / :-": also SEK, tkr, €, euro, "kr 5000",
-- "SEK 5 000", "€50" and ranges written with thousands groups and no unit ("12 000-15 000", "12 000 till 15 000").
-- Plain digit runs joined by a dash are NOT amounts: every e-mail ends with the company's signature, whose org number
-- (556677-8899), phone (0701-234567), bankgiro (5050-1055) and opening hours (0800-1600) have that shape. A unit-less
-- amount or range counts only right after a price word.
-- If supabase/functions/_shared/amounts.ts gets the same pattern, only for e-mail: that file is shared with WhatsApp,
-- whose behaviour must not change.
CREATE OR REPLACE FUNCTION public.estim_autoreply_has_amount(p_text text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT COALESCE(p_text, '') ~* '[0-9](?:[[:space:]\u00a0\u202f.][0-9]{3})*(?:,[0-9]+)?[[:space:]\u00a0\u202f]*(?:kr\M|kronor|:-|sek\M|tkr\M|€|euro)'
      OR COALESCE(p_text, '') ~* '(?:\m(?:kr|sek|tkr)|€)[.:]?[[:space:]\u00a0\u202f]*[0-9]'
      OR COALESCE(p_text, '') ~ '\m[0-9]{1,3}(?:[[:space:]\u00a0\u202f.][0-9]{3})+[[:space:]\u00a0\u202f]*(?:-|–|—|till)[[:space:]\u00a0\u202f]*[0-9]{1,3}(?:[[:space:]\u00a0\u202f.][0-9]{3})+\M'
      -- Without a unit only within 25 characters after a price word in the same sentence (a line break is allowed),
      -- and never a number that starts with 0 (times, phone numbers): "pris 15000-20000", "ca. 15 000", "c:a 15000",
      -- "Totalpris: 18000", "Materialkostnaden blir 8000", "ROT-avdraget blir 4500", "Summa: 12 500",
      -- "Totalt 15000", "mellan 10 000 och 15 000", "Det kostar för 2 rum 15000". The signature has no price word.
      OR COALESCE(p_text, '') ~* '(?:[[:alpha:]]*(?:pris|kostnad|avdrag)[[:alpha:]]*|\m(?:kostar|ca|cirka|c:a|runt|mellan|ungefär|summa|summan|totalt|blir)\M)[.:]?[^.!?]{0,25}\m[1-9](?:[0-9]{0,2}(?:[[:space:]\u00a0\u202f.][0-9]{3})+|[0-9]{3,})\M'
      -- "15 000 inkl moms", "12 000 exkl. moms".
      OR COALESCE(p_text, '') ~* '\m[1-9][0-9]{0,2}(?:[[:space:]\u00a0\u202f.]?[0-9]{3})*[[:space:]\u00a0\u202f]*(?:inkl|exkl)\.?[[:space:]\u00a0\u202f]*moms'
$$;
REVOKE ALL ON FUNCTION public.estim_autoreply_has_amount(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_autoreply_has_amount(text) TO service_role;

-- Does the text name the total of a sent fixed-price quote of the conversation that is still open or accepted?
-- Digit groups are joined first ("48 500", "48.500" and "48 500" all read as 48500); the total must stand alone.
CREATE OR REPLACE FUNCTION public._estim_autoreply_names_fixed_total(p_company_id uuid, p_thread_id uuid, p_text text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_text text := COALESCE(p_text, '');
  v_prev text;
  v_total numeric;
  i integer := 0;
BEGIN
  LOOP
    v_prev := v_text;
    v_text := regexp_replace(v_text, '([0-9])[[:space:]\u00a0\u202f.]([0-9]{3})(?![0-9])', '\1\2', 'g');
    i := i + 1;
    EXIT WHEN v_text = v_prev OR i >= 6;
  END LOOP;
  FOR v_total IN
    SELECT round(v.x::numeric)
    FROM public.sent_quotes sq
    CROSS JOIN LATERAL (VALUES (sq.snapshot #>> '{totals,betala}'), (sq.snapshot #>> '{totals,inkl}'),
                               (sq.snapshot #>> '{totals,exkl}')) v(x)
    WHERE sq.company_id = p_company_id AND sq.prisform = 'fast' AND sq.superseded_at IS NULL
      AND sq.decision IN ('pending', 'accepted', 'proceeded')
      AND sq.thread_id IN (SELECT conv_thread_id FROM public.estim_autoreply_conversation(p_company_id, p_thread_id))
      AND v.x ~ '^[0-9]+(\.[0-9]+)?$'
  LOOP
    IF v_total > 0 AND v_text ~ ('(^|[^0-9])' || v_total::text || '([^0-9]|$)') THEN RETURN true; END IF;
  END LOOP;
  RETURN false;
END $$;
REVOKE ALL ON FUNCTION public._estim_autoreply_names_fixed_total(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._estim_autoreply_names_fixed_total(uuid, uuid, text) TO service_role;

-- 6. The e-mail gate --------------------------------------------------------------------------------------------------
-- Why this draft may not go out automatically for this customer message, or NULL. Read by the snapshot (draftSafe,
-- gateReason) and by prepare_send. Reasons: trigger, sender, recipient, intake, draft, edited, warnings, origin,
-- quote_attachment, fixed_price, confidence, price, interpretation, limit.
CREATE OR REPLACE FUNCTION public.estim_autoreply_email_gate(p_thread public.threads, p_draft public.drafts, p_trigger public.messages)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  t public.threads := p_thread;
  d public.drafts := p_draft;
  m public.messages := p_trigger;
  p public.channel_autoreply_sender_proof;
  v_interp jsonb := COALESCE(p_thread.interpretation, '{}'::jsonb);
  v_customer text;
  v_safe text;
  v_allowed boolean;
  v_amount boolean;
  v_block text;
  v_attachment jsonb;
  v_last_person timestamptz;
  v_ai_in_row integer;
BEGIN
  IF t.id IS NULL OR m.id IS NULL OR m.thread_id IS DISTINCT FROM t.id OR m.company_id IS DISTINCT FROM t.company_id
     OR m."from" IS DISTINCT FROM 'kund' THEN
    RETURN 'trigger';
  END IF;

  -- Sender: a positive DMARC/SPF proof for this exact message, no sender waiting for approval.
  SELECT * INTO p FROM public.channel_autoreply_sender_proof WHERE message_id = m.id AND company_id = t.company_id;
  IF NOT FOUND OR NOT p.checked OR p.status <> 'verified' OR t.pending_sender IS NOT NULL THEN RETURN 'sender'; END IF;

  -- 1. Recipient: the reply goes to customers.email, so that must be the address that wrote.
  SELECT lower(btrim(email)) INTO v_customer FROM public.customers WHERE id = t.customer_id AND company_id = t.company_id;
  IF p.from_address IS NULL OR v_customer IS NULL OR v_customer = '' OR p.from_address <> v_customer THEN
    RETURN 'recipient';
  END IF;

  -- 2. Intake: a request triage read, or a reply joined through our own mail headers.
  IF p.intake IS NULL OR p.intake NOT IN ('forfragan', 'header_join') THEN RETURN 'intake'; END IF;

  -- The draft itself.
  IF d.id IS NULL OR d.thread_id IS DISTINCT FROM t.id OR d.company_id IS DISTINCT FROM t.company_id
     OR d.channel IS DISTINCT FROM t.channel OR length(btrim(COALESCE(d.text, ''))) = 0 THEN
    RETURN 'draft';
  END IF;
  IF COALESCE(d.edited, true) THEN RETURN 'edited'; END IF;
  -- 4. Any warning holds the draft, with or without the review mark.
  IF d.warnings IS NOT NULL AND d.warnings <> 'null'::jsonb
     AND (jsonb_typeof(d.warnings) <> 'array' OR jsonb_array_length(d.warnings) > 0) THEN
    RETURN 'warnings';
  END IF;

  -- 3. Origin: the customer's own AI job wrote exactly this draft, and the interpretation is still exactly the one the
  --    server saved (a member's question-list edit or browser write changes it without changing the confidence).
  IF NOT public.estim_draft_origin_ok(d, t.interpretation, m.id) THEN RETURN 'origin'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.thread_ai_interpretation i
                 WHERE i.thread_id = t.id AND i.company_id = t.company_id
                   AND i.interpretation_md5 = md5(t.interpretation::text)) THEN
    RETURN 'origin';
  END IF;

  -- 4. An attached quote: the automatic path sends no quote PDF.
  IF jsonb_typeof(d.attachments) = 'array' THEN
    FOR v_attachment IN SELECT value FROM jsonb_array_elements(d.attachments) LOOP
      IF jsonb_typeof(v_attachment) = 'string' AND (v_attachment #>> '{}') LIKE 'Offert%' THEN RETURN 'quote_attachment'; END IF;
    END LOOP;
  END IF;

  -- 4. A fixed price is a person's word: never repeated automatically.
  IF public._estim_autoreply_names_fixed_total(t.company_id, t.id, d.text) THEN RETURN 'fixed_price'; END IF;

  -- The shared rule (price guard, reply safety, price kinds), exactly as WhatsApp has it.
  v_safe := public.estim_reply_safety_kind(d);
  v_allowed := public.estim_autoreply_price_allowed(t.company_id, 'email', t.id, d.text, d.attachments);
  v_block := public.estim_autoreply_block_reason(t.interpretation, d.text, d.attachments, v_allowed, v_safe);
  IF v_block IS NOT NULL THEN RETURN v_block; END IF;

  -- 4. Wider amounts: like the price guard, only at "hög" with list prices allowed.
  v_amount := public.estim_autoreply_has_amount(d.text);
  IF v_amount AND (nullif(lower(trim(COALESCE(v_interp->>'confidence', ''))), '') IS DISTINCT FROM 'hög'
                   OR NOT COALESCE(v_allowed, false)) THEN
    RETURN 'price';
  END IF;

  -- 4. The interpretation's own signals, and the warnings code adds to threads.facts (address conflict, "hör till ett
  --    annat ärende", "Ej i prislista", an unread quote, an address not saved), hold a substantive reply. A reply verified
  --    as a plain question or acknowledgement, without an amount, says nothing they could make wrong, so the
  --    reply-safety rule for "låg" keeps working. auto_send_allowed is not read: interpret-request derives it from
  --    "hög", and the confidence rule stays the one estim_autoreply_block_reason has.
  IF NOT (COALESCE(v_safe IN ('fraga', 'kvittens'), false) AND NOT v_amount) THEN
    IF (jsonb_typeof(t.facts) = 'array' AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(t.facts) f
          WHERE (jsonb_typeof(f) = 'array' AND f->>0 = 'warn') OR (jsonb_typeof(f) = 'object' AND f->>'kind' = 'warn')))
       OR (jsonb_typeof(v_interp->'warnings') = 'array' AND jsonb_array_length(v_interp->'warnings') > 0)
       OR (jsonb_typeof(v_interp->'unclear') = 'array' AND jsonb_array_length(v_interp->'unclear') > 0)
       OR (jsonb_typeof(v_interp->'facts') = 'array' AND EXISTS (
             SELECT 1 FROM jsonb_array_elements(v_interp->'facts') f WHERE f->>'kind' = 'warn'))
       OR (jsonb_typeof(v_interp->'customer_questions') = 'array' AND EXISTS (
             SELECT 1 FROM jsonb_array_elements(v_interp->'customer_questions') q
             WHERE (q->'answerable_now') IS DISTINCT FROM 'true'::jsonb)) THEN
      RETURN 'interpretation';
    END IF;
  END IF;

  -- 4. Loops with other automatic responders. Counted across the conversation since a person's last reply:
  --    - a mail marked as an automatic reply (proof auto_submitted) gets none once one automatic reply went out;
  --    - any mail gets none once two automatic replies in a row went out, marker or not (a ticket system or CRM
  --      acknowledging from the customer's own address without headers): the third waits for a person.
  --    Requests and header-joined replies otherwise keep question rounds going.
  SELECT max(created_at) INTO v_last_person FROM public.messages
    WHERE company_id = t.company_id AND "from" = 'vv' AND delivery_status = 'sent'
      AND thread_id IN (SELECT conv_thread_id FROM public.estim_autoreply_conversation(t.company_id, t.id));
  SELECT count(*) INTO v_ai_in_row FROM public.messages
    WHERE company_id = t.company_id AND "from" = 'ai'
      AND (delivery_status IN ('sent', 'sending')
           OR (delivery_status = 'not_sent' AND NOT public._estim_autoreply_released(delivery_status, delivery_error)))
      AND created_at > COALESCE(v_last_person, '-infinity'::timestamptz)
      AND thread_id IN (SELECT conv_thread_id FROM public.estim_autoreply_conversation(t.company_id, t.id));
  IF v_ai_in_row >= 2 OR (p.auto_submitted AND v_ai_in_row >= 1) THEN
    RETURN 'limit';
  END IF;

  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.estim_autoreply_email_gate(public.threads, public.drafts, public.messages) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_autoreply_email_gate(public.threads, public.drafts, public.messages) TO service_role;

-- 7. Ends, cancellations and the queue's own upkeep -------------------------------------------------------------------
-- Records how an e-mail job ended; the first end recorded wins, and nothing is recorded for WhatsApp. An end where a
-- person must act is marked for the notice worker: held at send time, expired, stuck behind another reply, failed.
-- A person's own cancel, a newer message and a superseded job need no notice.
CREATE OR REPLACE FUNCTION public._estim_autoreply_outcome(p_job_id uuid, p_outcome text, p_reason text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.channel_autoreply_outcomes(job_id, company_id, thread_id, trigger_message_id, outcome, reason, needs_notice)
  SELECT j.id, j.company_id, j.thread_id, j.trigger_message_id, p_outcome, left(COALESCE(nullif(p_reason, ''), 'none'), 120),
         p_outcome = 'failed' OR (p_outcome = 'draft' AND COALESCE(p_reason, '') <> 'off')
  FROM public.channel_autoreply_jobs j
  JOIN public.threads t ON t.id = j.thread_id AND t.company_id = j.company_id AND t.channel = 'email'
  WHERE j.id = p_job_id
  ON CONFLICT (job_id) DO NOTHING
$$;
REVOKE ALL ON FUNCTION public._estim_autoreply_outcome(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;

-- The notice worker (IP-C) marks an end as told.
CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_outcome_noticed(p_outcome_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.channel_autoreply_outcomes SET noticed_at = now() WHERE id = p_outcome_id AND noticed_at IS NULL;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_outcome_noticed(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_outcome_noticed(uuid) TO service_role;

-- A warning a person must read on the draft, kept once; with p_review the draft is also marked for review, as
-- estim_channel_autoreply_require_approval does today.
CREATE OR REPLACE FUNCTION public._estim_autoreply_draft_warning(p_company_id uuid, p_thread_id uuid, p_warning text, p_review boolean)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.drafts
    SET warnings = CASE
          WHEN COALESCE(warnings, '[]'::jsonb) @> to_jsonb(ARRAY[p_warning]) THEN warnings
          ELSE COALESCE(warnings, '[]'::jsonb) || to_jsonb(ARRAY[p_warning])
        END,
        needs_review = needs_review OR p_review
    WHERE thread_id = p_thread_id AND company_id = p_company_id
$$;
REVOKE ALL ON FUNCTION public._estim_autoreply_draft_warning(uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated, service_role;

-- A reply reserved but never handed to the provider did not go out: mark it so, as abort_send does. The caller holds
-- the lease row and has checked that dispatch was not attempted.
CREATE OR REPLACE FUNCTION public._estim_autoreply_release(p_message_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_message_id IS NULL THEN RETURN; END IF;
  UPDATE public.messages SET delivery_status = 'not_sent', delivery_error = 'Avbrutet innan utskick'
    WHERE id = p_message_id AND delivery_status = 'sending';
  DELETE FROM public.company_document_deliveries WHERE message_id = p_message_id AND state = 'reserved';
END $$;
REVOKE ALL ON FUNCTION public._estim_autoreply_release(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Cancels the e-mail jobs of a conversation that have not been handed to the provider. p_pending_only leaves a job
-- the worker is sending (a new customer message is caught again by prepare_send). Jobs another transaction holds are
-- skipped rather than waited for, so a person's save never deadlocks with the worker; such a job is still stopped by
-- the draft origin and the conversation check in prepare_send. A sending job's lease is read again under lock: once
-- dispatch was attempted the reply may have gone out, so it is left alone.
CREATE OR REPLACE FUNCTION public._estim_autoreply_cancel(p_company_id uuid, p_thread_id uuid, p_reason text, p_pending_only boolean)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r record;
  l public.channel_autoreply_leases;
  n integer := 0;
BEGIN
  FOR r IN
    SELECT j.id, j.status
    FROM public.channel_autoreply_jobs j
    JOIN public.threads t ON t.id = j.thread_id AND t.company_id = j.company_id AND t.channel = 'email'
    WHERE j.company_id = p_company_id
      AND j.thread_id IN (SELECT conv_thread_id FROM public.estim_autoreply_conversation(p_company_id, p_thread_id))
      AND (j.status = 'pending' OR (NOT p_pending_only AND j.status = 'sending'))
    FOR UPDATE OF j SKIP LOCKED
  LOOP
    IF r.status = 'sending' THEN
      SELECT * INTO l FROM public.channel_autoreply_leases WHERE job_id = r.id FOR UPDATE;
      IF FOUND AND l.dispatch_attempted_at IS NOT NULL THEN CONTINUE; END IF;
      IF FOUND THEN PERFORM public._estim_autoreply_release(l.message_id); END IF;
    END IF;
    UPDATE public.channel_autoreply_jobs SET status = 'cancelled', last_error = left(p_reason, 300) WHERE id = r.id;
    PERFORM public._estim_autoreply_outcome(r.id, 'cancelled', p_reason);
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public._estim_autoreply_cancel(uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated, service_role;

-- A company member stops the automatic reply of a conversation (any member, as for "AI skickar kl 14:30 · Avbryt"),
-- and the server functions call it before a person's own AI run. {cancelled: n, busy: false}, or busy: true when the
-- worker holds a job right now (nothing is changed then; try again in a moment). cancelled 0 for WhatsApp.
CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_cancel_thread(p_thread_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  cid uuid := public.my_company();
BEGIN
  IF cid IS NULL OR auth.uid() IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.company_members WHERE company_id = cid AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501';
  END IF;
  RETURN public._estim_autoreply_cancel_now(cid, p_thread_id, p_reason);
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_cancel_thread(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_cancel_thread(uuid, text) TO authenticated;

-- The same for server code that acts for a person with the service role (company from our own database).
CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_cancel_thread_server(p_company_id uuid, p_thread_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  RETURN public._estim_autoreply_cancel_now(p_company_id, p_thread_id, p_reason);
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_cancel_thread_server(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_cancel_thread_server(uuid, uuid, text) TO service_role;

-- Shared by both: the jobs are locked without waiting first, so a job the worker holds is reported, not skipped.
CREATE OR REPLACE FUNCTION public._estim_autoreply_cancel_now(p_company_id uuid, p_thread_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_reason IS NULL OR p_reason NOT IN ('edit', 'ai', 'case', 'merge', 'split', 'choice', 'manual', 'outside') THEN
    RAISE EXCEPTION 'invalid_reason' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.threads WHERE id = p_thread_id AND company_id = p_company_id) THEN
    RAISE EXCEPTION 'invalid_thread' USING ERRCODE = '22023';
  END IF;
  BEGIN
    PERFORM 1 FROM public.channel_autoreply_jobs j
      WHERE j.company_id = p_company_id AND j.status IN ('pending', 'sending')
        AND j.thread_id IN (SELECT conv_thread_id FROM public.estim_autoreply_conversation(p_company_id, p_thread_id))
      FOR UPDATE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RETURN jsonb_build_object('cancelled', 0, 'busy', true);
  END;
  RETURN jsonb_build_object('cancelled', public._estim_autoreply_cancel(p_company_id, p_thread_id, 'person:' || p_reason, false), 'busy', false);
END $$;
REVOKE ALL ON FUNCTION public._estim_autoreply_cancel_now(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- 3. A person changes an e-mail draft (text, attachments, documents or the edited mark): its conversation's jobs stop.
CREATE OR REPLACE FUNCTION public.estim_autoreply_draft_person_cancel() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF ROW(NEW.text, NEW.attachments, NEW.document_ids, NEW.edited) IS DISTINCT FROM ROW(OLD.text, OLD.attachments, OLD.document_ids, OLD.edited) THEN
    PERFORM public._estim_autoreply_cancel(NEW.company_id, NEW.thread_id, 'person:edit', false);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.estim_autoreply_draft_person_cancel() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS draft_autoreply_person_cancel ON public.drafts;
CREATE TRIGGER draft_autoreply_person_cancel AFTER UPDATE ON public.drafts
  FOR EACH ROW WHEN (current_user <> 'service_role' AND NEW.channel = 'email')
  EXECUTE FUNCTION public.estim_autoreply_draft_person_cancel();

-- 5. A customer e-mail is stored, or a message moves between cases (move, split, merge, new case): the conversations
--    concerned stop their jobs.
CREATE OR REPLACE FUNCTION public.estim_autoreply_message_cancel() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public._estim_autoreply_cancel(NEW.company_id, NEW.thread_id, 'new_message', true);
  ELSE
    PERFORM public._estim_autoreply_cancel(OLD.company_id, OLD.thread_id, 'case', false);
    PERFORM public._estim_autoreply_cancel(NEW.company_id, NEW.thread_id, 'case', false);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.estim_autoreply_message_cancel() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS message_autoreply_cancel_insert ON public.messages;
DROP TRIGGER IF EXISTS message_autoreply_cancel_move ON public.messages;
CREATE TRIGGER message_autoreply_cancel_insert AFTER INSERT ON public.messages
  FOR EACH ROW WHEN (NEW."from" = 'kund' AND NEW.channel = 'email')
  EXECUTE FUNCTION public.estim_autoreply_message_cancel();
CREATE TRIGGER message_autoreply_cancel_move AFTER UPDATE OF thread_id ON public.messages
  FOR EACH ROW WHEN (OLD.thread_id IS DISTINCT FROM NEW.thread_id AND NEW.channel = 'email')
  EXECUTE FUNCTION public.estim_autoreply_message_cancel();

-- 5. A message is linked to a case, or a new-job choice is opened or made.
CREATE OR REPLACE FUNCTION public.estim_autoreply_case_cancel() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_TABLE_NAME = 'case_message_links' THEN
    PERFORM public._estim_autoreply_cancel(NEW.company_id, NEW.thread_id, 'link', NEW.linked_by <> 'person');
  ELSE
    PERFORM public._estim_autoreply_cancel(NEW.company_id, NEW.thread_id, 'choice', false);
    PERFORM public._estim_autoreply_cancel(NEW.company_id, NEW.parent_thread_id, 'choice', false);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.estim_autoreply_case_cancel() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS case_link_autoreply_cancel ON public.case_message_links;
DROP TRIGGER IF EXISTS case_choice_autoreply_cancel ON public.case_choices;
CREATE TRIGGER case_link_autoreply_cancel AFTER INSERT ON public.case_message_links
  FOR EACH ROW EXECUTE FUNCTION public.estim_autoreply_case_cancel();
CREATE TRIGGER case_choice_autoreply_cancel AFTER INSERT OR UPDATE ON public.case_choices
  FOR EACH ROW EXECUTE FUNCTION public.estim_autoreply_case_cancel();

-- 6. Upkeep, run at the start of every estim_channel_autoreply_due. Each ends as a draft or a failure with a warning
--    on the draft, the review mark and a notice marker:
--      stuck_sending  waiting more than 15 minutes on another reply of the conversation that is still "sending";
--      expired        still waiting 12 hours after it was due (a hold for quiet hours moved that along);
--      attempts       out of attempts before dispatch.
--    A job whose reply was handed to the provider is left alone: it may have gone out (IP-A3 decides those). An error
--    here is logged and the batch goes on, so it can never stop WhatsApp's queue.
CREATE OR REPLACE FUNCTION public._estim_channel_autoreply_sweep_email()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r record;
  n integer := 0;
BEGIN
  FOR r IN
    SELECT j.id, j.company_id, j.thread_id, j.trigger_message_id,
           CASE WHEN j.expires_at IS NOT NULL AND j.expires_at <= now() THEN 'expired' ELSE 'stuck_sending' END AS why
    FROM public.channel_autoreply_jobs j
    JOIN public.threads t ON t.id = j.thread_id AND t.company_id = j.company_id AND t.channel = 'email'
    WHERE j.status = 'pending'
      AND ((j.expires_at IS NOT NULL AND j.expires_at <= now())
           OR (j.due_at <= now() - interval '15 minutes' AND EXISTS (
                 SELECT 1 FROM public.messages m
                 WHERE m.company_id = j.company_id AND m."from" <> 'kund' AND m.delivery_status = 'sending'
                   AND m.created_at <= now() - interval '15 minutes'
                   AND m.thread_id IN (SELECT conv_thread_id FROM public.estim_autoreply_conversation(j.company_id, j.thread_id)))))
    FOR UPDATE OF j SKIP LOCKED
  LOOP
    -- Already answered (a person's manual send deletes the draft without any trigger) or a newer message came:
    -- nothing for a person to do, so no warning and no notice.
    IF public.estim_autoreply_latest_customer(r.company_id, r.thread_id) IS DISTINCT FROM r.trigger_message_id
       OR public.estim_autoreply_replied_since(r.company_id, r.thread_id, r.trigger_message_id) THEN
      UPDATE public.channel_autoreply_jobs SET status = 'cancelled', last_error = 'answered' WHERE id = r.id;
      PERFORM public._estim_autoreply_outcome(r.id, 'cancelled', 'answered');
      n := n + 1;
      CONTINUE;
    END IF;
    UPDATE public.channel_autoreply_jobs SET status = 'cancelled', last_error = r.why WHERE id = r.id;
    PERFORM public._estim_autoreply_draft_warning(r.company_id, r.thread_id, CASE r.why
      WHEN 'expired' THEN 'Autosvaret skickades inte i tid. Kontrollera svaret och skicka det själv.'
      ELSE 'Autosvaret väntade på ett annat svar som aldrig blev skickat. Kontrollera konversationen och skicka själv.' END, true);
    PERFORM public._estim_autoreply_outcome(r.id, 'draft', r.why);
    n := n + 1;
  END LOOP;

  FOR r IN
    SELECT j.id, j.company_id, j.thread_id, l.message_id
    FROM public.channel_autoreply_jobs j
    JOIN public.threads t ON t.id = j.thread_id AND t.company_id = j.company_id AND t.channel = 'email'
    LEFT JOIN public.channel_autoreply_leases l ON l.job_id = j.id
    WHERE j.attempts >= 5
      AND (j.status = 'pending'
           OR (j.status = 'sending' AND (l.job_id IS NULL OR (l.lease_expires_at < now() AND l.dispatch_attempted_at IS NULL))))
    FOR UPDATE OF j SKIP LOCKED
  LOOP
    PERFORM public._estim_autoreply_release(r.message_id);
    DELETE FROM public.channel_autoreply_leases WHERE job_id = r.id;
    UPDATE public.channel_autoreply_jobs SET status = 'failed', last_error = 'attempts' WHERE id = r.id;
    PERFORM public._estim_autoreply_draft_warning(r.company_id, r.thread_id,
      'Autosvaret kunde inte skickas efter fem försök. Kontrollera svaret och skicka det själv.', true);
    PERFORM public._estim_autoreply_outcome(r.id, 'failed', 'attempts');
    n := n + 1;
  END LOOP;
  RETURN n;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'estim auto-reply e-mail upkeep failed: %', SQLSTATE;
  RETURN 0;
END $$;
REVOKE ALL ON FUNCTION public._estim_channel_autoreply_sweep_email() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._estim_channel_autoreply_sweep_email() TO service_role;

-- prepare_send's e-mail part: the conversation, the expiry and the gate. 'cancelled', 'draft' or NULL (go on).
CREATE OR REPLACE FUNCTION public._estim_autoreply_email_prepare(
  p_job public.channel_autoreply_jobs, p_thread public.threads, p_incoming public.messages
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  d public.drafts;
  v_reason text;
BEGIN
  IF public.estim_autoreply_latest_customer(p_job.company_id, p_job.thread_id) IS DISTINCT FROM p_incoming.id
     OR public.estim_autoreply_replied_since(p_job.company_id, p_job.thread_id, p_incoming.id) THEN
    PERFORM public._estim_autoreply_outcome(p_job.id, 'cancelled', 'conversation');
    RETURN 'cancelled';
  END IF;
  IF p_job.expires_at IS NOT NULL AND p_job.expires_at <= now() THEN
    PERFORM public._estim_autoreply_draft_warning(p_job.company_id, p_job.thread_id,
      'Autosvaret skickades inte i tid. Kontrollera svaret och skicka det själv.', true);
    PERFORM public._estim_autoreply_outcome(p_job.id, 'draft', 'expired');
    RETURN 'draft';
  END IF;
  SELECT * INTO d FROM public.drafts WHERE thread_id = p_job.thread_id AND company_id = p_job.company_id FOR UPDATE;
  v_reason := public.estim_autoreply_email_gate(p_thread, d, p_incoming);
  IF v_reason IS NOT NULL THEN
    PERFORM public._estim_autoreply_outcome(p_job.id, 'draft', v_reason);
    RETURN 'draft';
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public._estim_autoreply_email_prepare(public.channel_autoreply_jobs, public.threads, public.messages) FROM PUBLIC, anon, authenticated, service_role;

-- prepare_send reserved an e-mail reply: remember the job and the verified reply kind of the draft it copied.
CREATE OR REPLACE FUNCTION public._estim_autoreply_email_reserved(p_job public.channel_autoreply_jobs, p_message_id uuid, p_draft public.drafts)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.channel_autoreply_messages(message_id, job_id, company_id, thread_id, reply_kind)
  VALUES (p_message_id, p_job.id, p_job.company_id, p_job.thread_id, public.estim_reply_safety_kind(p_draft))
  ON CONFLICT (message_id) DO NOTHING
$$;
REVOKE ALL ON FUNCTION public._estim_autoreply_email_reserved(public.channel_autoreply_jobs, uuid, public.drafts) FROM PUBLIC, anon, authenticated, service_role;

-- The snapshot of an AI job held its draft before anything was queued: keep why, against the AI job.
CREATE OR REPLACE FUNCTION public._estim_autoreply_hold_at_source(
  p_ai_job_id uuid, p_company_id uuid, p_thread_id uuid, p_trigger_message_id uuid, p_reason text
) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.channel_autoreply_outcomes(ai_job_id, company_id, thread_id, trigger_message_id, outcome, reason)
  SELECT a.id, a.company_id, a.thread_id, p_trigger_message_id, 'draft', left(p_reason, 120)
  FROM public.ai_jobs a
  WHERE a.id = p_ai_job_id AND a.company_id = p_company_id AND a.thread_id = p_thread_id AND p_reason IS NOT NULL
  ON CONFLICT (ai_job_id) DO NOTHING
$$;
REVOKE ALL ON FUNCTION public._estim_autoreply_hold_at_source(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- finish's e-mail part: release a reserved, never dispatched reply and record the end. A hold the worker read from the
-- snapshot arrives as "approval:approval-required"; the gate is asked again so the real reason is kept. Most early ends
-- were recorded where they happened (prepare_send); an end without a reason is a refused dispatch or the worker's own.
CREATE OR REPLACE FUNCTION public._estim_autoreply_email_finish(p_job_id uuid, p_lease uuid, p_status text, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j public.channel_autoreply_jobs;
  l public.channel_autoreply_leases;
  t public.threads;
  d public.drafts;
  m public.messages;
  v_reason text := regexp_replace(p_reason, '^approval:', '');
BEGIN
  SELECT * INTO j FROM public.channel_autoreply_jobs WHERE id = p_job_id;
  IF NOT FOUND OR NOT public._estim_autoreply_is_email(j.company_id, j.thread_id) THEN RETURN; END IF;
  SELECT * INTO l FROM public.channel_autoreply_leases WHERE job_id = p_job_id AND lease_token = p_lease;
  IF FOUND AND l.dispatch_attempted_at IS NULL THEN
    PERFORM public._estim_autoreply_release(l.message_id);
  END IF;
  IF v_reason = 'approval-required' THEN
    SELECT * INTO t FROM public.threads WHERE id = j.thread_id AND company_id = j.company_id;
    SELECT * INTO d FROM public.drafts WHERE thread_id = j.thread_id AND company_id = j.company_id;
    SELECT * INTO m FROM public.messages WHERE id = j.trigger_message_id;
    v_reason := COALESCE(public.estim_autoreply_email_gate(t, d, m), v_reason);
  END IF;
  PERFORM public._estim_autoreply_outcome(p_job_id,
    CASE WHEN p_status = 'sent' THEN 'sent' WHEN p_status = 'failed' THEN 'failed'
         WHEN p_reason = 'off' OR p_reason LIKE 'approval:%' THEN 'draft' ELSE 'cancelled' END,
    COALESCE(v_reason, CASE
      WHEN p_status <> 'cancelled' THEN NULL
      -- Reserved but dispatch refused (a manual send or a cancel won the race).
      WHEN l.reservation_token IS NOT NULL AND l.dispatch_attempted_at IS NULL THEN 'dispatch_refused'
      ELSE 'worker' END));
END $$;
REVOKE ALL ON FUNCTION public._estim_autoreply_email_finish(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;

-- record_delivery's e-mail part: the end of a dispatched reply.
CREATE OR REPLACE FUNCTION public._estim_autoreply_email_delivered(p_job_id uuid, p_delivered boolean, p_error text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT public._estim_autoreply_outcome(p_job_id, CASE WHEN p_delivered THEN 'sent' ELSE 'failed' END,
    CASE WHEN p_delivered THEN 'sent' ELSE COALESCE(p_error, 'delivery') END)
$$;
REVOKE ALL ON FUNCTION public._estim_autoreply_email_delivered(uuid, boolean, text) FROM PUBLIC, anon, authenticated, service_role;

-- 1. The address email-send must deliver an automatic reply to: the From address the proof is bound to, or NULL when
--    estim_channel_autoreply_verify_email_send would refuse. email-send sends to this instead of reading
--    customers.email a second time (IP-A3), so a change of the card between the check and the send cannot redirect it.
CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_verified_recipient(p_message_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p.from_address
  FROM public.channel_autoreply_leases l
  JOIN public.channel_autoreply_jobs j ON j.id = l.job_id
  JOIN public.messages m ON m.id = l.message_id
  JOIN public.channel_autoreply_sender_proof p ON p.message_id = j.trigger_message_id AND p.company_id = j.company_id
  JOIN public.threads t ON t.id = j.thread_id AND t.company_id = j.company_id
  JOIN public.customers c ON c.id = t.customer_id AND c.company_id = t.company_id
  WHERE l.message_id = p_message_id AND l.reservation_token IS NOT NULL AND l.dispatch_attempted_at IS NOT NULL
    AND j.status = 'sending' AND m."from" = 'ai' AND m.channel = 'email' AND m.delivery_status = 'sending'
    AND m.company_id = j.company_id AND m.thread_id = j.thread_id
    AND p.checked = true AND p.status = 'verified'
    AND p.from_address IS NOT NULL AND p.from_address = lower(btrim(c.email))
    AND p.intake IN ('forfragan', 'header_join')
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_verified_recipient(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_verified_recipient(uuid) TO service_role;

-- 7. Did this automatic e-mail reply only acknowledge ("tack, jag återkommer")? Then the conversation keeps its status.
CREATE OR REPLACE FUNCTION public.estim_autoreply_keeps_status(p_message_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.channel_autoreply_messages WHERE message_id = p_message_id AND reply_kind = 'kvittens')
$$;
REVOKE ALL ON FUNCTION public.estim_autoreply_keeps_status(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_autoreply_keeps_status(uuid) TO service_role;

-- 8. The replaced functions -----------------------------------------------------------------------------------------
-- Each is today's text with only the edits marked "Gate v2" (docs/channels/tests/autoreply-gate-v2-sql.test.ts lists
-- every edit and checks that nothing else differs).

CREATE OR REPLACE FUNCTION public.estim_record_reply_safety(
  p_job_id uuid, p_text text, p_kind text, p_policy_version integer
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE j public.ai_jobs; d public.drafts;
BEGIN
  SELECT * INTO j FROM public.ai_jobs WHERE id = p_job_id AND state = 'running';
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO d FROM public.drafts WHERE thread_id = j.thread_id AND company_id = j.company_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  -- Gate v2 (docs/channels/autoreply-gate-v2.sql): mark this draft as the one the customer's AI job wrote.
  PERFORM public._estim_draft_origin_seal(j.id, d.id, p_text);

  IF p_kind IS NULL OR p_kind NOT IN ('fraga', 'kvittens') OR p_policy_version IS NULL
     OR d.text IS DISTINCT FROM p_text OR d.edited OR d.needs_review
     OR COALESCE(d.warnings, '[]'::jsonb) <> '[]'::jsonb
     OR COALESCE(d.attachments, '[]'::jsonb) <> '[]'::jsonb
     OR COALESCE(d.document_ids, '[]'::jsonb) <> '[]'::jsonb THEN
    DELETE FROM public.draft_reply_safety WHERE draft_id = d.id;
    RETURN false;
  END IF;

  INSERT INTO public.draft_reply_safety(draft_id, company_id, thread_id, kind, content_md5, policy_version)
  VALUES (d.id, d.company_id, d.thread_id, p_kind,
          public.estim_reply_safety_digest(d.text, d.attachments, d.document_ids), p_policy_version)
  ON CONFLICT (draft_id) DO UPDATE
    SET company_id = EXCLUDED.company_id, thread_id = EXCLUDED.thread_id, kind = EXCLUDED.kind,
        content_md5 = EXCLUDED.content_md5, policy_version = EXCLUDED.policy_version, verified_at = now();
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.estim_record_reply_safety(uuid, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_record_reply_safety(uuid, text, text, integer) TO service_role;

CREATE OR REPLACE FUNCTION public._estim_channel_autoreply_build_snapshot(
  p_job_id uuid, p_company_id uuid, p_thread_id uuid, p_trigger_message_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  t public.threads;
  c_active boolean;
  v_channel text;
  s public.company_channel_autoreply;
  v_override boolean;
  latest_in public.messages;
  trig_in public.messages;
  d public.drafts;
  v_replied boolean;
  v_draft_safe boolean;
  v_light_prices boolean;
  v_proof jsonb := NULL;
  p_row public.channel_autoreply_sender_proof;
  -- Gate v2 (docs/channels/autoreply-gate-v2.sql).
  v_gate text;
BEGIN
  SELECT active INTO c_active FROM public.companies WHERE id = p_company_id;
  IF NOT COALESCE(c_active, false) THEN RETURN NULL; END IF;

  SELECT * INTO t FROM public.threads WHERE id = p_thread_id AND company_id = p_company_id;
  IF NOT FOUND OR t.channel NOT IN ('wa', 'email') THEN RETURN NULL; END IF;
  v_channel := CASE WHEN t.channel = 'wa' THEN 'whatsapp' ELSE 'email' END;

  SELECT * INTO trig_in FROM public.messages
    WHERE id = p_trigger_message_id AND company_id = p_company_id AND thread_id = p_thread_id AND "from" = 'kund';
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT * INTO latest_in FROM public.messages
    WHERE company_id = p_company_id AND thread_id = p_thread_id AND "from" = 'kund'
    ORDER BY created_at DESC, id DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT * INTO s FROM public.company_channel_autoreply
    WHERE company_id = p_company_id AND channel = v_channel;

  SELECT light_prices INTO v_light_prices FROM public.company_autoreply_price
    WHERE company_id = p_company_id AND channel = v_channel;

  SELECT enabled INTO v_override FROM public.channel_autoreply_thread_overrides
    WHERE thread_id = p_thread_id AND company_id = p_company_id;
  IF NOT FOUND AND v_channel = 'whatsapp' THEN
    -- Preserve explicit WhatsApp per-thread overrides stored before this module was applied.
    v_override := t.whatsapp_auto_override;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.messages
    WHERE company_id = p_company_id AND thread_id = p_thread_id AND "from" <> 'kund'
      AND (
        delivery_status = 'sending'
        OR (delivery_status = 'sent' AND created_at >= trig_in.created_at)
        OR (trig_in.provider_message_id IS NOT NULL AND in_reply_to = trig_in.provider_message_id
            AND ("from" = 'ai' OR delivery_status = 'sent'))
      )
  ) INTO v_replied;

  SELECT * INTO d FROM public.drafts WHERE thread_id = p_thread_id AND company_id = p_company_id;
  v_draft_safe := FOUND
    AND d.channel = t.channel
    AND length(trim(d.text)) > 0
    AND NOT d.edited
    AND NOT (d.needs_review AND jsonb_array_length(COALESCE(d.warnings, '[]'::jsonb)) > 0)
    AND t.pending_sender IS NULL
    -- Price guard (docs/channels/autoreply-price-guard.sql).
    AND public.estim_autoreply_block_reason(t.interpretation, d.text, d.attachments,
      -- Price kinds (docs/channels/autoreply-price-kinds.sql).
      public.estim_autoreply_price_allowed(p_company_id, v_channel, p_thread_id, d.text, d.attachments),
      public.estim_reply_safety_kind(d)) IS NULL;

  -- Gate v2 (docs/channels/autoreply-gate-v2.sql): e-mail only. The whole conversation counts, a reply still being
  -- sent is waited for instead of counting as an answer, and the e-mail gate decides as prepare_send does.
  IF v_channel = 'email' THEN
    SELECT * INTO latest_in FROM public.messages
      WHERE id = public.estim_autoreply_latest_customer(p_company_id, p_thread_id);
    v_replied := public.estim_autoreply_replied_since(p_company_id, p_thread_id, p_trigger_message_id);
    v_gate := public.estim_autoreply_email_gate(t, d, trig_in);
    v_draft_safe := v_draft_safe AND v_gate IS NULL;
    PERFORM public._estim_autoreply_hold_at_source(p_job_id, p_company_id, p_thread_id, p_trigger_message_id, v_gate);
  END IF;

  IF v_channel = 'email' THEN
    SELECT * INTO p_row FROM public.channel_autoreply_sender_proof
      WHERE message_id = p_trigger_message_id AND company_id = p_company_id;
    IF FOUND THEN
      v_proof := jsonb_build_object(
        'message_id', p_row.message_id,
        'checked', p_row.checked,
        'status', p_row.status,
        'checked_at', to_char(p_row.checked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'job', jsonb_build_object(
      'id', p_job_id,
      'companyId', p_company_id,
      'threadId', p_thread_id,
      'triggerMessageId', p_trigger_message_id
    ),
    'channel', v_channel,
    'setting', jsonb_build_object(
      'channel', v_channel,
      'mode', COALESCE(s.mode, 'off'),
      -- WhatsApp waits like email once wait_minutes is set (docs/channels/channel-autoreply-timing.sql); until then the
      -- older "minutes before the window closes" timing applies.
      'leadMinutes', CASE WHEN v_channel = 'whatsapp' AND s.wait_minutes IS NULL THEN COALESCE(s.lead_minutes, 120) ELSE NULL END,
      'waitMinutes', s.wait_minutes,
      'quietFrom', s.quiet_from,
      'quietTo', s.quiet_to
    ),
    'threadOverride', v_override,
    'latestCustomerMessageId', latest_in.id,
    'lastCustomerAt', to_char(
      COALESCE(CASE WHEN v_channel = 'whatsapp' THEN t.last_customer_wa_at END, trig_in.created_at) AT TIME ZONE 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
    ),
    'repliedSinceCustomer', v_replied,
    'draftSafe', v_draft_safe,
    'senderEvidence', v_proof
  -- Gate v2 (docs/channels/autoreply-gate-v2.sql): why an e-mail draft is not safe, for the worker and the inbox.
  ) || CASE WHEN v_channel = 'email' THEN jsonb_build_object('gateReason', v_gate) ELSE '{}'::jsonb END;
END $$;
REVOKE ALL ON FUNCTION public._estim_channel_autoreply_build_snapshot(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._estim_channel_autoreply_build_snapshot(uuid, uuid, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_prepare_send(
  p_job_id uuid, p_lease uuid, p_trigger_message_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j public.channel_autoreply_jobs;
  l public.channel_autoreply_leases;
  t public.threads;
  incoming public.messages;
  latest_in uuid;
  d public.drafts;
  v_mid uuid;
  v_reservation uuid := gen_random_uuid();
  v_channel text;
  v_doc record;
  v_prev_mid uuid;
  v_requested boolean;
  -- Gate v2 (docs/channels/autoreply-gate-v2.sql).
  v_gate text;
BEGIN
  SELECT * INTO j FROM public.channel_autoreply_jobs WHERE id = p_job_id AND status = 'sending' FOR UPDATE;
  IF NOT FOUND OR j.trigger_message_id IS DISTINCT FROM p_trigger_message_id THEN
    -- Gate v2 (docs/channels/autoreply-gate-v2.sql): each early end of an e-mail job keeps its reason (nothing is recorded for WhatsApp).
    PERFORM public._estim_autoreply_outcome(j.id, 'cancelled', 'trigger');
    RETURN jsonb_build_object('action', 'cancelled');
  END IF;

  SELECT * INTO l FROM public.channel_autoreply_leases
    WHERE job_id = j.id AND lease_token = p_lease AND lease_expires_at > now()
      AND dispatch_attempted_at IS NULL AND reservation_token IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_lease' USING ERRCODE = '42501'; END IF;

  IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = j.company_id AND active) THEN
    PERFORM public._estim_autoreply_outcome(j.id, 'cancelled', 'company_inactive'); -- Gate v2 (docs/channels/autoreply-gate-v2.sql)
    RETURN jsonb_build_object('action', 'cancelled');
  END IF;

  -- Serialize against manual send (estim_prepare_send also locks threads FOR UPDATE).
  SELECT * INTO t FROM public.threads WHERE id = j.thread_id AND company_id = j.company_id FOR UPDATE;
  IF NOT FOUND OR t.channel NOT IN ('wa', 'email') THEN
    RETURN jsonb_build_object('action', 'cancelled');
  END IF;
  v_channel := CASE WHEN t.channel = 'wa' THEN 'whatsapp' ELSE 'email' END;

  SELECT * INTO incoming FROM public.messages
    WHERE id = p_trigger_message_id AND company_id = j.company_id AND thread_id = j.thread_id AND "from" = 'kund';
  IF NOT FOUND OR incoming.provider_message_id IS NULL THEN
    PERFORM public._estim_autoreply_outcome(j.id, 'cancelled', 'trigger'); -- Gate v2 (docs/channels/autoreply-gate-v2.sql)
    RETURN jsonb_build_object('action', 'cancelled');
  END IF;

  SELECT id INTO latest_in FROM public.messages
    WHERE company_id = j.company_id AND thread_id = j.thread_id AND "from" = 'kund'
    ORDER BY created_at DESC, id DESC LIMIT 1;
  IF latest_in IS DISTINCT FROM p_trigger_message_id THEN
    PERFORM public._estim_autoreply_outcome(j.id, 'cancelled', 'newer_message'); -- Gate v2 (docs/channels/autoreply-gate-v2.sql)
    RETURN jsonb_build_object('action', 'cancelled');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.messages
    WHERE company_id = j.company_id AND thread_id = j.thread_id AND "from" <> 'kund'
      AND (
        delivery_status = 'sending'
        OR (delivery_status = 'sent' AND created_at >= incoming.created_at)
        OR (in_reply_to = incoming.provider_message_id AND ("from" = 'ai' OR delivery_status = 'sent')
            -- Gate v2 (docs/channels/autoreply-gate-v2.sql): an e-mail reply released before dispatch answered nobody.
            AND NOT (t.channel = 'email' AND public._estim_autoreply_released(delivery_status, delivery_error)))
      )
  ) THEN
    PERFORM public._estim_autoreply_outcome(j.id, 'cancelled', 'answered_or_sending'); -- Gate v2 (docs/channels/autoreply-gate-v2.sql)
    RETURN jsonb_build_object('action', 'cancelled');
  END IF;

  -- WhatsApp 24-hour free-text window check.
  IF t.channel = 'wa' AND (t.last_customer_wa_at IS NULL OR t.last_customer_wa_at < now() - interval '24 hours') THEN
    RETURN jsonb_build_object('action', 'cancelled');
  END IF;

  -- Gate v2 (docs/channels/autoreply-gate-v2.sql): e-mail only, so WhatsApp is decided exactly as before.
  IF t.channel = 'email' THEN
    v_gate := public._estim_autoreply_email_prepare(j, t, incoming);
    IF v_gate IS NOT NULL THEN
      RETURN jsonb_build_object('action', v_gate);
    END IF;
  END IF;

  -- Positive email sender verification proof check.
  IF t.channel = 'email' THEN
    IF t.pending_sender IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM public.channel_autoreply_sender_proof
      WHERE message_id = p_trigger_message_id AND company_id = j.company_id
        AND checked = true AND status = 'verified'
    ) THEN
      RETURN jsonb_build_object('action', 'draft');
    END IF;
  END IF;

  SELECT * INTO d FROM public.drafts WHERE thread_id = j.thread_id AND company_id = j.company_id FOR UPDATE;
  IF NOT FOUND OR d.channel <> t.channel OR length(trim(d.text)) = 0
     OR d.edited OR (d.needs_review AND jsonb_array_length(COALESCE(d.warnings, '[]'::jsonb)) > 0) THEN
    RETURN jsonb_build_object('action', 'draft');
  END IF;

  -- Price guard (docs/channels/autoreply-price-guard.sql), checked again here: a job can wait for days and the draft may have been rewritten.
  IF public.estim_autoreply_block_reason(
       t.interpretation, d.text, d.attachments,
       -- Price kinds (docs/channels/autoreply-price-kinds.sql).
       public.estim_autoreply_price_allowed(j.company_id, v_channel, t.id, d.text, d.attachments),
       public.estim_reply_safety_kind(d)
     ) IS NOT NULL THEN
    RETURN jsonb_build_object('action', 'draft');
  END IF;

  INSERT INTO public.messages(company_id, thread_id, "from", channel, text, attachments, document_ids, in_reply_to, delivery_status)
  VALUES (j.company_id, j.thread_id, 'ai', t.channel, d.text, d.attachments, COALESCE(d.document_ids, '[]'::jsonb), incoming.provider_message_id, 'sending')
  RETURNING id INTO v_mid;

  -- For email, reserve library documents atomically (the existing estim_reserve_documents trigger covers 'wa').
  IF t.channel = 'email'
     AND jsonb_typeof(d.document_ids) = 'array'
     AND jsonb_array_length(d.document_ids) > 0
     -- Email documents: settings[7] once chosen under Mejl, otherwise the WhatsApp choice settings[3].
     AND EXISTS (SELECT 1 FROM public.companies WHERE id = j.company_id AND COALESCE(settings->7, settings->3) = 'true'::jsonb AND active) THEN
    SELECT message_id INTO v_prev_mid FROM public.company_document_deliveries
      WHERE company_id = j.company_id AND thread_id = j.thread_id
      ORDER BY created_at DESC, id DESC LIMIT 1;
    FOR v_doc IN
      SELECT * FROM public.company_documents
      WHERE company_id = j.company_id AND d.document_ids ? id::text AND length(trim(description)) > 0
    LOOP
      v_requested := public.estim_document_requested(
        incoming.text, v_doc.name, v_doc.doc_type,
        EXISTS (SELECT 1 FROM public.company_document_deliveries
                WHERE company_id = j.company_id AND message_id = v_prev_mid AND document_id = v_doc.id)
      );
      IF v_requested OR NOT EXISTS (
        SELECT 1 FROM public.company_document_deliveries
        WHERE company_id = j.company_id AND thread_id = j.thread_id AND document_id = v_doc.id
      ) THEN
        INSERT INTO public.company_document_deliveries(
          company_id, thread_id, message_id, document_id, name, file_path, file_name, source_message_id
        ) VALUES (
          j.company_id, j.thread_id, v_mid, v_doc.id, v_doc.name, v_doc.file_path, v_doc.file_name, incoming.id
        ) ON CONFLICT DO NOTHING;
      END IF;
    END LOOP;
  END IF;

  UPDATE public.channel_autoreply_leases
    SET reservation_token = v_reservation, message_id = v_mid
    WHERE job_id = j.id AND lease_token = p_lease;

  -- Gate v2 (docs/channels/autoreply-gate-v2.sql): remember the job and the reply kind of this e-mail reply.
  IF t.channel = 'email' THEN
    PERFORM public._estim_autoreply_email_reserved(j, v_mid, d);
  END IF;

  RETURN jsonb_build_object(
    'action', 'reserved',
    'messageId', v_mid,
    'companyId', j.company_id,
    'threadId', j.thread_id,
    'triggerMessageId', j.trigger_message_id,
    'channel', v_channel,
    'reservation', v_reservation
  );
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_prepare_send(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_prepare_send(uuid, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_enqueue(
  p_ai_job_id uuid, p_trigger_message_id uuid, p_due_at timestamptz, p_expires_at timestamptz
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j public.ai_jobs;
  latest_in uuid;
  trig_at timestamptz;
  -- Gate v2 (docs/channels/autoreply-gate-v2.sql).
  v_email boolean;
BEGIN
  SELECT * INTO j FROM public.ai_jobs
    WHERE id = p_ai_job_id AND state IN ('running', 'done') AND incoming_message_id = p_trigger_message_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = j.company_id AND active) THEN RETURN false; END IF;

  PERFORM 1 FROM public.threads WHERE id = j.thread_id AND company_id = j.company_id FOR UPDATE;
  SELECT id, created_at INTO latest_in, trig_at FROM public.messages
    WHERE company_id = j.company_id AND thread_id = j.thread_id AND "from" = 'kund'
    ORDER BY created_at DESC, id DESC LIMIT 1;
  IF latest_in IS DISTINCT FROM p_trigger_message_id THEN RETURN false; END IF;

  -- Gate v2 (docs/channels/autoreply-gate-v2.sql): e-mail counts the whole conversation, and a reply still being sent
  -- does not stop the queueing (the worker waits for it).
  v_email := public._estim_autoreply_is_email(j.company_id, j.thread_id);
  IF v_email AND (public.estim_autoreply_latest_customer(j.company_id, j.thread_id) IS DISTINCT FROM p_trigger_message_id
                  OR public.estim_autoreply_replied_since(j.company_id, j.thread_id, p_trigger_message_id)) THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.messages
    WHERE company_id = j.company_id AND thread_id = j.thread_id AND "from" <> 'kund'
      AND ((delivery_status = 'sending' AND NOT v_email) OR (delivery_status = 'sent' AND created_at >= trig_at))
  ) THEN RETURN false; END IF;

  -- Supersede any older pending jobs on this thread.
  -- Gate v2 (docs/channels/autoreply-gate-v2.sql): an e-mail job's end is recorded.
  IF v_email THEN
    PERFORM public._estim_autoreply_outcome(x.id, 'cancelled', 'superseded') FROM public.channel_autoreply_jobs x
      WHERE x.thread_id = j.thread_id AND x.company_id = j.company_id
        AND x.trigger_message_id <> p_trigger_message_id AND x.status = 'pending';
  END IF;
  UPDATE public.channel_autoreply_jobs
    SET status = 'cancelled', last_error = 'superseded'
    WHERE thread_id = j.thread_id AND company_id = j.company_id
      AND trigger_message_id <> p_trigger_message_id AND status = 'pending';

  INSERT INTO public.channel_autoreply_jobs(company_id, thread_id, trigger_message_id, due_at, expires_at, status)
  -- Gate v2 (docs/channels/autoreply-gate-v2.sql): an e-mail job expires 12 hours after it is due.
  VALUES (j.company_id, j.thread_id, p_trigger_message_id, p_due_at,
          CASE WHEN v_email THEN COALESCE(p_expires_at, p_due_at + interval '12 hours') ELSE p_expires_at END, 'pending')
  ON CONFLICT (thread_id, trigger_message_id) DO NOTHING;

  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_enqueue(uuid, uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_enqueue(uuid, uuid, timestamptz, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_due(p_limit integer DEFAULT 3)
RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  -- Gate v2 (docs/channels/autoreply-gate-v2.sql): e-mail jobs that expired or ran out of attempts end first.
  SELECT public._estim_channel_autoreply_sweep_email();
  WITH bounded AS (
    SELECT LEAST(5, GREATEST(1, COALESCE(p_limit, 3))) AS lim
  ),
  candidates AS (
    SELECT j.id, j.company_id, j.thread_id, j.trigger_message_id, j.due_at
    FROM public.channel_autoreply_jobs j
    LEFT JOIN public.channel_autoreply_leases l ON l.job_id = j.id
    WHERE j.attempts < 5
      AND (
        (j.status = 'pending' AND j.due_at <= now())
        OR (j.status = 'sending' AND l.job_id IS NOT NULL AND l.lease_expires_at < now() AND l.dispatch_attempted_at IS NULL)
      )
      -- Gate v2 (docs/channels/autoreply-gate-v2.sql): an e-mail job waits while another reply is being sent.
      AND NOT (j.status = 'pending' AND public._estim_autoreply_email_waits(j.company_id, j.thread_id))
    ORDER BY j.due_at ASC, j.created_at ASC
    LIMIT (SELECT lim FROM bounded)
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', id,
        'companyId', company_id,
        'threadId', thread_id,
        'triggerMessageId', trigger_message_id
      )
      ORDER BY due_at ASC
    ),
    '[]'::jsonb
  )
  FROM candidates;
$$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_due(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_due(integer) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_claim(p_job_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j public.channel_autoreply_jobs;
  l public.channel_autoreply_leases;
  v_lease uuid := gen_random_uuid();
BEGIN
  SELECT * INTO j FROM public.channel_autoreply_jobs WHERE id = p_job_id FOR UPDATE SKIP LOCKED;
  IF NOT FOUND OR j.attempts >= 5 THEN RETURN NULL; END IF;

  IF j.status = 'pending' THEN
    IF j.due_at > now() THEN RETURN NULL; END IF;
    -- Gate v2 (docs/channels/autoreply-gate-v2.sql): an e-mail job waits while another reply is being sent.
    IF public._estim_autoreply_email_waits(j.company_id, j.thread_id) THEN RETURN NULL; END IF;
  ELSIF j.status = 'sending' THEN
    SELECT * INTO l FROM public.channel_autoreply_leases WHERE job_id = j.id FOR UPDATE;
    IF NOT FOUND OR l.lease_expires_at >= now() OR l.dispatch_attempted_at IS NOT NULL THEN
      RETURN NULL;
    END IF;
    -- Clean up any unattempted reservation from the expired pre-dispatch lease.
    IF l.message_id IS NOT NULL THEN
      UPDATE public.messages SET delivery_status = 'not_sent', delivery_error = 'Lease expired before dispatch'
        WHERE id = l.message_id AND delivery_status = 'sending';
      DELETE FROM public.company_document_deliveries
        WHERE message_id = l.message_id AND state = 'reserved';
    END IF;
  ELSE
    RETURN NULL;
  END IF;

  UPDATE public.channel_autoreply_jobs
    SET status = 'sending', attempts = attempts + 1
    WHERE id = j.id;

  INSERT INTO public.channel_autoreply_leases(job_id, lease_token, lease_expires_at, reservation_token, message_id, dispatch_attempted_at)
  VALUES (j.id, v_lease, now() + interval '2 minutes', NULL, NULL, NULL)
  ON CONFLICT (job_id) DO UPDATE
    SET lease_token = EXCLUDED.lease_token,
        lease_expires_at = EXCLUDED.lease_expires_at,
        reservation_token = NULL,
        message_id = NULL,
        dispatch_attempted_at = NULL;

  RETURN jsonb_build_object(
    'job', jsonb_build_object(
      'id', j.id,
      'companyId', j.company_id,
      'threadId', j.thread_id,
      'triggerMessageId', j.trigger_message_id
    ),
    'lease', v_lease
  );
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_claim(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_claim(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_hold(p_job_id uuid, p_lease uuid, p_due_at timestamptz)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM 1 FROM public.channel_autoreply_leases
    WHERE job_id = p_job_id AND lease_token = p_lease AND dispatch_attempted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_lease' USING ERRCODE = '42501'; END IF;

  UPDATE public.channel_autoreply_jobs
    SET status = 'pending', due_at = p_due_at,
        -- Gate v2 (docs/channels/autoreply-gate-v2.sql): an e-mail job held for quiet hours keeps 12 hours from its new time.
        expires_at = CASE WHEN expires_at IS NOT NULL AND public._estim_autoreply_is_email(company_id, thread_id)
                          THEN GREATEST(expires_at, p_due_at + interval '12 hours') ELSE expires_at END
    WHERE id = p_job_id AND status = 'sending';
  DELETE FROM public.channel_autoreply_leases WHERE job_id = p_job_id AND lease_token = p_lease;
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_hold(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_hold(uuid, uuid, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_finish(
  p_job_id uuid, p_lease uuid, p_status text, p_reason text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j public.channel_autoreply_jobs;
BEGIN
  IF p_status NOT IN ('sent', 'cancelled', 'failed') THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.channel_autoreply_leases
    WHERE job_id = p_job_id AND lease_token = p_lease FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_lease' USING ERRCODE = '42501'; END IF;

  -- Gate v2 (docs/channels/autoreply-gate-v2.sql): e-mail only. A reserved, never dispatched reply is marked not sent,
  -- as estim_channel_autoreply_abort_send does, and the end is recorded.
  PERFORM public._estim_autoreply_email_finish(p_job_id, p_lease, p_status, p_reason);

  UPDATE public.channel_autoreply_jobs
    SET status = p_status, last_error = left(p_reason, 300)
    WHERE id = p_job_id
    RETURNING * INTO j;

  IF j.id IS NOT NULL AND p_reason LIKE 'approval:%' THEN
    UPDATE public.drafts SET needs_review = true
      WHERE thread_id = j.thread_id AND company_id = j.company_id;
  END IF;

  DELETE FROM public.channel_autoreply_leases WHERE job_id = p_job_id AND lease_token = p_lease;
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_finish(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_finish(uuid, uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_record_delivery(
  p_job_id uuid, p_lease uuid, p_reservation uuid, p_delivered boolean, p_provider_id text, p_error text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j public.channel_autoreply_jobs;
  l public.channel_autoreply_leases;
BEGIN
  SELECT * INTO j FROM public.channel_autoreply_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'job_missing' USING ERRCODE = '22023'; END IF;

  SELECT * INTO l FROM public.channel_autoreply_leases
    WHERE job_id = p_job_id AND lease_token = p_lease
      AND reservation_token = p_reservation AND dispatch_attempted_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND OR l.message_id IS NULL THEN RAISE EXCEPTION 'invalid_reservation' USING ERRCODE = '42501'; END IF;

  PERFORM public.estim_finish_send(l.message_id, p_delivered, p_error, p_provider_id);

  -- Finalise any email library document reservations that were not already updated by WhatsApp delivery.
  UPDATE public.company_document_deliveries
    SET state = CASE WHEN p_delivered THEN 'sent' ELSE 'unknown' END,
        provider_message_id = COALESCE(provider_message_id, p_provider_id)
    WHERE message_id = l.message_id AND state IN ('reserved', 'attempted');

  UPDATE public.channel_autoreply_jobs
    SET status = CASE WHEN p_delivered THEN 'sent' ELSE 'failed' END,
        last_error = left(p_error, 300)
    WHERE id = p_job_id;

  -- Gate v2 (docs/channels/autoreply-gate-v2.sql): e-mail only, the end is recorded.
  PERFORM public._estim_autoreply_email_delivered(p_job_id, p_delivered, p_error);

  DELETE FROM public.channel_autoreply_leases WHERE job_id = p_job_id AND lease_token = p_lease;
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_record_delivery(uuid, uuid, uuid, boolean, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_record_delivery(uuid, uuid, uuid, boolean, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_verify_email_send(p_message_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.channel_autoreply_leases l
    JOIN public.channel_autoreply_jobs j ON j.id = l.job_id
    JOIN public.messages m ON m.id = l.message_id
    JOIN public.channel_autoreply_sender_proof p
      ON p.message_id = j.trigger_message_id AND p.company_id = j.company_id
    -- Gate v2 (docs/channels/autoreply-gate-v2.sql): the conversation's customer is the address that wrote.
    JOIN public.threads t ON t.id = j.thread_id AND t.company_id = j.company_id
    JOIN public.customers c ON c.id = t.customer_id AND c.company_id = t.company_id
    WHERE l.message_id = p_message_id
      AND l.reservation_token IS NOT NULL
      AND l.dispatch_attempted_at IS NOT NULL
      AND j.status = 'sending'
      AND m."from" = 'ai'
      AND m.channel = 'email'
      AND m.delivery_status = 'sending'
      AND m.company_id = j.company_id
      AND m.thread_id = j.thread_id
      AND p.checked = true
      AND p.status = 'verified'
      -- Gate v2 (docs/channels/autoreply-gate-v2.sql): recipient binding and intake.
      AND p.from_address IS NOT NULL AND p.from_address = lower(btrim(c.email))
      AND p.intake IN ('forfragan', 'header_join')
  );
$$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_verify_email_send(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_verify_email_send(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_finish_send(mid uuid,delivered boolean,failure text DEFAULT NULL,provider_id text DEFAULT NULL) RETURNS void LANGUAGE plpgsql SET search_path=public AS $$
DECLARE m public.messages; BEGIN
SELECT * INTO m FROM public.messages WHERE id=mid AND delivery_status='sending' FOR UPDATE; IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
IF m.channel='wa' AND delivered AND nullif(trim(provider_id),'') IS NULL THEN RAISE EXCEPTION 'Provider acknowledgement required'; END IF;
UPDATE public.messages SET delivery_status=CASE WHEN delivered THEN 'sent' ELSE 'not_sent' END,delivery_error=failure,provider_message_id=provider_id WHERE id=mid;
IF delivered THEN
-- Gate v2 (docs/channels/autoreply-gate-v2.sql): an automatic e-mail reply leaves the conversation unread, and an acknowledgement keeps its status.
UPDATE public.threads SET status=CASE WHEN m."from"='ai' AND m.channel='email' AND public.estim_autoreply_keeps_status(m.id) THEN status ELSE 'skickad' END,read=(m."from"<>'ai' OR m.channel IS DISTINCT FROM 'email'),last_message_at=now() WHERE id=m.thread_id AND company_id=m.company_id AND (m."from"<>'ai' OR NOT EXISTS(SELECT 1 FROM public.messages n WHERE n.thread_id=m.thread_id AND n."from"='kund' AND n.created_at>m.created_at));
DELETE FROM public.drafts WHERE thread_id=m.thread_id AND company_id=m.company_id AND text=m.text AND attachments=m.attachments;
IF m."from"='ai' THEN INSERT INTO public.audit_log(company_id,event,"after") VALUES(m.company_id,'Skickat automatiskt',jsonb_build_object('thread_id',m.thread_id,'message_id',m.id,'by','ai')); END IF;
ELSIF m."from"='ai' OR m.channel IS DISTINCT FROM 'wa' THEN
UPDATE public.threads SET status='svar' WHERE id=m.thread_id AND company_id=m.company_id AND status<>'analys';
END IF; END $$;
REVOKE ALL ON FUNCTION public.estim_finish_send(uuid,boolean,text,text) FROM PUBLIC,anon,authenticated; GRANT EXECUTE ON FUNCTION public.estim_finish_send(uuid,boolean,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_abort_send(
  p_job_id uuid, p_lease uuid, p_reservation uuid
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l public.channel_autoreply_leases;
BEGIN
  SELECT * INTO l FROM public.channel_autoreply_leases
    WHERE job_id = p_job_id AND lease_token = p_lease
      AND reservation_token = p_reservation AND dispatch_attempted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_reservation' USING ERRCODE = '42501'; END IF;

  IF l.message_id IS NOT NULL THEN
    UPDATE public.messages SET delivery_status = 'not_sent', delivery_error = 'Avbrutet innan utskick'
      WHERE id = l.message_id AND delivery_status = 'sending';
    DELETE FROM public.company_document_deliveries
      WHERE message_id = l.message_id AND state = 'reserved';
  END IF;

  -- Gate v2 (docs/channels/autoreply-gate-v2.sql): an e-mail job's end is recorded (the worker aborts only when auto-reply was switched off mid-run).
  PERFORM public._estim_autoreply_outcome(p_job_id, 'cancelled', 'switched_off');

  UPDATE public.channel_autoreply_jobs SET status = 'cancelled', last_error = 'aborted'
    WHERE id = p_job_id;
  DELETE FROM public.channel_autoreply_leases WHERE job_id = p_job_id AND lease_token = p_lease;
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_abort_send(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_abort_send(uuid, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.estim_channel_autoreply_require_approval(
  p_ai_job_id uuid, p_trigger_message_id uuid, p_reason text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j public.ai_jobs;
  latest_in uuid;
  v_warning text;
BEGIN
  SELECT * INTO j FROM public.ai_jobs
    WHERE id = p_ai_job_id AND incoming_message_id = p_trigger_message_id;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM 1 FROM public.threads WHERE id = j.thread_id AND company_id = j.company_id FOR UPDATE;
  SELECT id INTO latest_in FROM public.messages
    WHERE company_id = j.company_id AND thread_id = j.thread_id AND "from" = 'kund'
    ORDER BY created_at DESC, id DESC LIMIT 1;
  IF latest_in IS DISTINCT FROM p_trigger_message_id THEN RETURN; END IF;

  v_warning := CASE
    WHEN p_reason = 'unverified-sender' THEN 'Overifierad avsändare: godkänn svaret manuellt innan det skickas.'
    ELSE 'Utkastet kräver ditt godkännande innan det skickas.'
  END;

  UPDATE public.drafts
    SET needs_review = true,
        warnings = CASE
          WHEN COALESCE(warnings, '[]'::jsonb) @> to_jsonb(ARRAY[v_warning]) THEN warnings
          ELSE COALESCE(warnings, '[]'::jsonb) || to_jsonb(ARRAY[v_warning])
        END
    WHERE thread_id = j.thread_id AND company_id = j.company_id;

  -- Gate v2 (docs/channels/autoreply-gate-v2.sql): an e-mail job's end is recorded.
  PERFORM public._estim_autoreply_outcome(x.id, 'draft', COALESCE(p_reason, 'required')) FROM public.channel_autoreply_jobs x
    WHERE x.thread_id = j.thread_id AND x.trigger_message_id = p_trigger_message_id AND x.status = 'pending';

  UPDATE public.channel_autoreply_jobs
    SET status = 'cancelled', last_error = left('approval:' || COALESCE(p_reason, 'required'), 300)
    WHERE thread_id = j.thread_id AND trigger_message_id = p_trigger_message_id AND status = 'pending';
END $$;
REVOKE ALL ON FUNCTION public.estim_channel_autoreply_require_approval(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estim_channel_autoreply_require_approval(uuid, uuid, text) TO service_role;

COMMIT;
