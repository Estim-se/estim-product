-- Undo for docs/access/test-companies.sql.
-- Drops the functions and the tables. Test companies stay as ordinary companies with their members, data and audit
-- rows; they are only no longer marked. The ticks (test companies and pilot companies) and their admin history go
-- too, so a flag left to the page is off for everyone at once; a flag set to `live` in the secrets is not affected.
-- One transaction; safe to run again.
BEGIN;

DROP FUNCTION IF EXISTS public.estim_set_feature_test(uuid, uuid, text, boolean);
DROP TABLE IF EXISTS public.feature_test_events;
DROP TABLE IF EXISTS public.feature_tests;
DROP FUNCTION IF EXISTS public.estim_create_test_company(uuid, text);
DROP TABLE IF EXISTS public.test_companies;
DROP FUNCTION IF EXISTS public.estim_test_company_unmarked();

COMMIT;
