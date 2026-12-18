-- QUESTION_CONTROL (plan item 9): the craftsman closes one question of a conversation's saved question list
-- (threads.interpretation.question_list, kept by interpret-request). Proposed; apply from the main project.
-- Rollback: docs/channels/question-control-rollback.sql.
--
-- One new function, nothing existing is changed. It runs with the caller's own access (SECURITY INVOKER, so the
-- threads RLS policy applies), locks the thread row and changes only the one question: status 'besvarad', by 'person',
-- and either the person's own answer (action 'answer'), no answer ('done') or removed ('remove'). interpret-request
-- never reopens a closed question (applyAnswers, settleUnanswered in _shared/question-list.ts), so a person's choice
-- stays. While an AI job runs for the thread (status 'analys') it refuses with 'busy', because that run saves the list
-- it read before the edit.

CREATE OR REPLACE FUNCTION public.estim_question_list_edit(tid uuid, qid text, action text, answer text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_int jsonb;
  v_status text;
  v_items jsonb;
  v_new jsonb := '[]'::jsonb;
  v_item jsonb;
  v_found boolean := false;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF action IS NULL OR action NOT IN ('done', 'remove', 'answer') THEN RAISE EXCEPTION 'Invalid action'; END IF;
  IF action = 'answer' AND (answer IS NULL OR btrim(answer) = '' OR length(answer) > 300) THEN RAISE EXCEPTION 'Invalid answer'; END IF;

  SELECT interpretation, status INTO v_int, v_status
    FROM public.threads WHERE id = tid AND company_id = public.my_company() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed'; END IF;
  IF v_status = 'analys' THEN RETURN jsonb_build_object('ok', false, 'reason', 'busy'); END IF;

  v_items := v_int #> '{question_list,items}';
  IF v_items IS NULL OR jsonb_typeof(v_items) <> 'array' THEN RETURN jsonb_build_object('ok', false, 'reason', 'no_list'); END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items) LOOP
    IF v_item ->> 'id' = qid THEN
      v_found := true;
      v_item := v_item
        || jsonb_build_object('status', 'besvarad', 'by', 'person', 'likely', false)
        || CASE action
             WHEN 'remove' THEN jsonb_build_object('removed', true, 'evidence', NULL)
             WHEN 'answer' THEN jsonb_build_object('removed', false, 'evidence', btrim(answer))
             ELSE jsonb_build_object('removed', false, 'evidence', NULL)
           END;
    END IF;
    v_new := v_new || jsonb_build_array(v_item);
  END LOOP;
  IF NOT v_found THEN RETURN jsonb_build_object('ok', false, 'reason', 'unknown'); END IF;

  UPDATE public.threads SET interpretation = jsonb_set(v_int, '{question_list,items}', v_new) WHERE id = tid;
  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.estim_question_list_edit(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estim_question_list_edit(uuid, text, text, text) TO authenticated;
