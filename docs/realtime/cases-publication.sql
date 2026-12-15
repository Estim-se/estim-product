-- Cases realtime (flags VITE_INBOX_REALTIME and CASES; builds on docs/channels/thread-cases.sql and
-- docs/channels/case-conversations.sql).
-- PROPOSED, not applied. Idempotent, so running it again or applying it later as a Lovable migration changes nothing.
-- Check it is live after applying:
--   SELECT tablename FROM pg_publication_tables
--   WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
--     AND tablename IN ('thread_cases', 'case_conversations', 'case_message_links', 'case_choices')
--   ORDER BY tablename;
-- Adds the company-scoped case tables to Supabase's realtime publication. Realtime checks each subscriber's RLS
-- (company_id = public.my_company() on SELECT for authenticated) before delivering a change, and the app only uses
-- an event as a signal to re-read the workspace.
-- No table, column, policy or function changes. Plain ALTER PUBLICATION statements (no dynamic EXECUTE) keep the SQL
-- compatible with scripts/ci/migration-guard.ts if Lovable applies it as a migration.
-- Until this is applied the app's existing workspace channel stays live and unchanged; once applied, changes to case
-- tables push instant refreshes when CASES is enabled.
-- Rollback: docs/realtime/cases-publication-rollback.sql.
DO $$
BEGIN
  IF to_regclass('public.thread_cases') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'thread_cases'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.thread_cases;
  END IF;

  IF to_regclass('public.case_conversations') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'case_conversations'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.case_conversations;
  END IF;

  IF to_regclass('public.case_message_links') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'case_message_links'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.case_message_links;
  END IF;

  IF to_regclass('public.case_choices') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'case_choices'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.case_choices;
  END IF;
END $$;
