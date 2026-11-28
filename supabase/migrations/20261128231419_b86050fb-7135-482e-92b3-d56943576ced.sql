-- Invitations: owners may invite another owner (proposal, not applied).
--
-- Today an owner can make any member an owner through estim_manage_member, but estim_save_invitation lets only a
-- platform admin invite someone as owner, so "Skicka igen" on an owner invitation also fails for an owner.
-- The only change below is that role check: an owner may now invite or resend with the role 'ägare'.
-- Everything else is the applied function unchanged (supabase/migrations/20261118183322_…): the same arguments,
-- the same error messages, the same membership check, and the same update of the existing row on resend.
-- The last-owner rule in estim_manage_member is not touched.
CREATE OR REPLACE FUNCTION public.estim_save_invitation(cid uuid,actor uuid,recipient text,invited_role text,hashed text,expiry timestamptz,previous_id uuid DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE iid uuid; platform boolean;
BEGIN
  PERFORM 1 FROM public.companies WHERE id=cid AND active FOR UPDATE; IF NOT FOUND THEN RAISE EXCEPTION 'Inactive company'; END IF;
  platform=EXISTS(SELECT 1 FROM public.platform_admins WHERE user_id=actor);
  IF NOT platform AND NOT EXISTS(SELECT 1 FROM public.company_members WHERE company_id=cid AND user_id=actor AND role='ägare') THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF invited_role NOT IN ('ägare','användare') THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF EXISTS(SELECT 1 FROM public.company_members m JOIN auth.users u ON u.id=m.user_id WHERE lower(u.email)=lower(recipient)) THEN RAISE EXCEPTION 'Already a member'; END IF;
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
