-- Rollback of docs/inbox/connection-reminders.sql (IP-C): no more mailbox-lost reminders. The first "connection lost"
-- mail from the webhook is not affected. Audit entries already written stay as history. Safe to run again.
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'connection-reminders-worker';
DELETE FROM vault.secrets WHERE name = 'connection_reminders_worker_secret';
-- On its own, outside a transaction (concurrently, so audited writes keep going):
DROP INDEX CONCURRENTLY IF EXISTS public.audit_log_reconnect_reminder_step;
-- Then remove CONNECTION_REMINDERS_WORKER_SECRET from the app secrets (Lovable -> Secrets).
