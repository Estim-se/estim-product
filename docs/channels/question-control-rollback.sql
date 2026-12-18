-- Rollback for docs/channels/question-control.sql. Questions a person already closed keep their saved fields
-- (by, removed); without the function and with QUESTION_CONTROL off nothing reads or writes them.
DROP FUNCTION IF EXISTS public.estim_question_list_edit(uuid, text, text, text);
