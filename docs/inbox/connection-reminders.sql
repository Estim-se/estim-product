-- IP-C (flag IP_NOTIFY_RULES, part email, off by default; proposed, not applied): a daily schedule for mailbox-lost
-- reminders (plan C1.8). The route /api/public/connection-reminders-worker (src/lib/connection-reminders-worker.server.ts)
-- mails the owners after 1, 3, 6, 11, 21 and 41 days while the connection stays lost, then stops; it also stops when
-- the mailbox is reconnected or replaced, deliberately disconnected, the company is deactivated or deleted, or it has no
-- owner. Each step is audited with its number ("Koppla-om-påminnelse skickad"), so none is sent twice.
-- New objects only: one Vault secret, one cron job and one unique partial index on audit_log that covers only the
-- server's own reminder rows (so two overlapping runs cannot claim the same step). No table, no function, no existing
-- row changes.
--
-- RUN STEP 0 ON ITS OWN FIRST, outside a transaction: CREATE INDEX CONCURRENTLY cannot run inside a transaction block,
-- and building it concurrently keeps audited writes going (a plain build would block every audit_log insert while it
-- scans the table). Then check 0b, then run steps 1-2.
-- Without IP_NOTIFY_RULES covering email the route answers {"enabled":false} and touches no data.
-- Rollback: docs/inbox/connection-reminders-rollback.sql. Tests: docs/channels/tests/connection-reminders-sql.test.ts.
-- The worker secret is generated inside Vault and never written into the repository. Copy it from step 1b into the
-- app secret CONNECTION_REMINDERS_WORKER_SECRET (Lovable -> Secrets). The app's address is read from Vault:
-- 'estim_app_url' (used by account-retention), otherwise 'samtal_base_url'. Safe to run again.
-- 0a. One claim per company, series and step, among the rows the server writes (user_id IS NULL). Members may insert
--     audit rows for their own company (user_id = their id), so their rows are left out: they can neither block a
--     claim nor be read as a sent reminder. No other audit row is affected.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS audit_log_reconnect_reminder_step
  ON public.audit_log (company_id, (after->>'series'), (after->>'step'))
  WHERE event = 'Koppla-om-påminnelse skickad' AND user_id IS NULL;

-- 0b. Must return true. false means a failed build left an invalid index that IF NOT EXISTS would silently keep: run
--     DROP INDEX CONCURRENTLY public.audit_log_reconnect_reminder_step; on its own, then 0a again.
--     The build fails when audit_log already holds duplicate reminder rows (the worker ran with the flag before the
--     index existed). Then keep the oldest row of each (company, series, step) and build again:
--       DELETE FROM public.audit_log a USING public.audit_log b
--        WHERE a.event = 'Koppla-om-påminnelse skickad' AND b.event = a.event AND a.user_id IS NULL AND b.user_id IS NULL
--          AND a.company_id = b.company_id AND a.after->>'series' = b.after->>'series' AND a.after->>'step' = b.after->>'step'
--          AND (a.created_at, a.id) > (b.created_at, b.id);
SELECT indisvalid FROM pg_index WHERE indexrelid = 'public.audit_log_reconnect_reminder_step'::regclass;

-- Steps 1-2 (may run together).

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

-- 1a. Create the worker secret once (64 hex characters). Re-running keeps the existing value.
SELECT vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'connection_reminders_worker_secret',
                           'x-estim-connection-reminders-secret for /api/public/connection-reminders-worker')
WHERE NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'connection_reminders_worker_secret');

-- 1b. Show it, to paste into CONNECTION_REMINDERS_WORKER_SECRET. Also check that a base URL is found.
SELECT
  (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'connection_reminders_worker_secret') AS worker_secret,
  coalesce((SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'estim_app_url'),
           (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'samtal_base_url')) AS base_url;

-- 2. Schedule: once a day at 07:00 UTC (08:00 or 09:00 in Sweden). Re-running replaces the job instead of adding one.
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'connection-reminders-worker';
SELECT cron.schedule('connection-reminders-worker', '0 7 * * *', $cron$
  SELECT net.http_post(
    url := coalesce((SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'estim_app_url'),
                    (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'samtal_base_url'))
           || '/api/public/connection-reminders-worker',
    headers := jsonb_build_object('Content-Type', 'application/json',
               'x-estim-connection-reminders-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'connection_reminders_worker_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 50000)
$cron$);

-- Check afterwards (the day after):
--   SELECT status, return_message, start_time FROM cron.job_run_details
--     WHERE jobid = (SELECT jobid FROM cron.job WHERE jobname = 'connection-reminders-worker') ORDER BY start_time DESC LIMIT 5;
--   SELECT company_id, after, created_at FROM public.audit_log WHERE event = 'Koppla-om-påminnelse skickad' ORDER BY created_at DESC LIMIT 20;
