-- Invitations: allow inviting an email that belongs to a deactivated company, detaching on accept (proposal, not applied).
--
-- Review this file before asking Lovable to apply it as a migration.
-- Every function keeps the same signature, grants and error messages. The only behaviour change:
--   1. estim_email_is_member and estim_save_invitation only treat membership in an ACTIVE company as "Already a member",
--      so an address whose only membership is in a deactivated company can be invited (or used as owner of a new company).
--   2. estim_invitation_lookup only reports an ACTIVE company in `membership`, so /inbjudan lets the person accept.
--   3. estim_accept_invitation atomically checks the person's existing membership: if that company is still deactivated,
--      the person is removed from the deactivated company (revoking open invitations there, clearing profiles.company_id
--      and logging the removal in audit_log) and added to the new active company. If the old company was reactivated
--      in the meantime, acceptance still raises 'Already a member'.
--
-- Removing on accept (rather than on send) ensures that an owner cannot strip a user from a deactivated company by
-- typing their email, and leaves the deactivated company untouched if the invitation is revoked, expires, or is ignored.
--
-- Tests: PGlite tests for these functions land in src/test/ once the migration is applied, and test the applied migration itself.

-- 1. Changed: estim_email_is_member -------------------------------------------------------------------------------
-- Active-company membership only, so "Skapa företag" allows an owner address from a deactivated company.
CREATE OR REPLACE FUNCTION public.estim_email_is_member(recipient text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT EXISTS(
    SELECT 1 FROM public.company_members m
    JOIN public.companies c ON c.id=m.company_id
    JOIN auth.users u ON u.id=m.user_id
    WHERE lower(u.email)=lower(recipient) AND c.active
  )
$$;
REVOKE ALL ON FUNCTION public.estim_email_is_member(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.estim_email_is_member(text) TO service_role;

-- 2. Changed: estim_save_invitation -------------------------------------------------------------------------------
-- Active-company membership only; preserves owner-may-invite-owner and all existing checks.
CREATE OR REPLACE FUNCTION public.estim_save_invitation(cid uuid,actor uuid,recipient text,invited_role text,hashed text,expiry timestamptz,previous_id uuid DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE iid uuid; platform boolean;
BEGIN
  PERFORM 1 FROM public.companies WHERE id=cid AND active FOR UPDATE; IF NOT FOUND THEN RAISE EXCEPTION 'Inactive company'; END IF;
  platform=EXISTS(SELECT 1 FROM public.platform_admins WHERE user_id=actor);
  IF NOT platform AND NOT EXISTS(SELECT 1 FROM public.company_members WHERE company_id=cid AND user_id=actor AND role='ägare') THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF invited_role NOT IN ('ägare','användare') THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF EXISTS(
    SELECT 1 FROM public.company_members m
    JOIN public.companies c ON c.id=m.company_id
    JOIN auth.users u ON u.id=m.user_id
    WHERE lower(u.email)=lower(recipient) AND c.active
  ) THEN RAISE EXCEPTION 'Already a member'; END IF;
  IF previous_id IS NULL THEN
    INSERT INTO public.company_invitations(company_id,email,role,token_hash,expires_at,invited_by) VALUES(cid,lower(recipient),invited_role,hashed,expiry,actor) RETURNING id INTO iid;
  ELSE
    UPDATE public.company_invitations SET token_hash=hashed,expires_at=expiry WHERE id=previous_id AND company_id=cid AND accepted_at IS NULL AND revoked_at IS NULL RETURNING id INTO iid;
  END IF;
  IF iid IS NULL THEN RAISE EXCEPTION 'Invalid invitation'; END IF;
  RETURN iid;
END $$;
REVOKE ALL ON FUNCTION public.estim_save_invitation(uuid,uuid,text,text,text,timestamptz,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.estim_save_invitation(uuid,uuid,text,text,text,timestamptz,uuid) TO service_role;

-- 3. Changed: estim_invitation_lookup -----------------------------------------------------------------------------
-- Only an active company counts as existing membership for the invitation screen.
CREATE OR REPLACE FUNCTION public.estim_invitation_lookup(hashed text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE inv public.company_invitations; u record; member_of uuid;
BEGIN
  SELECT * INTO inv FROM public.company_invitations WHERE token_hash=hashed;
  IF inv.id IS NULL THEN RETURN jsonb_build_object('status','invalid'); END IF;
  SELECT au.id, au.email_confirmed_at, coalesce(au.encrypted_password,'')<>'' AS has_password,
         EXISTS(SELECT 1 FROM public.platform_admins p WHERE p.user_id=au.id) AS platform
    INTO u FROM auth.users au WHERE lower(au.email)=inv.email;
  IF u.id IS NOT NULL THEN
    SELECT m.company_id INTO member_of
      FROM public.company_members m
      JOIN public.companies c ON c.id=m.company_id
     WHERE m.user_id=u.id AND c.active;
  END IF;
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

-- 4. Changed: estim_accept_invitation -----------------------------------------------------------------------------
-- Atomically detaches the user from a deactivated company (even if they were its last owner) before joining the new one.
-- Still refuses with 'Already a member' if their current company is active (including if it was reactivated before accept).
CREATE OR REPLACE FUNCTION public.estim_accept_invitation(iid uuid,uid uuid,expected_hash text,display text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE inv public.company_invitations; prev_cid uuid; prev_role text; prev_active boolean;
BEGIN
  SELECT * INTO inv FROM public.company_invitations WHERE id=iid FOR UPDATE;
  IF inv.id IS NULL OR inv.token_hash<>expected_hash OR inv.accepted_at IS NOT NULL OR inv.revoked_at IS NOT NULL
     OR inv.expires_at<=now() OR NOT public.estim_company_active(inv.company_id) THEN RAISE EXCEPTION 'Invalid invitation'; END IF;
  IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=uid AND lower(email)=inv.email AND email_confirmed_at IS NOT NULL) THEN RAISE EXCEPTION 'Wrong recipient'; END IF;
  SELECT m.company_id, m.role INTO prev_cid, prev_role FROM public.company_members m WHERE m.user_id=uid FOR UPDATE;
  IF prev_cid IS NOT NULL THEN
    SELECT active INTO prev_active FROM public.companies WHERE id=prev_cid FOR UPDATE;
    IF coalesce(prev_active, false) THEN RAISE EXCEPTION 'Already a member'; END IF;
    UPDATE public.company_invitations SET revoked_at=now()
     WHERE company_id=prev_cid AND email=inv.email AND accepted_at IS NULL AND revoked_at IS NULL;
    DELETE FROM public.company_members WHERE company_id=prev_cid AND user_id=uid;
    UPDATE public.profiles SET company_id=NULL WHERE id=uid;
    INSERT INTO public.audit_log(company_id,user_id,event,"before","after")
      VALUES(prev_cid,uid,'Användare borttagen',
             jsonb_build_object('user_id',uid,'role',prev_role),
             jsonb_build_object('user_id',uid,'role',NULL,'reason','accepted_other_invitation'));
  END IF;
  INSERT INTO public.company_members(company_id,user_id,role) VALUES(inv.company_id,uid,inv.role);
  UPDATE public.profiles SET company_id=inv.company_id, display_name=coalesce(nullif(trim(display),''),display_name) WHERE id=uid;
  UPDATE public.company_invitations SET accepted_at=now(),user_id=uid WHERE id=iid;
  INSERT INTO public.audit_log(company_id,user_id,event,"after") VALUES(inv.company_id,uid,'Inbjudan accepterad',jsonb_build_object('invitation_id',iid));
  RETURN inv.company_id;
END $$;
REVOKE ALL ON FUNCTION public.estim_accept_invitation(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.estim_accept_invitation(uuid,uuid,text,text) TO service_role;
