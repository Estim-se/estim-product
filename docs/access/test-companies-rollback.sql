-- Undo for docs/access/test-companies.sql.
-- Drops the functions and the tables. Test companies stay as ordinary companies with their members, data and audit
-- rows; they are only no longer marked, so an implementation in the state `test` is off for them at once. The ticks
-- go too; a flag set to `live` in the secrets is not affected.
-- One transaction; safe to run again. feature_tests goes first: its policy reads test_companies.
BEGIN;

DROP FUNCTION IF EXISTS public.estim_set_feature_test(uuid, text, boolean);
DROP TABLE IF EXISTS public.feature_tests;
DROP FUNCTION IF EXISTS public.estim_create_test_company(uuid, text);
DROP TABLE IF EXISTS public.test_companies;

COMMIT;
