-- The customer's portal choice becomes a quote version in the same transaction as the approval, and a craftsman's
-- save cannot silently land on top of a decision the customer made while the quote was being edited (step 6 of the
-- quote-versions plan; app flag PORTAL_CHOICE_VERSION, parts per thread channel; nothing calls these until it is built).
--
-- New objects only. estim_quote_portal_decide and estim_quote are not changed; the new functions call them, so their
-- rules (token, company, idempotency, expiry, superseded, numbering, line checks) stay exactly as they are.
--
-- estim_quote_portal_decide_v2(token_hash, decision, name, choice, reason, ip_hash), service role only:
--   runs estim_quote_portal_decide and, only for an accepted/proceeded decision whose owners/addOn differ from the
--   sent quote, adds one quote version with the sent version's lines and prisform and the customer's owners/addOn
--   (audit 'Offert ändrad', by 'kund'). That happens only while the latest version is still the sent one. When the
--   craftsman has saved a newer version since sending, nothing is written to quotes and the answer says conflict:true,
--   so the app can show "Kunden godkände medan du ändrade"; the choice stays on sent_quotes as today. Both writes are
--   one transaction: a failed version insert also undoes the decision. A repeated approval is refused by
--   estim_quote_portal_decide (already_decided), so it never adds a second version. Declines write no version.
-- estim_quote_save_checked(tid, payload, base_version, base_decided_at), signed-in members (my_company()):
--   saves through estim_quote only when the latest version is still base_version (the one the drawer opened) and no
--   sent quote of the thread was decided after base_decided_at (the newest decision the drawer knew of, or null).
--   Otherwise nothing is saved and the answer names the reason (newer_version or customer_decided) and the decision.
--
-- Locks: v2 takes sent_quotes then threads (inside estim_quote_portal_decide) and reads quotes under the thread lock;
-- save_checked takes companies then threads (like estim_quote) and only reads sent_quotes, so the two cannot deadlock.
-- Whoever gets the thread lock first wins; the other sees the committed result and refuses or reports a conflict.
--
-- Preflight: stops unless both called functions have the bodies this file was written against (md5 of the body
-- without CR, as docs/channels/autoreply-price-guard.sql explains):
--   estim_quote_portal_decide (20261209224117)  859bcd9e838f44508a30617df3da64de
--   estim_quote               (20261119073634)  2abfafd3b369d7ad0d6940d2ecdf4d09
-- Undo: docs/channels/portal-choice-version-rollback.sql. One transaction.

BEGIN;

DO $$
DECLARE decide_sum text; quote_sum text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO decide_sum FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.estim_quote_portal_decide(text,text,text,jsonb,text,text)');
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO quote_sum FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.estim_quote(uuid,jsonb)');
  IF decide_sum IS DISTINCT FROM '859bcd9e838f44508a30617df3da64de' THEN
    RAISE EXCEPTION 'estim_quote_portal_decide differs from the expected version (%); stop and compare before applying', coalesce(decide_sum, 'missing');
  END IF;
  IF quote_sum IS DISTINCT FROM '2abfafd3b369d7ad0d6940d2ecdf4d09' THEN
    RAISE EXCEPTION 'estim_quote differs from the expected version (%); stop and compare before applying', coalesce(quote_sum, 'missing');
  END IF;
END $$;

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

CREATE OR REPLACE FUNCTION public.estim_quote_save_checked(tid uuid, payload jsonb, base_version integer, base_decided_at timestamptz)
RETURNS jsonb
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  cid uuid := public.my_company();
  latest_version int;
  decided public.sent_quotes;
  ver int;
BEGIN
  IF cid IS NULL THEN RAISE EXCEPTION 'Not allowed'; END IF;
  -- Same lock order as estim_quote (company, then thread), which takes them again below.
  PERFORM 1 FROM public.companies WHERE id = cid FOR UPDATE;
  PERFORM 1 FROM public.threads WHERE id = tid AND company_id = cid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;

  SELECT max(version) INTO latest_version FROM public.quotes WHERE company_id = cid AND thread_id = tid;
  IF coalesce(latest_version, 0) <> coalesce(base_version, 0) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'newer_version', 'latest_version', latest_version);
  END IF;

  SELECT * INTO decided FROM public.sent_quotes
    WHERE company_id = cid AND thread_id = tid AND decided_at IS NOT NULL
      AND (base_decided_at IS NULL OR decided_at > base_decided_at)
    ORDER BY decided_at DESC LIMIT 1;
  IF decided.id IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'customer_decided', 'decision', decided.decision,
      'decided_at', decided.decided_at, 'quote_nr', decided.quote_nr, 'quote_version', decided.quote_version,
      'choice', decided.decided_choice);
  END IF;

  ver := public.estim_quote(tid, payload);
  RETURN jsonb_build_object('ok', true, 'version', ver);
END $$;
REVOKE ALL ON FUNCTION public.estim_quote_save_checked(uuid, jsonb, integer, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_quote_save_checked(uuid, jsonb, integer, timestamptz) TO authenticated;

COMMIT;
