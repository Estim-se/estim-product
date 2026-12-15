-- Undo docs/access/support-admin-changes.sql (Admin Support Mode, phase 3). Removes only the objects that file
-- created; the change records go with the table. Company data changed through the functions stays as it is, and so
-- do the "Supportläge: …" rows in audit_log (they are the customer's own history of what happened).
BEGIN;
DROP FUNCTION IF EXISTS public.estim_support_remove_document(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.estim_support_update_document(uuid, uuid, uuid, jsonb);
DROP FUNCTION IF EXISTS public.estim_support_add_document(uuid, uuid, text, text, text, text, text);
DROP FUNCTION IF EXISTS public.estim_support_save_moment(uuid, uuid, uuid, jsonb);
DROP FUNCTION IF EXISTS public.estim_support_save_company(uuid, uuid, jsonb);
DROP FUNCTION IF EXISTS public._estim_support_bool(jsonb);
DROP FUNCTION IF EXISTS public._estim_support_number(jsonb, numeric);
DROP FUNCTION IF EXISTS public._estim_support_text(jsonb, int, int);
DROP FUNCTION IF EXISTS public._estim_support_change(jsonb, text[], boolean);
DROP FUNCTION IF EXISTS public._estim_support_record(uuid, uuid, text, uuid, text[]);
DROP FUNCTION IF EXISTS public._estim_support_session(uuid, uuid);
DROP TABLE IF EXISTS public.support_change_events;
COMMIT;
