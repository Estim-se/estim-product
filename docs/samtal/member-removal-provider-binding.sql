-- Samtal: removing a member who has a provider-bound call (proposal, not applied).
--
-- Today estim_manage_member cannot remove a member who has a call from a webhook provider. Deleting the membership
-- sets samtal_calls.user_id (and, through the cascade from samtal_numbers, number_id) to NULL; the trigger
-- samtal_calls_provider_binding then compares the call with samtal_call_bindings, whose user_id/number_id still hold
-- the old values, and raises provider_call_tenant_mismatch, so the whole removal fails.
--
-- The only change: an UPDATE that keeps company, provider and call id and only sets user_id and/or number_id to NULL
-- is allowed. A bound call can be detached from a removed person or number, never moved to anyone else; inserts and
-- every other update are checked exactly as before. Grants and the trigger itself are unchanged
-- (supabase/migrations/20261127103434_…).
CREATE OR REPLACE FUNCTION public.samtal_enforce_provider_binding() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE b samtal_call_bindings;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM samtal_webhook_providers WHERE provider = NEW.provider) THEN RETURN NEW; END IF;
  -- Removing a member or a number sets user_id/number_id to NULL on the person's calls; that only detaches the call.
  -- Company, provider and call id must stay the same, so a bound call can be detached but never moved to anyone else.
  IF TG_OP = 'UPDATE' AND NEW.company_id = OLD.company_id AND NEW.provider = OLD.provider AND NEW.provider_call_id = OLD.provider_call_id
     AND (NEW.user_id IS NOT DISTINCT FROM OLD.user_id OR NEW.user_id IS NULL)
     AND (NEW.number_id IS NOT DISTINCT FROM OLD.number_id OR NEW.number_id IS NULL) THEN
    RETURN NEW;
  END IF;
  SELECT * INTO b FROM samtal_call_bindings WHERE provider = NEW.provider AND provider_call_id = NEW.provider_call_id;
  IF b.provider IS NULL THEN RAISE EXCEPTION 'provider_call_unbound' USING ERRCODE = 'P0001'; END IF;
  IF b.company_id <> NEW.company_id OR b.user_id IS DISTINCT FROM NEW.user_id OR b.number_id IS DISTINCT FROM NEW.number_id THEN
    RAISE EXCEPTION 'provider_call_tenant_mismatch' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
