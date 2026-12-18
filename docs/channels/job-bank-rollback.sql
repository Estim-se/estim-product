-- Rollback for docs/channels/job-bank.sql. Removes the companies' saved answers; with JOB_BANK off nothing reads them.
DROP TABLE IF EXISTS public.company_job_bank;
