-- Rollback of docs/channels/portal-choice-version.sql. Removes only the two functions it created; quote versions the
-- customer's choices already added stay (they are ordinary versions). The app keeps working with the flag off.
BEGIN;
DROP FUNCTION IF EXISTS public.estim_quote_save_checked(uuid, jsonb, integer, timestamptz);
DROP FUNCTION IF EXISTS public.estim_quote_portal_decide_v2(text, text, text, jsonb, text, text);
COMMIT;
