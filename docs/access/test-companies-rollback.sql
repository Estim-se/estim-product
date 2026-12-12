-- Undo for docs/access/test-companies.sql.
-- Drops the function and the table. Test companies stay as ordinary companies with their members, data and audit
-- rows; they are only no longer marked, so an implementation in the state `test` is off for them at once.
-- One transaction; safe to run again.
BEGIN;

DROP FUNCTION IF EXISTS public.estim_create_test_company(uuid, text);
DROP TABLE IF EXISTS public.test_companies;

COMMIT;
