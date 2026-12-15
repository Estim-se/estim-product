-- Undo for docs/access/support-access-events.sql.
-- Drops the support access record. With the table gone the support gateway refuses every request (it fails closed
-- when it cannot record an access), so Admin Support Mode stops working; nothing else uses these objects.
-- The recorded accesses are lost: export them first if they must be kept.
-- One transaction; safe to run again.
BEGIN;

DROP TABLE IF EXISTS public.support_access_events; -- its trigger goes with it
DROP FUNCTION IF EXISTS public.estim_support_access_actor();

COMMIT;
