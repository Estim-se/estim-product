-- Rollback of docs/channels/thread-cases.sql. Removes only the objects it created; nothing else referred to them.
-- Completed marks and case links are lost; the threads, messages and quotes themselves are untouched.
DROP FUNCTION IF EXISTS public.estim_case_complete(uuid);
DROP FUNCTION IF EXISTS public.estim_case_receive(uuid, jsonb, uuid, text);
DROP FUNCTION IF EXISTS public.estim_case_route(uuid, uuid, uuid, text, text, numeric);
DROP TABLE IF EXISTS public.thread_cases;
