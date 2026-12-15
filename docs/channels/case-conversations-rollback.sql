-- Rollback of docs/channels/case-conversations.sql. Removes only the objects it created; nothing else referred to
-- them. Conversation groups, message links and open choices are lost; threads, messages and quotes are untouched
-- (a case merged by the choice 'samma' stays merged, as any merge does).
BEGIN;
DROP FUNCTION IF EXISTS public.estim_case_choose(uuid, text);
DROP FUNCTION IF EXISTS public.estim_case_choice_open(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.estim_case_merge(uuid, uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.estim_case_new_from_message(uuid);
DROP FUNCTION IF EXISTS public.estim_case_move_message(uuid, uuid);
DROP FUNCTION IF EXISTS public.estim_case_person_link(uuid, uuid, boolean);
DROP FUNCTION IF EXISTS public.estim_case_link_message(uuid, uuid, uuid, text[], text);
DROP FUNCTION IF EXISTS public.estim_case_link_check(uuid, public.messages, uuid);
DROP FUNCTION IF EXISTS public.estim_case_conversation_join(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.estim_case_conversation_put(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.estim_case_conversation_of(uuid);
DROP TABLE IF EXISTS public.case_choices;
DROP TABLE IF EXISTS public.case_message_links;
DROP TABLE IF EXISTS public.case_conversations;
COMMIT;
