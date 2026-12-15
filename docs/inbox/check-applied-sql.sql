-- Read-only check: which docs/**/*.sql files are applied in this database. Changes nothing; each row is true when
-- the file's objects exist. Run in the Supabase SQL editor.
SELECT item, applied FROM (VALUES
  ('realtime/publication.sql',                    EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'messages')),
  ('inbox/workspace-version.sql',                 to_regprocedure('public.estim_workspace_version()') IS NOT NULL),
  ('channels/channel-autoreply.sql',              to_regclass('public.company_channel_autoreply') IS NOT NULL),
  ('channels/channel-autoreply-runtime.sql (#215: email documents)', EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'estim_channel_autoreply_prepare_send' AND position('settings->7' in prosrc) > 0)),
  ('channels/channel-autoreply-worker-cron.sql',  EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'channel-autoreply-worker')),
  ('channels/channel-autoreply-timing.sql',       EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'estim_save_channel_autoreply')),
  ('channels/manual-email-documents.sql',         EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'reserve_email_documents')),
  ('inbox/manual-attachments.sql',                to_regclass('public.message_attachments') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'estim_draft_attachment_cleanup')),
  ('inbox/inbox-notify.sql',                      to_regclass('public.inbox_notices') IS NOT NULL AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'inbox-notify-worker')),
  ('access/account-retention.sql (daily cron, also cleans attachments)', EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'account-retention')),
  ('access/test-companies.sql',                   to_regclass('public.test_companies') IS NOT NULL AND to_regclass('public.feature_tests') IS NOT NULL AND to_regprocedure('public.estim_set_feature_test(uuid,uuid,text,boolean)') IS NOT NULL AND to_regclass('public.feature_test_events') IS NOT NULL),
  ('channels/quote-keep-settings.sql',            EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'estim_job_quote' AND md5(replace(prosrc, chr(13), '')) IN ('2a0c710d8cb6db0affe59732090a53e9', '8607cd08f6300bcc9c16118c5e807102')),
  ('channels/portal-choice-version.sql',          to_regprocedure('public.estim_quote_portal_decide_v2(text,text,text,jsonb,text,text)') IS NOT NULL AND to_regprocedure('public.estim_quote_save_checked(uuid,jsonb,integer,timestamptz)') IS NOT NULL),
  ('channels/person-draft-keep.sql',             to_regclass('public.draft_person_holds') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'keep_person_draft') AND to_regprocedure('public.estim_draft_hold_keep(uuid)') IS NOT NULL),
  ('channels/person-draft-keep-warnings.sql',     EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.draft_person_holds') AND attname = 'warnings' AND NOT attisdropped)),
  ('channels/rot-room.sql',                       to_regprocedure('public.estim_rot_room(jsonb)') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.quotes'::regclass AND attname = 'rot_room' AND NOT attisdropped)),
  ('channels/thread-cases.sql',                   to_regclass('public.thread_cases') IS NOT NULL AND to_regprocedure('public.estim_case_receive(uuid,jsonb,uuid,text)') IS NOT NULL),
  ('channels/case-conversations.sql',             to_regclass('public.case_conversations') IS NOT NULL AND to_regclass('public.case_message_links') IS NOT NULL AND to_regprocedure('public.estim_case_choose(uuid,text)') IS NOT NULL),
  ('channels/case-receive-new.sql',               to_regprocedure('public.estim_case_receive_new(uuid,jsonb,uuid)') IS NOT NULL AND to_regprocedure('public.estim_case_queue_job(uuid,uuid,uuid)') IS NOT NULL)
) AS t(item, applied);
