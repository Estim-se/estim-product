-- Owner-only AI settings (PROPOSED, not applied): only a company owner may change
--   1. "AI får bifoga dokument ur biblioteket" for WhatsApp (companies.settings[3]) and e-mail (companies.settings[7]),
--   2. the older company-wide WhatsApp automatic reply (companies.whatsapp_auto_reply),
--   3. automatic replies for one conversation: the older fields threads.autopilot and threads.whatsapp_auto_override,
--      and the module's channel_autoreply_thread_overrides through estim_set_thread_autoreply.
-- Permission model confirmed by the team on 11 Dec 2026; see docs/channels/owner-only-ai-settings.md.
--
-- Today every company member can write all of these directly: authenticated has UPDATE on companies.settings and
-- companies.whatsapp_auto_reply and on every column of threads, and the policies only compare the company.
-- estim_set_thread_autoreply lets any member switch a conversation off, and on while the company mode is not off.
--
-- What stays exactly as it is:
--   - every other field: members keep editing name, signature, reply-to address, hourly rate, travel fee, the other
--     entries of companies.settings, and a conversation's read mark, status and everything else;
--   - who reads the fields: estim_prepare_auto_send, _estim_channel_autoreply_build_snapshot, the price guard, the
--     reply-safety rule, write-reply, email-send and the document delivery are not touched, so every automatic
--     reply is decided and sent as today; stored values are not changed;
--   - manual work: editing, approving and sending a reply write none of these fields;
--   - the server: service_role and the SECURITY DEFINER functions (estim_apply_onboarding, estim_split_thread,
--     estim_merge_email_thread and the rest) are not checked, because the triggers below only look at statements
--     that run directly as the signed-in role;
--   - grants and policies: nothing is revoked, so no code path loses a column it writes today.
--
-- Before applying, confirm that estim_set_thread_autoreply is the one docs/channels/channel-autoreply-runtime.sql
-- created. If the checksum differs, stop: something changed the function outside the repository.
--   SELECT p.proname, md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
--   WHERE p.oid = 'public.estim_set_thread_autoreply(uuid,boolean)'::regprocedure;
--   estim_set_thread_autoreply                e2acce6d173da5ee72889a3d826b5c14
-- (read from production on 11 Dec 2026; docs/channels/tests/owner-only-ai-settings-sql.test.ts checks that the
-- runtime file gives the same value).
--
-- Safe to apply before the app change described in the proposal: owners notice nothing, and a non-owner who uses one
-- of the switches gets a refusal (SQLSTATE 42501) instead of a saved change.
-- No table, column, grant or policy is added or removed. Undo with docs/channels/owner-only-ai-settings-rollback.sql.
-- One transaction; safe to run again.
BEGIN;

