-- Undo for docs/channels/owner-only-ai-settings.sql.
-- Removes the two triggers and their functions, restores estim_set_thread_autoreply exactly as
-- docs/channels/channel-autoreply-runtime.sql created it (the same text; compare with
-- md5(replace(p.prosrc, chr(13), '')) = e2acce6d173da5ee72889a3d826b5c14), then drops the owner check.
-- Afterwards every company member can again change the document switches, the older WhatsApp automatic reply and a
-- conversation's automatic reply. No stored value is changed by applying or undoing.
-- Roll the app back first (or keep it): the app change in the proposal works with and without these objects.
-- One transaction; safe to run again.
BEGIN;

DROP TRIGGER IF EXISTS estim_guard_company_ai_settings ON public.companies;
DROP TRIGGER IF EXISTS estim_guard_thread_autoreply ON public.threads;
DROP FUNCTION IF EXISTS public.estim_guard_company_ai_settings();
DROP FUNCTION IF EXISTS public.estim_guard_thread_autoreply();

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
  SELECT CASE WHEN channel = 'wa' THEN 'whatsapp' ELSE channel END INTO v_channel
    FROM public.threads WHERE id = p_thread_id AND company_id = cid FOR UPDATE;
  IF v_channel IS NULL OR v_channel NOT IN ('whatsapp', 'email') THEN
    RAISE EXCEPTION 'invalid_thread' USING ERRCODE = '22023';
  END IF;
  SELECT mode INTO v_mode FROM public.company_channel_autoreply
    WHERE company_id = cid AND channel = v_channel;
  v_mode := COALESCE(v_mode, 'off');
  -- Anyone in the company may switch AI off; switching on when company mode is off requires an owner.
  IF p_enabled IS TRUE AND v_mode = 'off' AND v_role <> 'ägare' THEN
    RAISE EXCEPTION 'not_owner' USING ERRCODE = '42501';
  END IF;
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

DROP FUNCTION IF EXISTS public.estim_is_company_owner(uuid);

COMMIT;
