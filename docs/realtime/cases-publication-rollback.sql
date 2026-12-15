-- Rollback of docs/realtime/cases-publication.sql. Idempotently removes the four case tables from Supabase's
-- realtime publication if present; tables, data, policies and the existing inbox publication tables are untouched.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'case_choices'
  ) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.case_choices;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'case_message_links'
  ) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.case_message_links;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'case_conversations'
  ) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.case_conversations;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'thread_cases'
  ) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.thread_cases;
  END IF;
END $$;
