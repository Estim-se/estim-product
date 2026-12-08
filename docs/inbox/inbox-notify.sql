-- Inbox notifications for every channel (flag INBOX_NOTIFY, off by default): a scheduled worker mails the company's
-- users one mail per conversation when a customer message in Inkorgen has no notice yet: draft ready (with the request
-- and the draft), no draft could be made, an unverified sender, or a sender to approve (these two without content).
-- New objects only: two tables, one partial index on messages (read speed only, no behaviour change) and a cron job.
-- While the worker's heartbeat is fresh the email pipeline sends no notice of its own.
-- Rows are kept 30 days (the worker removes older ones) and go with their company, thread or message.
-- One transaction for the table; the cron part follows. Safe to run again.
BEGIN;

-- 1. One row per customer message the worker has handled (sent, covered by the email pipeline, or answered).
--    Inserted before the mail goes out, so two overlapping runs cannot both send.
CREATE TABLE IF NOT EXISTS public.inbox_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  thread_id uuid NOT NULL REFERENCES public.threads(id) ON DELETE CASCADE,
  message_id uuid NOT NULL UNIQUE REFERENCES public.messages(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('draft', 'no_draft', 'unverified', 'approve', 'covered', 'answered')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inbox_notices_created_idx ON public.inbox_notices (created_at);
CREATE INDEX IF NOT EXISTS inbox_notices_company_idx ON public.inbox_notices (company_id);

-- Only the server (service_role) reads or writes it: RLS on, no policies, no grants to app roles.
ALTER TABLE public.inbox_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inbox_notices FROM anon, authenticated;

-- One row: when the worker last ran. While it is under 5 minutes old (and INBOX_NOTIFY=true for the Edge functions)
-- the email pipeline sends no notice of its own, so each message gets one mail. If the schedule stops, the email
-- pipeline's notice comes back by itself within 5 minutes.
CREATE TABLE IF NOT EXISTS public.inbox_notify_heartbeat (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  last_run_at timestamptz NOT NULL
);
ALTER TABLE public.inbox_notify_heartbeat ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inbox_notify_heartbeat FROM anon, authenticated;

-- 2. The worker reads the last hour of customer messages across companies every minute.
CREATE INDEX IF NOT EXISTS messages_customer_created_idx ON public.messages (created_at) WHERE "from" = 'kund';

COMMIT;

-- 3. Schedule: every minute, pg_cron -> pg_net -> /api/public/inbox-notify-worker.
--    Without INBOX_NOTIFY=true the route answers {"enabled":false} and touches no data.
--    The worker secret is generated inside Vault and never written into the repository. Copy it from step 3b into the
--    app secret INBOX_NOTIFY_WORKER_SECRET (Lovable -> Secrets). The app's address is read from Vault: 'estim_app_url'
--    (used by account-retention), otherwise 'samtal_base_url'.
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

-- 3a. Create the worker secret once (64 hex characters). Re-running keeps the existing value.
SELECT vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'inbox_notify_worker_secret',
                           'x-estim-inbox-notify-secret for /api/public/inbox-notify-worker')
WHERE NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'inbox_notify_worker_secret');

-- 3b. Show it, to paste into INBOX_NOTIFY_WORKER_SECRET. Also check that a base URL is found.
SELECT
  (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'inbox_notify_worker_secret') AS worker_secret,
  coalesce((SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'estim_app_url'),
           (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'samtal_base_url')) AS base_url;

-- 3c. Schedule. Re-running replaces the job instead of adding a second one.
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'inbox-notify-worker';
SELECT cron.schedule('inbox-notify-worker', '* * * * *', $cron$
  SELECT net.http_post(
    url := coalesce((SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'estim_app_url'),
                    (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'samtal_base_url'))
           || '/api/public/inbox-notify-worker',
    headers := jsonb_build_object('Content-Type', 'application/json',
               'x-estim-inbox-notify-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'inbox_notify_worker_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 50000)
$cron$);

-- Check afterwards (a few minutes later):
--   SELECT status, return_message, start_time FROM cron.job_run_details
--     WHERE jobid = (SELECT jobid FROM cron.job WHERE jobname = 'inbox-notify-worker') ORDER BY start_time DESC LIMIT 5;
--   SELECT status_code, content FROM net._http_response ORDER BY created DESC LIMIT 5;
--   SELECT kind, count(*) FROM public.inbox_notices WHERE created_at > now() - interval '1 day' GROUP BY kind;
-- Stop (no more inbox notices; the email pipeline's own notice comes back within 5 minutes):
--   SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'inbox-notify-worker';