-- 1. Is the signed-in person an owner of this company? -------------------------------------------------------
-- my_company() already requires a membership row, an active company and a live session.
CREATE OR REPLACE FUNCTION public.estim_is_company_owner(p_company_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_company_id IS NOT NULL
    AND p_company_id = public.my_company()
    AND EXISTS (SELECT 1 FROM public.company_members
      WHERE company_id = p_company_id AND user_id = auth.uid() AND role = 'ägare');
$$;
REVOKE ALL ON FUNCTION public.estim_is_company_owner(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_is_company_owner(uuid) TO authenticated;

-- 2. Company: document attachments and the older WhatsApp automatic reply --------------------------------------
-- SECURITY INVOKER on purpose: current_user is then the role that runs the statement. A signed-in person writes as
-- "authenticated"; the server writes as service_role, and a SECURITY DEFINER function as its owner.
CREATE OR REPLACE FUNCTION public.estim_guard_company_ai_settings()
RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN NEW; END IF;
  IF (NEW.whatsapp_auto_reply IS DISTINCT FROM OLD.whatsapp_auto_reply
      OR (NEW.settings -> 3) IS DISTINCT FROM (OLD.settings -> 3)
      OR (NEW.settings -> 7) IS DISTINCT FROM (OLD.settings -> 7))
     AND NOT public.estim_is_company_owner(NEW.id) THEN
    RAISE EXCEPTION 'not_owner' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.estim_guard_company_ai_settings() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS estim_guard_company_ai_settings ON public.companies;
CREATE TRIGGER estim_guard_company_ai_settings
  BEFORE UPDATE OF settings, whatsapp_auto_reply ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.estim_guard_company_ai_settings();

-- 3. Conversation: the older automatic-reply fields ----------------------------------------------------------
-- A new conversation may only start with the defaults (no override, autopilot off) unless an owner or the server
-- creates it; estim_split_thread copies the source conversation's choice as its owner and is not checked.
CREATE OR REPLACE FUNCTION public.estim_guard_thread_autoreply()
RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF (NEW.whatsapp_auto_override IS NOT NULL OR NEW.autopilot IS TRUE)
       AND NOT public.estim_is_company_owner(NEW.company_id) THEN
      RAISE EXCEPTION 'not_owner' USING ERRCODE = '42501';
    END IF;
  ELSIF (NEW.whatsapp_auto_override IS DISTINCT FROM OLD.whatsapp_auto_override
         OR NEW.autopilot IS DISTINCT FROM OLD.autopilot)
        AND NOT public.estim_is_company_owner(NEW.company_id) THEN
    RAISE EXCEPTION 'not_owner' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.estim_guard_thread_autoreply() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS estim_guard_thread_autoreply ON public.threads;
CREATE TRIGGER estim_guard_thread_autoreply
  BEFORE INSERT OR UPDATE OF autopilot, whatsapp_auto_override ON public.threads
  FOR EACH ROW EXECUTE FUNCTION public.estim_guard_thread_autoreply();

-- 4. Conversation: the module's override -----------------------------------------------------------------------
-- The same function as docs/channels/channel-autoreply-runtime.sql with one rule changed: before, anyone in the
-- company could switch a conversation off, and on while the company mode was not off. Now every change, on, off or
-- back to the company setting, needs an owner.
CREATE OR REPLACE FUNCTION public.estim_set_thread_autoreply(p_thread_id uuid, p_enabled boolean)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  cid uuid := public.my_company();
  v_role text;
  v_channel text;
  v_mode text;
BEGIN
  IF cid IS NULL OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501';
  END IF;
  SELECT role INTO v_role FROM public.company_members
    WHERE company_id = cid AND user_id = auth.uid();
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'not_allowed' USING ERRCODE = '42501';
  END IF;
  -- Only an owner chooses automatic replies for a conversation: on, off or back to the company setting.
  IF v_role <> 'ägare' THEN
    RAISE EXCEPTION 'not_owner' USING ERRCODE = '42501';
  END IF;
  SELECT CASE WHEN channel = 'wa' THEN 'whatsapp' ELSE channel END INTO v_channel
    FROM public.threads WHERE id = p_thread_id AND company_id = cid FOR UPDATE;
  IF v_channel IS NULL OR v_channel NOT IN ('whatsapp', 'email') THEN
    RAISE EXCEPTION 'invalid_thread' USING ERRCODE = '22023';
  END IF;
  SELECT mode INTO v_mode FROM public.company_channel_autoreply
    WHERE company_id = cid AND channel = v_channel;
  v_mode := COALESCE(v_mode, 'off');
  IF p_enabled IS NULL THEN
    DELETE FROM public.channel_autoreply_thread_overrides
      WHERE thread_id = p_thread_id AND company_id = cid;
    RETURN v_mode <> 'off';
  END IF;
  INSERT INTO public.channel_autoreply_thread_overrides(thread_id, company_id, enabled, updated_by)
  VALUES (p_thread_id, cid, p_enabled, auth.uid())
  ON CONFLICT (thread_id) DO UPDATE
    SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by;
  RETURN p_enabled;
END $$;
REVOKE ALL ON FUNCTION public.estim_set_thread_autoreply(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_set_thread_autoreply(uuid, boolean) TO authenticated;

COMMIT;

-- Check afterwards (both triggers must be listed, and the function must mention not_owner before the thread read):
--   SELECT tgrelid::regclass, tgname FROM pg_trigger
--   WHERE tgname IN ('estim_guard_company_ai_settings', 'estim_guard_thread_autoreply') AND NOT tgisinternal;
--   SELECT has_function_privilege('authenticated', 'public.estim_is_company_owner(uuid)', 'EXECUTE') AS member_can_ask,
--          NOT has_function_privilege('anon', 'public.estim_is_company_owner(uuid)', 'EXECUTE') AS visitor_blocked;
