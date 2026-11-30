-- estim Samtal: every call needs a verified tenant binding (PREPARED, NOT APPLIED; Lovable applies it after approval).
--
-- Audit findings F1/F5 (2026-11-30). Before this, the provider-binding trigger on samtal_calls checked only providers
-- registered in samtal_webhook_providers; a call from any other provider name was trusted on the receiving number
-- alone, and an owner could register the shared Ring estim number as one of the company's numbers.
--
-- After this, at the table itself (so no function, worker or direct database write can bypass it):
--   1. samtal_enforce_provider_binding (replaced): a new call is accepted only with a verified source:
--        - a customer call from a provider: the binding made from a verified, enrolled provider account
--          (samtal_bind_provider_call); an unregistered provider has no binding and is refused;
--        - a voice note from a provider: a live (unrevoked) Ring identity of that provider, company and employee,
--          the employee still a member of an active company;
--        - Testsamtal ('manuell_test'): an active number of the same company and employee;
--        - Ring estim in the app ('estim_app'): a voice note by a member of the active company, no number.
--      Unknown, unverified, revoked, conflicting and cross-company sources fail closed (exception, nothing stored).
--      A stored call never changes company, provider, provider call id or kind; its employee or number only becomes
--      NULL (the foreign keys do this when a member or number is removed).
--   2. samtal_refuse_shared_number (new): a shared estim number can never be one of a company's numbers, and a number
--      a company uses can never be declared shared.
--
-- No table, column, policy or grant changes. Idempotent. Apply after the existing Samtal migrations.

CREATE OR REPLACE FUNCTION public.samtal_enforce_provider_binding() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE b samtal_call_bindings;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.provider IS DISTINCT FROM OLD.provider
      OR NEW.provider_call_id IS DISTINCT FROM OLD.provider_call_id OR NEW.kind IS DISTINCT FROM OLD.kind
      OR NEW.user_id IS NOT NULL AND NEW.user_id IS DISTINCT FROM OLD.user_id
      OR NEW.number_id IS NOT NULL AND NEW.number_id IS DISTINCT FROM OLD.number_id THEN
      RAISE EXCEPTION 'samtal_call_identity_immutable' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM companies WHERE id = NEW.company_id AND active) THEN
    RAISE EXCEPTION 'provider_call_unbound' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.provider = 'manuell_test' THEN
    IF NEW.kind = 'rostanteckning' OR NOT EXISTS (SELECT 1 FROM samtal_numbers n
      WHERE n.id = NEW.number_id AND n.company_id = NEW.company_id AND n.user_id = NEW.user_id AND n.active) THEN
      RAISE EXCEPTION 'provider_call_unbound' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.provider = 'estim_app' THEN
    IF NEW.kind <> 'rostanteckning' OR NEW.number_id IS NOT NULL OR NOT EXISTS (SELECT 1 FROM company_members m
      WHERE m.company_id = NEW.company_id AND m.user_id = NEW.user_id) THEN
      RAISE EXCEPTION 'provider_call_unbound' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.kind = 'rostanteckning' THEN
    IF NEW.number_id IS NOT NULL OR NOT EXISTS (SELECT 1 FROM samtal_ring_identities i
      JOIN company_members m ON m.company_id = i.company_id AND m.user_id = i.user_id
      WHERE i.provider = NEW.provider AND i.company_id = NEW.company_id AND i.user_id = NEW.user_id AND i.revoked_at IS NULL) THEN
      RAISE EXCEPTION 'provider_call_unbound' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO b FROM samtal_call_bindings WHERE provider = NEW.provider AND provider_call_id = NEW.provider_call_id;
  IF b.provider IS NULL THEN RAISE EXCEPTION 'provider_call_unbound' USING ERRCODE = 'P0001'; END IF;
  IF b.company_id <> NEW.company_id OR b.user_id IS DISTINCT FROM NEW.user_id OR b.number_id IS DISTINCT FROM NEW.number_id THEN
    RAISE EXCEPTION 'provider_call_tenant_mismatch' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS samtal_calls_provider_binding ON public.samtal_calls;
CREATE TRIGGER samtal_calls_provider_binding BEFORE INSERT OR UPDATE OF company_id, user_id, number_id, provider, provider_call_id, kind
  ON public.samtal_calls FOR EACH ROW EXECUTE FUNCTION public.samtal_enforce_provider_binding();

CREATE OR REPLACE FUNCTION public.samtal_refuse_shared_number() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF TG_TABLE_NAME = 'samtal_numbers' AND EXISTS (SELECT 1 FROM samtal_shared_numbers WHERE phone_e164 = NEW.phone_e164)
    OR TG_TABLE_NAME = 'samtal_shared_numbers' AND EXISTS (SELECT 1 FROM samtal_numbers WHERE phone_e164 = NEW.phone_e164) THEN
    RAISE EXCEPTION 'shared_number_not_assignable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS samtal_numbers_not_shared ON public.samtal_numbers;
CREATE TRIGGER samtal_numbers_not_shared BEFORE INSERT OR UPDATE OF phone_e164 ON public.samtal_numbers
  FOR EACH ROW EXECUTE FUNCTION public.samtal_refuse_shared_number();
DROP TRIGGER IF EXISTS samtal_shared_numbers_unassigned ON public.samtal_shared_numbers;
CREATE TRIGGER samtal_shared_numbers_unassigned BEFORE INSERT OR UPDATE OF phone_e164 ON public.samtal_shared_numbers
  FOR EACH ROW EXECUTE FUNCTION public.samtal_refuse_shared_number();
