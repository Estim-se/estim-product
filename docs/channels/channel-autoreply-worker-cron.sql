-- Channel auto-reply: run the sending worker every 2 minutes (pg_cron -> pg_net -> /api/public/channel-autoreply-worker).
-- Runs after docs/channels/channel-autoreply-runtime.sql. No n8n involved in scheduling; WhatsApp replies still go out
-- through the existing n8n send webhook, exactly like manual sends.
--
-- Without CHANNEL_AUTOREPLY listing a channel the route answers {"enabled":false} and touches no data. Each run against
-- ready runtime SQL records the heartbeat that lets new AI jobs enter the queue, so this schedule is what switches a
-- listed channel on; unscheduling it switches every channel back to today's behaviour within 10 minutes.
--
-- The worker secret is generated inside Vault and never written into the repository. Copy it from step 2 into the app
-- secret CHANNEL_AUTOREPLY_WORKER_SECRET (Lovable -> Secrets). The app's address is read from Vault: the dedicated
-- 'channel_autoreply_base_url' if set, otherwise the existing 'samtal_base_url'.
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

-- 1. Create the worker secret once (64 hex characters). Re-running keeps the existing value.
SELECT vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'channel_autoreply_worker_secret',
                           'x-estim-autoreply-secret for /api/public/channel-autoreply-worker')
WHERE NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'channel_autoreply_worker_secret');

-- 2. Show it, to paste into CHANNEL_AUTOREPLY_WORKER_SECRET. Also check that a base URL is found.
SELECT
  (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'channel_autoreply_worker_secret') AS worker_secret,
  coalesce((SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'channel_autoreply_base_url'),
           (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'samtal_base_url')) AS base_url;

-- 3. Schedule. Re-running replaces the job instead of adding a second one.
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'channel-autoreply-worker';
SELECT cron.schedule('channel-autoreply-worker', '*/2 * * * *', $cron$
  SELECT net.http_post(
    url := coalesce((SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'channel_autoreply_base_url'),
                    (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'samtal_base_url'))
           || '/api/public/channel-autoreply-worker',
    headers := jsonb_build_object('Content-Type', 'application/json',
               'x-estim-autoreply-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'channel_autoreply_worker_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000)
$cron$);

-- Check afterwards (a few minutes later):
--   SELECT status, return_message, start_time FROM cron.job_run_details
--     WHERE jobid = (SELECT jobid FROM cron.job WHERE jobname = 'channel-autoreply-worker') ORDER BY start_time DESC LIMIT 5;
--   SELECT status_code, content FROM net._http_response ORDER BY created DESC LIMIT 5;
--   SELECT last_run_at FROM public.channel_autoreply_worker_heartbeat;
-- Stop (every channel returns to today's behaviour within 10 minutes):
--   SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'channel-autoreply-worker';
