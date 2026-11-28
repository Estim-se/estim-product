-- Invitation and membership: database changes for the invitation flow v2 (proposal, not applied).
--
-- Review this file before asking Lovable to apply it as a migration. Every change keeps the current app working:
-- error messages are unchanged, no column is added or removed, and the current invite, resend, accept and remove
-- paths behave as before. The new functions are only called by the v2 flow behind INVITE_FLOW_V2 (off by default).
--
-- Before applying, run this in the SQL editor:
--   SELECT has_table_privilege('postgres', 'auth.sessions', 'DELETE');
-- If it answers false, leave out section 5; removed members are then signed out by the app only.
--
-- Tests: PGlite tests for these functions land in src/test/ together with the app change, once the migration is
-- applied, and test the applied migration itself.

-- 1. New: estim_invitation_lookup ------------------------------------------------------------------------------
-- Everything /inbjudan needs for one token, without changing anything. Only the server (service_role) may run it.
-- The app never returns user_id to the browser.
CREATE OR REPLACE FUNCTION public.estim_invitation_lookup(hashed text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE inv public.company_invitations; u record; member_of uuid;
BEGIN
  SELECT * INTO inv FROM public.company_invitations WHERE token_hash=hashed;
  IF inv.id IS NULL THEN RETURN jsonb_build_object('status','invalid'); END IF;
  SELECT au.id, au.email_confirmed_at, coalesce(au.encrypted_password,'')<>'' AS has_password,
         EXISTS(SELECT 1 FROM public.platform_admins p WHERE p.user_id=au.id) AS platform
    INTO u FROM auth.users au WHERE lower(au.email)=inv.email;
  IF u.id IS NOT NULL THEN SELECT company_id INTO member_of FROM public.company_members WHERE user_id=u.id; END IF;
  RETURN jsonb_build_object(
    'id',inv.id,'company_id',inv.company_id,'email',inv.email,'role',inv.role,
    'status',CASE WHEN inv.accepted_at IS NOT NULL THEN 'accepted'
                  WHEN inv.revoked_at IS NOT NULL THEN 'revoked'
                  WHEN inv.expires_at<=now() THEN 'expired'
                  WHEN NOT public.estim_company_active(inv.company_id) THEN 'inactive'
                  ELSE 'pending' END,
    'company_name',(SELECT name FROM public.companies WHERE id=inv.company_id),
    'inviter_name',(SELECT display_name FROM public.profiles WHERE id=inv.invited_by),
    -- none: no account; unconfirmed: account not confirmed; passwordless: confirmed without a password.
    'account',CASE WHEN u.id IS NULL THEN 'none'
                   WHEN u.email_confirmed_at IS NULL THEN 'unconfirmed'
                   WHEN NOT u.has_password THEN 'passwordless'
                   ELSE 'password' END,
    'platform',coalesce(u.platform,false),
    'user_id',u.id,
    'membership',CASE WHEN member_of IS NULL THEN 'none'
                      WHEN member_of=inv.company_id THEN 'this'
                      ELSE 'other' END);
END $$;
REVOKE ALL ON FUNCTION public.estim_invitation_lookup(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.estim_invitation_lookup(text) TO service_role;

-- 2. New: estim_finish_invitation_send -------------------------------------------------------------------------
-- Runs only after the invitation mail was accepted by the mail provider. Revokes the open invitations for the same
-- company and address that were created before this one, so "Skicka igen" keeps the old link working until the new
-- mail has gone out, and a newer link always wins. In v2, "Skicka igen" saves a new row through the unchanged
-- estim_save_invitation (previous_id NULL) and then calls this function.
-- Returns false when this invitation is no longer open, for example because a newer resend already finished.
CREATE OR REPLACE FUNCTION public.estim_finish_invitation_send(cid uuid, iid uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE inv public.company_invitations;
BEGIN
  PERFORM 1 FROM public.companies WHERE id=cid FOR UPDATE;
  SELECT * INTO inv FROM public.company_invitations
   WHERE id=iid AND company_id=cid AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>now();
  IF inv.id IS NULL THEN RETURN false; END IF;
  UPDATE public.company_invitations SET revoked_at=now()
   WHERE company_id=cid AND email=inv.email AND id<>inv.id AND accepted_at IS NULL AND revoked_at IS NULL
     AND (created_at<inv.created_at OR (created_at=inv.created_at AND id<inv.id));
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.estim_finish_invitation_send(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.estim_finish_invitation_send(uuid,uuid) TO service_role;

-- 3. New: estim_email_is_member ---------------------------------------------------------------------------------
-- Lets "Skapa företag" check the owner's address before the company is created, so an address that already
-- belongs to a company never leaves an empty company behind.
CREATE OR REPLACE FUNCTION public.estim_email_is_member(recipient text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT EXISTS(SELECT 1 FROM public.company_members m JOIN auth.users u ON u.id=m.user_id
                 WHERE lower(u.email)=lower(recipient))
$$;
REVOKE ALL ON FUNCTION public.estim_email_is_member(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.estim_email_is_member(text) TO service_role;

-- 4. Changed: estim_accept_invitation ---------------------------------------------------------------------------
-- The only change: an empty display name keeps the existing one, so an existing account that joins is not renamed
-- to ''. The current app always sends a name, so it behaves as before.
CREATE OR REPLACE FUNCTION public.estim_accept_invitation(iid uuid,uid uuid,expected_hash text,display text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE inv public.company_invitations;
BEGIN
  SELECT * INTO inv FROM public.company_invitations WHERE id=iid FOR UPDATE;
  IF inv.id IS NULL OR inv.token_hash<>expected_hash OR inv.accepted_at IS NOT NULL OR inv.revoked_at IS NOT NULL
     OR inv.expires_at<=now() OR NOT public.estim_company_active(inv.company_id) THEN RAISE EXCEPTION 'Invalid invitation'; END IF;
  IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=uid AND lower(email)=inv.email AND email_confirmed_at IS NOT NULL) THEN RAISE EXCEPTION 'Wrong recipient'; END IF;
  IF EXISTS(SELECT 1 FROM public.company_members WHERE user_id=uid) THEN RAISE EXCEPTION 'Already a member'; END IF;
  INSERT INTO public.company_members(company_id,user_id,role) VALUES(inv.company_id,uid,inv.role);
  UPDATE public.profiles SET display_name=coalesce(nullif(trim(display),''),display_name) WHERE id=uid;
  UPDATE public.company_invitations SET accepted_at=now(),user_id=uid WHERE id=iid;
  INSERT INTO public.audit_log(company_id,user_id,event,"after") VALUES(inv.company_id,uid,'Inbjudan accepterad',jsonb_build_object('invitation_id',iid));
  RETURN inv.company_id;
END $$;
REVOKE ALL ON FUNCTION public.estim_accept_invitation(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.estim_accept_invitation(uuid,uuid,text,text) TO service_role;

-- 5. Changed: estim_manage_member -------------------------------------------------------------------------------
-- The only change: removing a member also ends that person's sessions, except for a platform admin, so the removed
-- person is signed out on every device at once. Deleting a session also deletes its refresh tokens.
-- The role rule (who may make someone an owner) is unchanged here; it changes only after that decision is made.
CREATE OR REPLACE FUNCTION public.estim_manage_member(cid uuid,uid uuid,new_role text,actor uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE old_role text; normalized text=nullif(new_role,''); recipient text;
BEGIN
  PERFORM 1 FROM public.companies WHERE id=cid FOR UPDATE;
  IF NOT EXISTS(SELECT 1 FROM public.platform_admins WHERE user_id=actor) AND NOT EXISTS(SELECT 1 FROM public.company_members m JOIN public.companies c ON c.id=m.company_id WHERE m.company_id=cid AND m.user_id=actor AND m.role='ägare' AND c.active) THEN RAISE EXCEPTION 'Not allowed'; END IF;
  SELECT role INTO old_role FROM public.company_members WHERE company_id=cid AND user_id=uid;
  IF old_role IS NULL OR (normalized IS NOT NULL AND normalized NOT IN ('ägare','användare')) THEN RAISE EXCEPTION 'Invalid member'; END IF;
  IF old_role='ägare' AND normalized IS DISTINCT FROM 'ägare' AND (SELECT count(*) FROM public.company_members WHERE company_id=cid AND role='ägare')<=1 THEN RAISE EXCEPTION 'Last owner'; END IF;
  IF normalized IS NULL THEN
    SELECT lower(email) INTO recipient FROM auth.users WHERE id=uid;
    UPDATE public.company_invitations SET revoked_at=now() WHERE company_id=cid AND email=recipient AND accepted_at IS NULL AND revoked_at IS NULL;
    DELETE FROM public.company_members WHERE company_id=cid AND user_id=uid;
    UPDATE public.profiles SET company_id=NULL WHERE id=uid;
    DELETE FROM auth.sessions WHERE user_id=uid AND NOT EXISTS(SELECT 1 FROM public.platform_admins WHERE user_id=uid);
  ELSE
    UPDATE public.company_members SET role=normalized WHERE company_id=cid AND user_id=uid;
  END IF;
  INSERT INTO public.audit_log(company_id,user_id,event,"before","after") VALUES(cid,actor,CASE WHEN normalized IS NULL THEN 'Användare borttagen' ELSE 'Roll ändrad' END,jsonb_build_object('user_id',uid,'role',old_role),jsonb_build_object('user_id',uid,'role',normalized));
END $$;
REVOKE ALL ON FUNCTION public.estim_manage_member(uuid,uuid,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.estim_manage_member(uuid,uuid,text,uuid) TO service_role;
