-- Retention: a fixed search_path for estim_retention_notice (proposal, not applied).
--
-- Supabase's security check flags estim_retention_notice (from account-retention.sql, applied as migration
-- 20261130124428) because it has no fixed search_path. The function only returns the largest number in an array and
-- reads no table, and only service_role may run it, so the risk is small; fixing the search_path removes the warning
-- and stops a function or operator with the same name in another schema from ever being picked instead.
--
-- Only the function's setting changes; its result, grants and every other function are unchanged.
ALTER FUNCTION public.estim_retention_notice(integer[]) SET search_path = pg_catalog, public;
